import {
  ComparisonEngineError,
  isPlainObject,
  makeChange,
  sanitizeSpecText,
  type ComparisonChange,
  type ComparisonEngineOptions,
  type ComparisonEngineResult,
  type SpecInput,
} from './engine.types';
import { RefResolver } from './refResolver';
import { diffSchemas } from './schemaDiff';

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

function isSwagger2(version: string): boolean {
  return version === 'openapi2';
}

function isOpenApi3(version: string): boolean {
  return version === 'openapi3.0' || version === 'openapi3.1';
}

/**
 * Normalizes `/users/{id}/posts/{postId}` to `/users/{}/posts/{}` for template
 * matching, while capturing the original parameter names at each slot.
 */
function normalizePathTemplate(rawPath: string): { template: string; paramNames: string[] } {
  const paramNames: string[] = [];
  const template = rawPath.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    paramNames.push(name);
    return '{}';
  });
  return { template, paramNames };
}

interface ExtractedParam {
  in: string;
  name: string;
  required: boolean;
  schema: Record<string, unknown>;
  description?: string;
}

interface ExtractedRequestBody {
  required: boolean;
  mediaTypes: Map<string, Record<string, unknown>>;
}

interface ExtractedResponse {
  statusCode: string;
  description?: string;
  mediaTypes: Map<string, Record<string, unknown>>;
}

function extractParameters(
  pathParams: unknown,
  opParams: unknown,
  resolver: RefResolver,
): { params: Map<string, ExtractedParam>; swaggerBodyParam: ExtractedRequestBody | null } {
  const map = new Map<string, ExtractedParam>();
  let swaggerBodyParam: ExtractedRequestBody | null = null;

  const ingestList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const rawItem of list) {
      const item = resolver.deref(rawItem);
      if (!item) continue;
      const paramIn = typeof item.in === 'string' ? item.in : '';
      const paramName = typeof item.name === 'string' ? item.name : '';
      if (!paramIn || !paramName) continue;

      if (paramIn === 'body' && isPlainObject(item.schema)) {
        swaggerBodyParam = {
          required: item.required === true,
          mediaTypes: new Map([['application/json', item.schema]]),
        };
        continue;
      }

      const schema: Record<string, unknown> = isPlainObject(item.schema)
        ? item.schema
        : {
            ...(typeof item.type === 'string' ? { type: item.type } : {}),
            ...(typeof item.format === 'string' ? { format: item.format } : {}),
            ...(Array.isArray(item.enum) ? { enum: item.enum } : {}),
          };

      map.set(`${paramIn}:${paramName}`, {
        in: paramIn,
        name: paramName,
        required: paramIn === 'path' ? true : item.required === true,
        schema,
        description: typeof item.description === 'string' ? item.description : undefined,
      });
    }
  };

  ingestList(pathParams);
  ingestList(opParams);

  return { params: map, swaggerBodyParam };
}

function extractRequestBody(
  op: Record<string, unknown>,
  swaggerBodyParam: ExtractedRequestBody | null,
  resolver: RefResolver,
): ExtractedRequestBody | null {
  if (swaggerBodyParam) return swaggerBodyParam;
  const rb = resolver.deref(op.requestBody);
  if (!rb) return null;

  const mediaTypes = new Map<string, Record<string, unknown>>();
  if (isPlainObject(rb.content)) {
    for (const [mt, mtVal] of Object.entries(rb.content)) {
      if (isPlainObject(mtVal) && isPlainObject(mtVal.schema)) {
        mediaTypes.set(mt, mtVal.schema);
      } else if (isPlainObject(mtVal)) {
        mediaTypes.set(mt, {});
      }
    }
  }

  return {
    required: rb.required === true,
    mediaTypes,
  };
}

function extractResponses(
  op: Record<string, unknown>,
  resolver: RefResolver,
): Map<string, ExtractedResponse> {
  const out = new Map<string, ExtractedResponse>();
  if (!isPlainObject(op.responses)) return out;

  for (const [code, rawResp] of Object.entries(op.responses)) {
    const resp = resolver.deref(rawResp);
    if (!resp) continue;

    const mediaTypes = new Map<string, Record<string, unknown>>();
    if (isPlainObject(resp.content)) {
      for (const [mt, mtVal] of Object.entries(resp.content)) {
        if (isPlainObject(mtVal) && isPlainObject(mtVal.schema)) {
          mediaTypes.set(mt, mtVal.schema);
        } else if (isPlainObject(mtVal)) {
          mediaTypes.set(mt, {});
        }
      }
    } else if (isPlainObject(resp.schema)) {
      // Swagger 2.0 response schema
      mediaTypes.set('application/json', resp.schema);
    }

    out.set(code, {
      statusCode: code,
      description: typeof resp.description === 'string' ? resp.description : undefined,
      mediaTypes,
    });
  }

  return out;
}

function isSuccessCode(code: string): boolean {
  return /^2\d\d$/.test(code);
}

function securityKey(sec: unknown): string {
  if (!isPlainObject(sec)) return '';
  return Object.keys(sec).sort().join('+');
}

function extractSecuritySet(op: Record<string, unknown>, doc: Record<string, unknown>): Set<string> {
  const raw = Array.isArray(op.security)
    ? op.security
    : Array.isArray(doc.security)
      ? doc.security
      : [];
  const set = new Set<string>();
  for (const item of raw) {
    const k = securityKey(item);
    if (k) set.add(k);
  }
  return set;
}

function extractServers(doc: Record<string, unknown>): string[] {
  if (Array.isArray(doc.servers)) {
    return doc.servers
      .filter(isPlainObject)
      .map((s) => (typeof s.url === 'string' ? s.url : ''))
      .filter(Boolean)
      .sort();
  }
  if (typeof doc.host === 'string' || typeof doc.basePath === 'string') {
    const host = typeof doc.host === 'string' ? doc.host : '';
    const base = typeof doc.basePath === 'string' ? doc.basePath : '';
    return [`${host}${base}`].filter(Boolean);
  }
  return [];
}

function extractTags(obj: Record<string, unknown>): string[] {
  if (!Array.isArray(obj.tags)) return [];
  return obj.tags
    .map((t) => (typeof t === 'string' ? t : isPlainObject(t) && typeof t.name === 'string' ? t.name : ''))
    .filter(Boolean)
    .sort();
}

export function compareSpecs(
  oldSpec: SpecInput,
  newSpec: SpecInput,
  options: ComparisonEngineOptions = {},
): ComparisonEngineResult {
  const maxChanges = options.maxChanges ?? 5000;
  const maxVisitedNodes = options.maxVisitedNodes ?? 500_000;

  const sameFamily =
    (isSwagger2(oldSpec.specVersion) && isSwagger2(newSpec.specVersion)) ||
    (isOpenApi3(oldSpec.specVersion) && isOpenApi3(newSpec.specVersion));

  if (!sameFamily) {
    throw new ComparisonEngineError(
      'COMPARISON_UNSUPPORTED_VERSION_PAIR',
      `Incompatible specification versions: ${oldSpec.specVersion} vs ${newSpec.specVersion}`,
    );
  }

  const oldDoc = oldSpec.content;
  const newDoc = newSpec.content;
  const oldResolver = new RefResolver(oldDoc, maxVisitedNodes);
  const newResolver = new RefResolver(newDoc, maxVisitedNodes);
  const allChanges: ComparisonChange[] = [];

  // 1. Top-level metadata
  const oldInfo = isPlainObject(oldDoc.info) ? oldDoc.info : {};
  const newInfo = isPlainObject(newDoc.info) ? newDoc.info : {};

  if (oldInfo.title !== newInfo.title || oldInfo.version !== newInfo.version) {
    allChanges.push(
      makeChange({
        changeType: 'title_version_changed',
        severity: 'info',
        isBreaking: false,
        method: 'ALL',
        path: '/',
        location: 'info',
        oldValue: { title: oldInfo.title ?? null, version: oldInfo.version ?? null },
        newValue: { title: newInfo.title ?? null, version: newInfo.version ?? null },
        description: 'API title or version metadata changed.',
      }),
    );
  }

  if (
    typeof oldInfo.description === 'string' &&
    typeof newInfo.description === 'string' &&
    oldInfo.description !== newInfo.description
  ) {
    allChanges.push(
      makeChange({
        changeType: 'description_changed',
        severity: 'info',
        isBreaking: false,
        method: 'ALL',
        path: '/',
        location: 'info.description',
        oldValue: sanitizeSpecText(oldInfo.description),
        newValue: sanitizeSpecText(newInfo.description),
        description: 'API info description changed.',
      }),
    );
  }

  const oldServers = extractServers(oldDoc);
  const newServers = extractServers(newDoc);
  if (JSON.stringify(oldServers) !== JSON.stringify(newServers)) {
    allChanges.push(
      makeChange({
        changeType: 'server_changed',
        severity: 'info',
        isBreaking: false,
        method: 'ALL',
        path: '/',
        location: 'servers',
        oldValue: oldServers,
        newValue: newServers,
        description: 'API server URLs changed.',
      }),
    );
  }

  const oldRootTags = extractTags(oldDoc);
  const newRootTags = extractTags(newDoc);
  if (JSON.stringify(oldRootTags) !== JSON.stringify(newRootTags)) {
    allChanges.push(
      makeChange({
        changeType: 'tags_changed',
        severity: 'info',
        isBreaking: false,
        method: 'ALL',
        path: '/',
        location: 'tags',
        oldValue: oldRootTags,
        newValue: newRootTags,
        description: 'Top-level API tags changed.',
      }),
    );
  }

  // 2. Index paths by normalized template shape
  const oldPathsObj = isPlainObject(oldDoc.paths) ? oldDoc.paths : {};
  const newPathsObj = isPlainObject(newDoc.paths) ? newDoc.paths : {};

  const oldPathMap = new Map<
    string,
    { rawPath: string; paramNames: string[]; pathItem: Record<string, unknown> }
  >();
  for (const [p, v] of Object.entries(oldPathsObj)) {
    if (!isPlainObject(v)) continue;
    const { template, paramNames } = normalizePathTemplate(p);
    oldPathMap.set(template, { rawPath: p, paramNames, pathItem: v });
  }

  const newPathMap = new Map<
    string,
    { rawPath: string; paramNames: string[]; pathItem: Record<string, unknown> }
  >();
  for (const [p, v] of Object.entries(newPathsObj)) {
    if (!isPlainObject(v)) continue;
    const { template, paramNames } = normalizePathTemplate(p);
    newPathMap.set(template, { rawPath: p, paramNames, pathItem: v });
  }

  const allTemplates = new Set([...oldPathMap.keys(), ...newPathMap.keys()]);

  for (const tpl of Array.from(allTemplates).sort()) {
    const oldEntry = oldPathMap.get(tpl);
    const newEntry = newPathMap.get(tpl);

    if (oldEntry && !newEntry) {
      allChanges.push(
        makeChange({
          changeType: 'path_removed',
          severity: 'critical',
          isBreaking: true,
          method: 'ALL',
          path: oldEntry.rawPath,
          location: 'path',
          oldValue: oldEntry.rawPath,
          newValue: null,
          description: `Endpoint path "${sanitizeSpecText(oldEntry.rawPath)}" was removed.`,
        }),
      );
      continue;
    }

    if (!oldEntry && newEntry) {
      allChanges.push(
        makeChange({
          changeType: 'path_added',
          severity: 'minor',
          isBreaking: false,
          method: 'ALL',
          path: newEntry.rawPath,
          location: 'path',
          oldValue: null,
          newValue: newEntry.rawPath,
          description: `New endpoint path "${sanitizeSpecText(newEntry.rawPath)}" was added.`,
        }),
      );
      continue;
    }

    if (!oldEntry || !newEntry) continue;

    // Detect path parameter renames on matching template shapes
    const renamedParams: Array<{ oldName: string; newName: string }> = [];
    for (let i = 0; i < oldEntry.paramNames.length; i++) {
      const oName = oldEntry.paramNames.at(i);
      const nName = newEntry.paramNames.at(i);
      if (oName && nName && oName !== nName) {
        renamedParams.push({ oldName: oName, newName: nName });
        allChanges.push(
          makeChange({
            changeType: 'path_param_renamed',
            severity: 'info',
            isBreaking: false,
            method: 'ALL',
            path: newEntry.rawPath,
            location: `path.param.${nName}`,
            oldValue: oName,
            newValue: nName,
            description: `Path parameter "${oName}" was renamed to "${nName}".`,
          }),
        );
      }
    }

    // 3. Compare HTTP operations
    for (const method of HTTP_METHODS) {
      const oldMethodVal = Object.getOwnPropertyDescriptor(oldEntry.pathItem, method)?.value;
      const newMethodVal = Object.getOwnPropertyDescriptor(newEntry.pathItem, method)?.value;
      const oldOp = isPlainObject(oldMethodVal)
        ? (oldMethodVal as Record<string, unknown>)
        : null;
      const newOp = isPlainObject(newMethodVal)
        ? (newMethodVal as Record<string, unknown>)
        : null;
      const upperMethod = method.toUpperCase();

      if (oldOp && !newOp) {
        allChanges.push(
          makeChange({
            changeType: 'operation_removed',
            severity: 'critical',
            isBreaking: true,
            method: upperMethod,
            path: oldEntry.rawPath,
            location: 'operation',
            oldValue: upperMethod,
            newValue: null,
            description: `Operation ${upperMethod} ${sanitizeSpecText(oldEntry.rawPath)} was removed.`,
          }),
        );
        continue;
      }

      if (!oldOp && newOp) {
        allChanges.push(
          makeChange({
            changeType: 'operation_added',
            severity: 'minor',
            isBreaking: false,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation',
            oldValue: null,
            newValue: upperMethod,
            description: `Operation ${upperMethod} ${sanitizeSpecText(newEntry.rawPath)} was added.`,
          }),
        );
        continue;
      }

      if (!oldOp || !newOp) continue;

      // Operation metadata
      if (oldOp.deprecated !== true && newOp.deprecated === true) {
        allChanges.push(
          makeChange({
            changeType: 'deprecated_added',
            severity: 'minor',
            isBreaking: false,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation.deprecated',
            oldValue: false,
            newValue: true,
            description: `Operation ${upperMethod} ${sanitizeSpecText(newEntry.rawPath)} was marked deprecated.`,
          }),
        );
      }

      if (oldOp.operationId !== newOp.operationId && (oldOp.operationId || newOp.operationId)) {
        allChanges.push(
          makeChange({
            changeType: 'operation_id_changed',
            severity: 'minor',
            isBreaking: false,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation.operationId',
            oldValue: oldOp.operationId ?? null,
            newValue: newOp.operationId ?? null,
            description: 'operationId changed (may affect generated client SDKs).',
          }),
        );
      }

      if (
        typeof oldOp.summary === 'string' &&
        typeof newOp.summary === 'string' &&
        oldOp.summary !== newOp.summary
      ) {
        allChanges.push(
          makeChange({
            changeType: 'summary_changed',
            severity: 'info',
            isBreaking: false,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation.summary',
            oldValue: sanitizeSpecText(oldOp.summary),
            newValue: sanitizeSpecText(newOp.summary),
            description: 'Operation summary changed.',
          }),
        );
      }

      if (
        typeof oldOp.description === 'string' &&
        typeof newOp.description === 'string' &&
        oldOp.description !== newOp.description
      ) {
        allChanges.push(
          makeChange({
            changeType: 'description_changed',
            severity: 'info',
            isBreaking: false,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation.description',
            oldValue: sanitizeSpecText(oldOp.description),
            newValue: sanitizeSpecText(newOp.description),
            description: 'Operation description changed.',
          }),
        );
      }

      const oldOpTags = extractTags(oldOp);
      const newOpTags = extractTags(newOp);
      if (JSON.stringify(oldOpTags) !== JSON.stringify(newOpTags)) {
        allChanges.push(
          makeChange({
            changeType: 'tags_changed',
            severity: 'info',
            isBreaking: false,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation.tags',
            oldValue: oldOpTags,
            newValue: newOpTags,
            description: 'Operation tags changed.',
          }),
        );
      }

      // Security requirements
      const oldSec = extractSecuritySet(oldOp, oldDoc);
      const newSec = extractSecuritySet(newOp, newDoc);
      if (oldSec.size === 0 && newSec.size > 0) {
        allChanges.push(
          makeChange({
            changeType: 'security_requirement_added',
            severity: 'critical',
            isBreaking: true,
            method: upperMethod,
            path: newEntry.rawPath,
            location: 'operation.security',
            oldValue: [],
            newValue: Array.from(newSec),
            description: 'Security requirement added to previously unauthenticated operation.',
          }),
        );
      } else if (newSec.size > 0) {
        const preserved = Array.from(oldSec).some((s) => newSec.has(s));
        if (!preserved) {
          allChanges.push(
            makeChange({
              changeType: 'security_requirement_added',
              severity: 'critical',
              isBreaking: true,
              method: upperMethod,
              path: newEntry.rawPath,
              location: 'operation.security',
              oldValue: Array.from(oldSec),
              newValue: Array.from(newSec),
              description: 'New incompatible security requirement replaces prior scheme.',
            }),
          );
        }
      }

      // 4. Parameters (matched by (in, name), accounting for renamed path params)
      const oldExtracted = extractParameters(oldEntry.pathItem.parameters, oldOp.parameters, oldResolver);
      const newExtracted = extractParameters(newEntry.pathItem.parameters, newOp.parameters, newResolver);

      for (const r of renamedParams) {
        const oldKey = `path:${r.oldName}`;
        const newKey = `path:${r.newName}`;
        const oldP = oldExtracted.params.get(oldKey);
        if (oldP && newExtracted.params.has(newKey)) {
          oldExtracted.params.delete(oldKey);
          oldExtracted.params.set(newKey, { ...oldP, name: r.newName });
        }
      }

      const allParamKeys = new Set([
        ...oldExtracted.params.keys(),
        ...newExtracted.params.keys(),
      ]);
      for (const pKey of Array.from(allParamKeys).sort()) {
        const oldP = oldExtracted.params.get(pKey);
        const newP = newExtracted.params.get(pKey);

        if (!oldP && newP) {
          const pLoc = `request.param.${newP.in}.${newP.name}`;
          allChanges.push(
            makeChange({
              changeType: newP.required
                ? 'request_param_added_required'
                : 'request_param_added_optional',
              severity: newP.required ? 'critical' : 'minor',
              isBreaking: newP.required,
              method: upperMethod,
              path: newEntry.rawPath,
              location: pLoc,
              oldValue: null,
              newValue: { in: newP.in, name: newP.name, required: newP.required },
              description: newP.required
                ? `Required ${newP.in} parameter "${newP.name}" added.`
                : `Optional ${newP.in} parameter "${newP.name}" added.`,
            }),
          );
          continue;
        }

        if (oldP && !newP) {
          const pLoc = `request.param.${oldP.in}.${oldP.name}`;
          allChanges.push(
            makeChange({
              changeType: 'request_param_removed',
              severity: 'major',
              isBreaking: true,
              method: upperMethod,
              path: newEntry.rawPath,
              location: pLoc,
              oldValue: { in: oldP.in, name: oldP.name, required: oldP.required },
              newValue: null,
              description: `${oldP.in} parameter "${oldP.name}" removed.`,
            }),
          );
          continue;
        }

        if (oldP && newP) {
          const pLoc = `request.param.${newP.in}.${newP.name}`;
          if (!oldP.required && newP.required) {
            allChanges.push(
              makeChange({
                changeType: 'request_param_became_required',
                severity: 'major',
                isBreaking: true,
                method: upperMethod,
                path: newEntry.rawPath,
                location: pLoc,
                oldValue: { required: false },
                newValue: { required: true },
                description: `Parameter "${newP.name}" became required.`,
              }),
            );
          } else if (oldP.required && !newP.required) {
            allChanges.push(
              makeChange({
                changeType: 'constraint_relaxed',
                severity: 'minor',
                isBreaking: false,
                method: upperMethod,
                path: newEntry.rawPath,
                location: pLoc,
                oldValue: { required: true },
                newValue: { required: false },
                description: `Parameter "${newP.name}" became optional.`,
              }),
            );
          }

          diffSchemas({
            oldRaw: oldP.schema,
            newRaw: newP.schema,
            oldResolver,
            newResolver,
            direction: 'request',
            method: upperMethod,
            path: newEntry.rawPath,
            location: pLoc,
            out: allChanges,
          });
        }
      }

      // 5. Request Body
      const oldRb = extractRequestBody(oldOp, oldExtracted.swaggerBodyParam, oldResolver);
      const newRb = extractRequestBody(newOp, newExtracted.swaggerBodyParam, newResolver);

      if (!oldRb && newRb) {
        if (newRb.required) {
          allChanges.push(
            makeChange({
              changeType: 'request_body_added_required',
              severity: 'critical',
              isBreaking: true,
              method: upperMethod,
              path: newEntry.rawPath,
              location: 'request.body',
              oldValue: null,
              newValue: { required: true },
              description: 'Required request body added.',
            }),
          );
        }
      } else if (oldRb && newRb) {
        if (!oldRb.required && newRb.required) {
          allChanges.push(
            makeChange({
              changeType: 'request_param_became_required',
              severity: 'major',
              isBreaking: true,
              method: upperMethod,
              path: newEntry.rawPath,
              location: 'request.body.required',
              oldValue: false,
              newValue: true,
              description: 'Request body became required.',
            }),
          );
        }

        for (const [mt, oldSchema] of oldRb.mediaTypes.entries()) {
          const newSchema = newRb.mediaTypes.get(mt);
          if (!newSchema) {
            allChanges.push(
              makeChange({
                changeType: 'request_media_type_removed',
                severity: 'major',
                isBreaking: true,
                method: upperMethod,
                path: newEntry.rawPath,
                location: `request.body.${mt}`,
                oldValue: mt,
                newValue: null,
                description: `Request media type "${mt}" removed.`,
              }),
            );
          } else {
            diffSchemas({
              oldRaw: oldSchema,
              newRaw: newSchema,
              oldResolver,
              newResolver,
              direction: 'request',
              method: upperMethod,
              path: newEntry.rawPath,
              location: `request.body.${mt}`,
              out: allChanges,
            });
          }
        }
      }

      // 6. Responses
      const oldResps = extractResponses(oldOp, oldResolver);
      const newResps = extractResponses(newOp, newResolver);

      const oldSuccess = Array.from(oldResps.keys()).filter(isSuccessCode).sort();
      const newSuccess = Array.from(newResps.keys()).filter(isSuccessCode).sort();
      const removedSuccess = oldSuccess.filter((c) => !newResps.has(c));
      const addedSuccess = newSuccess.filter((c) => !oldResps.has(c));

      if (removedSuccess.length > 0 && addedSuccess.length > 0) {
        // Success code replaced (e.g., 200 -> 201)
        allChanges.push(
          makeChange({
            changeType: 'response_success_code_changed',
            severity: 'major',
            isBreaking: true,
            method: upperMethod,
            path: newEntry.rawPath,
            location: `response.${removedSuccess[0]}`,
            oldValue: removedSuccess,
            newValue: addedSuccess,
            description: `Success response code changed from ${removedSuccess.join(',')} to ${addedSuccess.join(',')}.`,
          }),
        );
      } else {
        for (const code of removedSuccess) {
          allChanges.push(
            makeChange({
              changeType: 'response_success_code_removed',
              severity: 'critical',
              isBreaking: true,
              method: upperMethod,
              path: newEntry.rawPath,
              location: `response.${code}`,
              oldValue: code,
              newValue: null,
              description: `Success response code ${code} removed.`,
            }),
          );
        }
      }

      for (const code of Array.from(newResps.keys()).sort()) {
        if (!oldResps.has(code) && !(removedSuccess.length > 0 && addedSuccess.includes(code))) {
          allChanges.push(
            makeChange({
              changeType: 'response_code_added',
              severity: 'minor',
              isBreaking: false,
              method: upperMethod,
              path: newEntry.rawPath,
              location: `response.${code}`,
              oldValue: null,
              newValue: code,
              description: `Response code ${code} added.`,
            }),
          );
        }
      }

      for (const code of Array.from(oldResps.keys()).sort()) {
        const oldR = oldResps.get(code)!;
        const newR = newResps.get(code);
        if (!newR) continue;

        for (const [mt, oldSchema] of oldR.mediaTypes.entries()) {
          const newSchema = newR.mediaTypes.get(mt);
          if (!newSchema) {
            allChanges.push(
              makeChange({
                changeType: 'response_media_type_removed',
                severity: 'major',
                isBreaking: true,
                method: upperMethod,
                path: newEntry.rawPath,
                location: `response.${code}.content.${mt}`,
                oldValue: mt,
                newValue: null,
                description: `Response media type "${mt}" removed for status ${code}.`,
              }),
            );
          } else {
            diffSchemas({
              oldRaw: oldSchema,
              newRaw: newSchema,
              oldResolver,
              newResolver,
              direction: 'response',
              method: upperMethod,
              path: newEntry.rawPath,
              location: `response.${code}.content.${mt}`,
              out: allChanges,
            });
          }
        }
      }
    }
  }

  // Deterministic sort: path, method, location, changeType
  allChanges.sort(
    (a, b) =>
      a.path.localeCompare(b.path) ||
      a.method.localeCompare(b.method) ||
      a.location.localeCompare(b.location) ||
      a.changeType.localeCompare(b.changeType),
  );

  let breakingCount = 0;
  let nonBreakingCount = 0;
  let criticalCount = 0;
  let majorCount = 0;
  let minorCount = 0;
  let infoCount = 0;

  for (const c of allChanges) {
    if (c.isBreaking) breakingCount += 1;
    else nonBreakingCount += 1;

    if (c.severity === 'critical') criticalCount += 1;
    else if (c.severity === 'major') majorCount += 1;
    else if (c.severity === 'minor') minorCount += 1;
    else infoCount += 1;
  }

  const truncated = allChanges.length > maxChanges;
  const changes = truncated ? allChanges.slice(0, maxChanges) : allChanges;

  return {
    changes,
    truncated,
    breakingCount,
    nonBreakingCount,
    criticalCount,
    majorCount,
    minorCount,
    infoCount,
  };
}
