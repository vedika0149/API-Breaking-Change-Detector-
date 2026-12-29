import {
  makeChange,
  sanitizeSpecText,
  type ComparisonChange,
} from './engine.types';
import { normalizeSchema, type NormalizedSchema, type RefResolver } from './refResolver';

export type SchemaDirection = 'request' | 'response';

function areTypesCompatible(
  oldSchema: NormalizedSchema,
  newSchema: NormalizedSchema,
  direction: SchemaDirection,
): boolean {
  if (oldSchema.types.size === 0 || newSchema.types.size === 0) {
    return true;
  }

  const oldTypes = new Set(oldSchema.types);
  const newTypes = new Set(newSchema.types);

  if (direction === 'request') {
    // Request must still accept everything it accepted before
    for (const ot of oldTypes) {
      if (newTypes.has(ot)) continue;
      // integer -> number widening on request is compatible
      if (ot === 'integer' && newTypes.has('number')) continue;
      return false;
    }
    // Making a request field non-nullable when it previously accepted null is incompatible
    if (oldSchema.nullable && !newSchema.nullable) {
      return false;
    }
    return true;
  }

  // Response must only return types consumers already expect
  for (const nt of newTypes) {
    if (oldTypes.has(nt)) continue;
    // Returning integer when number was promised is compatible
    if (nt === 'integer' && oldTypes.has('number')) continue;
    return false;
  }
  // Making a response field nullable when it was non-nullable can break consumers
  if (!oldSchema.nullable && newSchema.nullable) {
    return false;
  }
  return true;
}

function compareEnums(
  oldEnum: string[] | undefined,
  newEnum: string[] | undefined,
  direction: SchemaDirection,
  method: string,
  path: string,
  location: string,
  out: ComparisonChange[],
): void {
  if (!oldEnum && !newEnum) return;
  const oldSet = new Set(oldEnum ?? []);
  const newSet = new Set(newEnum ?? []);

  if (oldEnum && newEnum) {
    const removed = oldEnum.filter((v) => !newSet.has(v));
    const added = newEnum.filter((v) => !oldSet.has(v));

    if (direction === 'request') {
      if (removed.length > 0) {
        out.push(
          makeChange({
            changeType: 'request_enum_value_removed',
            severity: 'major',
            isBreaking: true,
            method,
            path,
            location: `${location}.enum`,
            oldValue: removed,
            newValue: newEnum,
            description: `Allowed request enum values removed at ${location}.`,
          }),
        );
      }
      if (added.length > 0) {
        out.push(
          makeChange({
            changeType: 'request_enum_value_added',
            severity: 'minor',
            isBreaking: false,
            method,
            path,
            location: `${location}.enum`,
            oldValue: oldEnum,
            newValue: added,
            description: `Allowed request enum values added at ${location}.`,
          }),
        );
      }
    } else {
      if (added.length > 0) {
        out.push(
          makeChange({
            changeType: 'response_enum_value_added',
            severity: 'major',
            isBreaking: true,
            method,
            path,
            location: `${location}.enum`,
            oldValue: oldEnum,
            newValue: added,
            description: `New response enum values added at ${location}; existing consumers may not handle them.`,
          }),
        );
      }
      if (removed.length > 0) {
        out.push(
          makeChange({
            changeType: 'constraint_relaxed',
            severity: 'minor',
            isBreaking: false,
            method,
            path,
            location: `${location}.enum`,
            oldValue: removed,
            newValue: newEnum,
            description: `Response enum values narrowed at ${location}.`,
          }),
        );
      }
    }
  }
}

function compareConstraints(
  oldS: NormalizedSchema,
  newS: NormalizedSchema,
  direction: SchemaDirection,
  method: string,
  path: string,
  location: string,
  out: ComparisonChange[],
): void {
  const lowerBoundChecks: Array<{
    key: string;
    oldVal: number | undefined;
    newVal: number | undefined;
  }> = [
    { key: 'minimum', oldVal: oldS.minimum, newVal: newS.minimum },
    { key: 'exclusiveMinimum', oldVal: oldS.exclusiveMinimum, newVal: newS.exclusiveMinimum },
    { key: 'minLength', oldVal: oldS.minLength, newVal: newS.minLength },
    { key: 'minItems', oldVal: oldS.minItems, newVal: newS.minItems },
  ];

  const upperBoundChecks: Array<{
    key: string;
    oldVal: number | undefined;
    newVal: number | undefined;
  }> = [
    { key: 'maximum', oldVal: oldS.maximum, newVal: newS.maximum },
    { key: 'exclusiveMaximum', oldVal: oldS.exclusiveMaximum, newVal: newS.exclusiveMaximum },
    { key: 'maxLength', oldVal: oldS.maxLength, newVal: newS.maxLength },
    { key: 'maxItems', oldVal: oldS.maxItems, newVal: newS.maxItems },
  ];

  for (const c of lowerBoundChecks) {
    if (c.oldVal === c.newVal) continue;
    const tightened =
      (c.oldVal === undefined && c.newVal !== undefined) ||
      (c.oldVal !== undefined && c.newVal !== undefined && c.newVal > c.oldVal);
    if (direction === 'request' && tightened) {
      out.push(
        makeChange({
          changeType: 'request_constraint_tightened',
          severity: 'major',
          isBreaking: true,
          method,
          path,
          location: `${location}.${c.key}`,
          oldValue: c.oldVal ?? null,
          newValue: c.newVal ?? null,
          description: `Request constraint ${c.key} tightened at ${location}.`,
        }),
      );
    } else if (c.oldVal !== undefined || c.newVal !== undefined) {
      out.push(
        makeChange({
          changeType: 'constraint_relaxed',
          severity: 'minor',
          isBreaking: false,
          method,
          path,
          location: `${location}.${c.key}`,
          oldValue: c.oldVal ?? null,
          newValue: c.newVal ?? null,
          description: `Constraint ${c.key} relaxed at ${location}.`,
        }),
      );
    }
  }

  for (const c of upperBoundChecks) {
    if (c.oldVal === c.newVal) continue;
    const tightened =
      (c.oldVal === undefined && c.newVal !== undefined) ||
      (c.oldVal !== undefined && c.newVal !== undefined && c.newVal < c.oldVal);
    if (direction === 'request' && tightened) {
      out.push(
        makeChange({
          changeType: 'request_constraint_tightened',
          severity: 'major',
          isBreaking: true,
          method,
          path,
          location: `${location}.${c.key}`,
          oldValue: c.oldVal ?? null,
          newValue: c.newVal ?? null,
          description: `Request constraint ${c.key} tightened at ${location}.`,
        }),
      );
    } else if (c.oldVal !== undefined || c.newVal !== undefined) {
      out.push(
        makeChange({
          changeType: 'constraint_relaxed',
          severity: 'minor',
          isBreaking: false,
          method,
          path,
          location: `${location}.${c.key}`,
          oldValue: c.oldVal ?? null,
          newValue: c.newVal ?? null,
          description: `Constraint ${c.key} relaxed at ${location}.`,
        }),
      );
    }
  }

  for (const strKey of ['pattern', 'format'] as const) {
    const ov = strKey === 'pattern' ? oldS.pattern : oldS.format;
    const nv = strKey === 'pattern' ? newS.pattern : newS.format;
    if (ov === nv) continue;
    if (direction === 'request' && nv !== undefined) {
      out.push(
        makeChange({
          changeType: 'request_constraint_tightened',
          severity: 'major',
          isBreaking: true,
          method,
          path,
          location: `${location}.${strKey}`,
          oldValue: ov ?? null,
          newValue: nv,
          description: `Request ${strKey} constraint tightened or changed at ${location}.`,
        }),
      );
    } else {
      out.push(
        makeChange({
          changeType: 'constraint_relaxed',
          severity: 'minor',
          isBreaking: false,
          method,
          path,
          location: `${location}.${strKey}`,
          oldValue: ov ?? null,
          newValue: nv ?? null,
          description: `${strKey} constraint relaxed at ${location}.`,
        }),
      );
    }
  }
}

function variantSignature(
  rawVariant: unknown,
  resolver: RefResolver,
): string {
  const norm = normalizeSchema(rawVariant, resolver);
  if (!norm) return 'unknown';
  const types = Array.from(norm.types).sort().join('|') || 'any';
  const props = Array.from(norm.properties.keys()).sort().join(',');
  return `${types}:${norm.nullable ? 'null' : 'nonnull'}:${norm.format ?? ''}:${props}`;
}

function compareCompositionVariants(
  oldVariants: unknown[] | undefined,
  newVariants: unknown[] | undefined,
  kind: 'oneOf' | 'anyOf',
  direction: SchemaDirection,
  oldResolver: RefResolver,
  newResolver: RefResolver,
  method: string,
  path: string,
  location: string,
  out: ComparisonChange[],
): void {
  if (!oldVariants && !newVariants) return;
  const oldSigs = new Set((oldVariants ?? []).map((v) => variantSignature(v, oldResolver)));
  const newSigs = new Set((newVariants ?? []).map((v) => variantSignature(v, newResolver)));

  if (oldVariants && newVariants) {
    const missingOld = Array.from(oldSigs).filter((s) => !newSigs.has(s));
    const addedNew = Array.from(newSigs).filter((s) => !oldSigs.has(s));

    if (direction === 'request' && missingOld.length > 0) {
      out.push(
        makeChange({
          changeType: 'property_type_changed_incompatible',
          severity: 'critical',
          isBreaking: true,
          method,
          path,
          location: `${location}.${kind}`,
          oldValue: Array.from(oldSigs),
          newValue: Array.from(newSigs),
          description: `Request ${kind} variants removed at ${location}.`,
        }),
      );
    } else if (direction === 'response' && addedNew.length > 0) {
      out.push(
        makeChange({
          changeType: 'property_type_changed_incompatible',
          severity: 'critical',
          isBreaking: true,
          method,
          path,
          location: `${location}.${kind}`,
          oldValue: Array.from(oldSigs),
          newValue: Array.from(newSigs),
          description: `Response ${kind} added incompatible variants at ${location}.`,
        }),
      );
    }
  } else {
    out.push(
      makeChange({
        changeType: 'property_type_changed_incompatible',
        severity: 'critical',
        isBreaking: true,
        method,
        path,
        location: `${location}.${kind}`,
        oldValue: oldVariants ? Array.from(oldSigs) : null,
        newValue: newVariants ? Array.from(newSigs) : null,
        description: `Schema ${kind} composition changed at ${location}.`,
      }),
    );
  }
}

export function diffSchemas(params: {
  oldRaw: unknown;
  newRaw: unknown;
  oldResolver: RefResolver;
  newResolver: RefResolver;
  direction: SchemaDirection;
  method: string;
  path: string;
  location: string;
  out: ComparisonChange[];
  depth?: number;
  visitedPairs?: Set<string>;
}): void {
  const depth = params.depth ?? 0;
  if (depth > 32) return;

  const visitedPairs = params.visitedPairs ?? new Set<string>();
  const oldRefKey =
    typeof (params.oldRaw as { $ref?: unknown })?.$ref === 'string'
      ? (params.oldRaw as { $ref: string }).$ref
      : '';
  const newRefKey =
    typeof (params.newRaw as { $ref?: unknown })?.$ref === 'string'
      ? (params.newRaw as { $ref: string }).$ref
      : '';
  if (oldRefKey && newRefKey) {
    const pairKey = `${oldRefKey}->${newRefKey}`;
    if (visitedPairs.has(pairKey)) return;
    visitedPairs.add(pairKey);
  }

  const oldS = normalizeSchema(params.oldRaw, params.oldResolver);
  const newS = normalizeSchema(params.newRaw, params.newResolver);
  if (!oldS || !newS) return;

  // Type compatibility
  if (!areTypesCompatible(oldS, newS, params.direction)) {
    params.out.push(
      makeChange({
        changeType: 'property_type_changed_incompatible',
        severity: 'critical',
        isBreaking: true,
        method: params.method,
        path: params.path,
        location: params.location,
        oldValue: { types: Array.from(oldS.types), nullable: oldS.nullable },
        newValue: { types: Array.from(newS.types), nullable: newS.nullable },
        description: `Incompatible type change at ${params.location}.`,
      }),
    );
    return;
  }

  compareCompositionVariants(
    oldS.oneOf,
    newS.oneOf,
    'oneOf',
    params.direction,
    params.oldResolver,
    params.newResolver,
    params.method,
    params.path,
    params.location,
    params.out,
  );
  compareCompositionVariants(
    oldS.anyOf,
    newS.anyOf,
    'anyOf',
    params.direction,
    params.oldResolver,
    params.newResolver,
    params.method,
    params.path,
    params.location,
    params.out,
  );

  compareEnums(
    oldS.enumValues,
    newS.enumValues,
    params.direction,
    params.method,
    params.path,
    params.location,
    params.out,
  );

  compareConstraints(
    oldS,
    newS,
    params.direction,
    params.method,
    params.path,
    params.location,
    params.out,
  );

  // Metadata diffs on schema
  if (
    oldS.description !== undefined &&
    newS.description !== undefined &&
    oldS.description !== newS.description
  ) {
    params.out.push(
      makeChange({
        changeType: 'description_changed',
        severity: 'info',
        isBreaking: false,
        method: params.method,
        path: params.path,
        location: `${params.location}.description`,
        oldValue: sanitizeSpecText(oldS.description),
        newValue: sanitizeSpecText(newS.description),
        description: `Description changed at ${params.location}.`,
      }),
    );
  }

  if (
    oldS.example !== undefined &&
    newS.example !== undefined &&
    JSON.stringify(oldS.example) !== JSON.stringify(newS.example)
  ) {
    params.out.push(
      makeChange({
        changeType: 'example_changed',
        severity: 'info',
        isBreaking: false,
        method: params.method,
        path: params.path,
        location: `${params.location}.example`,
        oldValue: oldS.example,
        newValue: newS.example,
        description: `Example changed at ${params.location}.`,
      }),
    );
  }

  // Object properties
  const allPropNames = new Set([...oldS.properties.keys(), ...newS.properties.keys()]);
  for (const propName of Array.from(allPropNames).sort()) {
    const oldProp = oldS.properties.get(propName);
    const newProp = newS.properties.get(propName);
    const propLoc = `${params.location}.properties.${propName}`;
    const wasReq = oldS.required.has(propName);
    const isReq = newS.required.has(propName);

    if (!oldProp && newProp) {
      if (params.direction === 'request') {
        params.out.push(
          makeChange({
            changeType: isReq
              ? 'request_property_added_required'
              : 'request_property_added_optional',
            severity: isReq ? 'critical' : 'minor',
            isBreaking: isReq,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: null,
            newValue: { required: isReq },
            description: isReq
              ? `New required request property "${propName}" added.`
              : `New optional request property "${propName}" added.`,
          }),
        );
      } else {
        params.out.push(
          makeChange({
            changeType: 'response_property_added',
            severity: 'minor',
            isBreaking: false,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: null,
            newValue: { required: isReq },
            description: `New response property "${propName}" added.`,
          }),
        );
      }
      continue;
    }

    if (oldProp && !newProp) {
      if (params.direction === 'response') {
        params.out.push(
          makeChange({
            changeType: 'response_property_removed',
            severity: 'critical',
            isBreaking: true,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: { required: wasReq },
            newValue: null,
            description: `Response property "${propName}" removed.`,
          }),
        );
      } else {
        params.out.push(
          makeChange({
            changeType: 'request_param_removed',
            severity: 'major',
            isBreaking: true,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: { required: wasReq },
            newValue: null,
            description: `Request property "${propName}" removed.`,
          }),
        );
      }
      continue;
    }

    if (oldProp && newProp) {
      if (!wasReq && isReq && params.direction === 'request') {
        params.out.push(
          makeChange({
            changeType: 'request_property_became_required',
            severity: 'major',
            isBreaking: true,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: { required: false },
            newValue: { required: true },
            description: `Request property "${propName}" became required.`,
          }),
        );
      } else if (wasReq && !isReq && params.direction === 'response') {
        params.out.push(
          makeChange({
            changeType: 'response_property_became_optional',
            severity: 'major',
            isBreaking: true,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: { required: true },
            newValue: { required: false },
            description: `Response property "${propName}" became optional.`,
          }),
        );
      } else if (wasReq !== isReq) {
        params.out.push(
          makeChange({
            changeType: 'constraint_relaxed',
            severity: 'minor',
            isBreaking: false,
            method: params.method,
            path: params.path,
            location: propLoc,
            oldValue: { required: wasReq },
            newValue: { required: isReq },
            description: `Property "${propName}" requirement relaxed.`,
          }),
        );
      }

      diffSchemas({
        oldRaw: oldProp,
        newRaw: newProp,
        oldResolver: params.oldResolver,
        newResolver: params.newResolver,
        direction: params.direction,
        method: params.method,
        path: params.path,
        location: propLoc,
        out: params.out,
        depth: depth + 1,
        visitedPairs,
      });
    }
  }

  // Array items
  if (oldS.items && newS.items) {
    diffSchemas({
      oldRaw: oldS.items,
      newRaw: newS.items,
      oldResolver: params.oldResolver,
      newResolver: params.newResolver,
      direction: params.direction,
      method: params.method,
      path: params.path,
      location: `${params.location}.items`,
      out: params.out,
      depth: depth + 1,
      visitedPairs,
    });
  }
}
