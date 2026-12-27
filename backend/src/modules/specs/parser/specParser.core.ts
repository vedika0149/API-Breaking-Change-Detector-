import crypto from 'node:crypto';
import SwaggerParser from '@apidevtools/swagger-parser';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import YAML from 'yaml';
import oas31Schema from './oas31.schema.json';
import {
  SpecParseError,
  type ParsedSpecResult,
  type SpecFormat,
  type SpecVersion,
} from './specParser.types';

export const MAX_SPEC_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_AST_DEPTH = 64;
export const MAX_AST_NODES = 300_000;
export const MAX_STRING_LENGTH = 100 * 1024; // 100 KB
export const MAX_ARRAY_LENGTH = 10_000;
export const MAX_YAML_ALIASES = 50;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ajv2020 = new Ajv2020({
  strict: false,
  allErrors: false,
  validateSchema: false,
});
addFormats(ajv2020);
const validateOas31 = ajv2020.compile(oas31Schema);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isSemver3x(value: string, majorMinorPrefix: string): boolean {
  if (!value.startsWith(majorMinorPrefix)) return false;
  const rest = value.slice(majorMinorPrefix.length);
  const patchPart = rest.split('-')[0] ?? '';
  return patchPart.length > 0 && /^\d+$/.test(patchPart);
}

/**
 * Iterative AST walk (no recursion, preventing call-stack overflow) that:
 * 1. Enforces max depth, max total nodes (catching YAML alias bombs), max string
 *    length, and max array length.
 * 2. Rejects prototype-pollution keys (__proto__, constructor, prototype) and
 *    YAML merge keys (<<).
 * 3. Rejects any external $ref / $dynamicRef / $id / $schema references before
 *    OpenAPI validation runs.
 */
function inspectAndNormalizeIteratively(root: unknown, format: SpecFormat): unknown {
  interface Frame {
    value: unknown;
    depth: number;
    parent: Record<string, unknown> | unknown[] | null;
    key: string | number | null;
  }

  let nodeCount = 0;
  let normalizedRoot: unknown = null;
  const stack: Frame[] = [{ value: root, depth: 0, parent: null, key: null }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    nodeCount += 1;
    if (nodeCount > MAX_AST_NODES) {
      throw new SpecParseError(
        'SPEC_TOO_COMPLEX',
        `Specification exceeds maximum node count (${MAX_AST_NODES})`,
      );
    }
    if (frame.depth > MAX_AST_DEPTH) {
      throw new SpecParseError(
        'SPEC_TOO_COMPLEX',
        `Specification exceeds maximum nesting depth (${MAX_AST_DEPTH})`,
      );
    }

    const val = frame.value;
    let outVal: unknown;

    if (val === null || typeof val === 'boolean' || typeof val === 'number') {
      outVal = val;
    } else if (typeof val === 'string') {
      if (val.length > MAX_STRING_LENGTH) {
        throw new SpecParseError(
          'SPEC_TOO_COMPLEX',
          `Specification contains a string exceeding ${MAX_STRING_LENGTH} characters`,
        );
      }
      outVal = val;
    } else if (Array.isArray(val)) {
      if (val.length > MAX_ARRAY_LENGTH) {
        throw new SpecParseError(
          'SPEC_TOO_COMPLEX',
          `Specification contains an array exceeding ${MAX_ARRAY_LENGTH} items`,
        );
      }
      const arr: unknown[] = [];
      outVal = arr;
      for (let i = val.length - 1; i >= 0; i--) {
        stack.push({ value: val.at(i), depth: frame.depth + 1, parent: arr, key: i });
      }
    } else if (Buffer.isBuffer(val) || ArrayBuffer.isView(val)) {
      throw new SpecParseError(
        'SPEC_INVALID_FORMAT',
        'Binary YAML/JSON tags are not allowed in specifications',
      );
    } else if (typeof val === 'object') {
      const obj: Record<string, unknown> = {};
      outVal = obj;
      const keys = Object.getOwnPropertyNames(val);
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys.at(i)!;
        if (FORBIDDEN_KEYS.has(k)) {
          throw new SpecParseError(
            'SPEC_INVALID_STRUCTURE',
            `Forbidden property key "${k}" is not allowed`,
          );
        }
        if (format === 'yaml' && k === '<<') {
          throw new SpecParseError(
            'SPEC_INVALID_FORMAT',
            'YAML merge keys (<<) are not allowed',
          );
        }

        const propVal = Object.getOwnPropertyDescriptor(val, k)?.value;
        if (k === '$ref' || k === '$dynamicRef') {
          if (typeof propVal !== 'string' || !propVal.startsWith('#/')) {
            throw new SpecParseError(
              'SPEC_EXTERNAL_REF',
              `External or non-local ${k} references are prohibited; only local "#/" refs are allowed`,
            );
          }
        } else if (k === '$id' || k === '$schema') {
          if (
            typeof propVal === 'string' &&
            /^(?:https?:|file:|\/\/)/i.test(propVal.trim())
          ) {
            throw new SpecParseError(
              'SPEC_EXTERNAL_REF',
              `External ${k} URI references are prohibited`,
            );
          }
        }

        stack.push({ value: propVal, depth: frame.depth + 1, parent: obj, key: k });
      }
    } else {
      throw new SpecParseError(
        'SPEC_INVALID_FORMAT',
        'Specification contains unsupported JavaScript value types',
      );
    }

    if (frame.parent === null) {
      normalizedRoot = outVal;
    } else if (Array.isArray(frame.parent) && typeof frame.key === 'number') {
      frame.parent.splice(frame.key, 0, outVal);
    } else if (!Array.isArray(frame.parent) && typeof frame.key === 'string') {
      Object.defineProperty(frame.parent, frame.key, {
        value: outVal,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return normalizedRoot;
}

function detectSpecVersion(doc: Record<string, unknown>): SpecVersion {
  if (doc.swagger === '2.0') {
    return 'openapi2';
  }
  if (typeof doc.openapi === 'string') {
    if (isSemver3x(doc.openapi, '3.0.')) {
      return 'openapi3.0';
    }
    if (isSemver3x(doc.openapi, '3.1.')) {
      return 'openapi3.1';
    }
  }
  throw new SpecParseError(
    'SPEC_UNSUPPORTED_VERSION',
    'Unsupported specification version; only Swagger 2.0, OpenAPI 3.0.x, and OpenAPI 3.1.x are supported',
  );
}

/**
 * Iterative canonical JSON serializer (key-sorted) for deterministic SHA-256 hashing.
 */
function canonicalJsonStringify(root: unknown): string {
  const stack: Array<{ type: 'val'; value: unknown } | { type: 'lit'; text: string }> = [
    { type: 'val', value: root },
  ];
  const out: string[] = [];

  while (stack.length > 0) {
    const item = stack.pop()!;
    if (item.type === 'lit') {
      out.push(item.text);
      continue;
    }

    const v = item.value;
    if (v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') {
      out.push(JSON.stringify(v));
    } else if (Array.isArray(v)) {
      stack.push({ type: 'lit', text: ']' });
      for (let i = v.length - 1; i >= 0; i--) {
        stack.push({ type: 'val', value: v.at(i) });
        if (i > 0) stack.push({ type: 'lit', text: ',' });
      }
      stack.push({ type: 'lit', text: '[' });
    } else if (typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>)
        .filter(([, propVal]) => propVal !== undefined)
        .sort(([a], [b]) => a.localeCompare(b));
      stack.push({ type: 'lit', text: '}' });
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries.at(i)!;
        stack.push({ type: 'val', value: entry[1] });
        stack.push({ type: 'lit', text: `${JSON.stringify(entry[0])}:` });
        if (i > 0) stack.push({ type: 'lit', text: ',' });
      }
      stack.push({ type: 'lit', text: '{' });
    }
  }

  return out.join('');
}

export async function parseAndValidateSpecBytes(rawBytes: Uint8Array): Promise<ParsedSpecResult> {
  // a. Size check, strict UTF-8 validation, and NUL byte rejection
  if (rawBytes.byteLength === 0) {
    throw new SpecParseError('SPEC_INVALID_FORMAT', 'Uploaded specification file is empty');
  }
  if (rawBytes.byteLength > MAX_SPEC_BYTES) {
    throw new SpecParseError(
      'SPEC_TOO_LARGE',
      `Specification exceeds maximum allowed size (${MAX_SPEC_BYTES} bytes)`,
      413,
    );
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
  } catch {
    throw new SpecParseError('SPEC_INVALID_FORMAT', 'Specification must be valid UTF-8 text');
  }

  if (text.includes('\u0000')) {
    throw new SpecParseError(
      'SPEC_INVALID_FORMAT',
      'Specification contains prohibited NUL (\\u0000) bytes',
    );
  }

  // b. Strip optional UTF-8 BOM and check for XML/HTML
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.length === 0) {
    throw new SpecParseError('SPEC_INVALID_FORMAT', 'Uploaded specification file is empty');
  }
  if (trimmed.startsWith('<')) {
    throw new SpecParseError(
      'SPEC_INVALID_FORMAT',
      'XML and HTML payloads are not supported; upload OpenAPI JSON or YAML',
    );
  }

  // c. Parse JSON or YAML (eemeli/yaml with core schema, maxAliasCount, uniqueKeys, strict)
  let format: SpecFormat;
  let rawParsed: unknown;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    format = 'json';
    try {
      rawParsed = JSON.parse(trimmed);
    } catch {
      throw new SpecParseError('SPEC_INVALID_FORMAT', 'Invalid JSON syntax in specification');
    }
  } else {
    format = 'yaml';
    try {
      const doc = YAML.parseDocument(trimmed, {
        schema: 'core',
        uniqueKeys: true,
        strict: true,
        merge: false,
      });
      if (doc.errors.length > 0) {
        const line = doc.errors[0]?.linePos?.[0]?.line;
        throw new SpecParseError(
          'SPEC_INVALID_FORMAT',
          line
            ? `Invalid or unsafe YAML syntax near line ${line}`
            : 'Invalid or unsafe YAML syntax in specification',
        );
      }
      if (doc.warnings.length > 0) {
        const line = doc.warnings[0]?.linePos?.[0]?.line;
        throw new SpecParseError(
          'SPEC_INVALID_FORMAT',
          line
            ? `Unsupported YAML tag or directive near line ${line}`
            : 'Unsupported YAML tag or directive in specification',
        );
      }
      rawParsed = doc.toJS({ maxAliasCount: MAX_YAML_ALIASES });
    } catch (err) {
      if (err instanceof SpecParseError) {
        throw err;
      }
      const yamlErr = err as { linePos?: Array<{ line: number }> };
      const line = yamlErr.linePos?.[0]?.line;
      throw new SpecParseError(
        'SPEC_INVALID_FORMAT',
        line
          ? `Invalid or unsafe YAML syntax near line ${line}`
          : 'Invalid or unsafe YAML syntax in specification',
      );
    }
  }

  // d & e. Iterative walk, complexity/prototype/external-ref checks, plain-JSON normalization
  const normalized = inspectAndNormalizeIteratively(rawParsed, format);
  if (!isPlainObject(normalized)) {
    throw new SpecParseError(
      'SPEC_INVALID_STRUCTURE',
      'Specification root must be a JSON/YAML object',
    );
  }

  const serializedBytes = Buffer.byteLength(JSON.stringify(normalized), 'utf8');
  if (serializedBytes > MAX_SPEC_BYTES) {
    throw new SpecParseError(
      'SPEC_TOO_LARGE',
      'Normalized specification exceeds maximum 5 MB limit',
      413,
    );
  }

  // f. Detect OpenAPI/Swagger version
  const specVersion = detectSpecVersion(normalized);

  // g. Validate OpenAPI structure with ALL external resolution disabled
  if (specVersion === 'openapi3.1') {
    const valid = validateOas31(normalized);
    if (!valid) {
      throw new SpecParseError(
        'SPEC_INVALID_STRUCTURE',
        'Specification failed openapi3.1 schema validation',
      );
    }
  } else {
    try {
      await SwaggerParser.validate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        structuredClone(normalized) as any,
        {
          resolve: { external: false, file: false, http: false },
          validate: { schema: true, spec: true },
        },
      );
    } catch {
      throw new SpecParseError(
        'SPEC_INVALID_STRUCTURE',
        `Specification failed ${specVersion} schema validation`,
      );
    }
  }

  // h. Compute SHA-256 of canonical (key-sorted) JSON
  const canonical = canonicalJsonStringify(normalized);
  const contentSha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');

  return {
    format,
    specVersion,
    contentSha256,
    normalizedContent: normalized,
    normalizedByteSize: serializedBytes,
  };
}
