import { ComparisonEngineError, isPlainObject } from './engine.types';

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function decodePointerSegment(seg: string): string {
  return seg.replace(/~1/g, '/').replace(/~0/g, '~');
}

export class RefResolver {
  private readonly root: Record<string, unknown>;
  private readonly memo = new Map<string, unknown>();
  private readonly resolving = new Set<string>();
  private readonly maxVisitedNodes: number;
  private visitedNodes = 0;

  constructor(root: Record<string, unknown>, maxVisitedNodes = 500_000) {
    this.root = root;
    this.maxVisitedNodes = maxVisitedNodes;
  }

  public countVisit(): void {
    this.visitedNodes += 1;
    if (this.visitedNodes > this.maxVisitedNodes) {
      throw new ComparisonEngineError(
        'COMPARISON_TOO_COMPLEX',
        `Comparison exceeded visited node budget (${this.maxVisitedNodes})`,
      );
    }
  }

  public resolvePointer(ref: string): unknown {
    this.countVisit();
    if (!ref.startsWith('#/')) return undefined;
    if (this.memo.has(ref)) return this.memo.get(ref);

    const segments = ref.slice(2).split('/').map(decodePointerSegment);
    let current: unknown = this.root;

    for (const seg of segments) {
      if (FORBIDDEN_SEGMENTS.has(seg)) {
        return undefined;
      }
      if (Array.isArray(current)) {
        const idx = Number(seg);
        if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
        current = current.at(idx);
      } else if (isPlainObject(current)) {
        if (!Object.prototype.hasOwnProperty.call(current, seg)) return undefined;
        current = Object.getOwnPropertyDescriptor(current, seg)?.value;
      } else {
        return undefined;
      }
    }

    this.memo.set(ref, current);
    return current;
  }

  /**
   * Lazily resolves internal `#/...` `$ref` chains with cycle detection.
   * Returns `null` if a cycle is detected or the target cannot be resolved.
   */
  public deref(val: unknown, activeRefs: Set<string> = new Set()): Record<string, unknown> | null {
    this.countVisit();
    if (!isPlainObject(val)) return null;

    const ref = typeof val.$ref === 'string' ? val.$ref : null;
    if (!ref) return val;

    if (!ref.startsWith('#/')) return null;
    if (this.resolving.has(ref) || activeRefs.has(ref)) {
      return null;
    }

    const target = this.resolvePointer(ref);
    if (!isPlainObject(target)) return null;

    this.resolving.add(ref);
    activeRefs.add(ref);
    try {
      const resolvedTarget = this.deref(target, activeRefs);
      if (!resolvedTarget) return null;
      // Preserve sibling properties (OpenAPI 3.1 allows sibling keywords next to $ref)
      const merged: Record<string, unknown> = { ...resolvedTarget };
      for (const [k, v] of Object.entries(val)) {
        if (k !== '$ref' && !FORBIDDEN_SEGMENTS.has(k)) {
          Object.defineProperty(merged, k, {
            value: v,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      return merged;
    } finally {
      this.resolving.delete(ref);
      activeRefs.delete(ref);
    }
  }
}

export interface NormalizedSchema {
  types: Set<string>;
  nullable: boolean;
  format?: string;
  enumValues?: string[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  properties: Map<string, Record<string, unknown>>;
  required: Set<string>;
  items?: Record<string, unknown>;
  oneOf?: unknown[];
  anyOf?: unknown[];
  description?: string;
  example?: unknown;
}

/**
 * Normalizes a JSON Schema / OpenAPI 2.0 / 3.0 / 3.1 schema object into a
 * unified representation, flattening `allOf` and reconciling 3.0 <-> 3.1
 * (`nullable` <-> `type: [..., "null"]`, boolean vs numeric `exclusiveMinimum`).
 */
export function normalizeSchema(
  raw: unknown,
  resolver: RefResolver,
  seenRefs: Set<string> = new Set(),
  depth = 0,
): NormalizedSchema | null {
  resolver.countVisit();
  if (depth > 32) return null;

  const obj = resolver.deref(raw, seenRefs);
  if (!obj) return null;

  const out: NormalizedSchema = {
    types: new Set<string>(),
    nullable: obj.nullable === true,
    properties: new Map<string, Record<string, unknown>>(),
    required: new Set<string>(),
  };

  if (typeof obj.type === 'string') {
    if (obj.type === 'null') {
      out.nullable = true;
    } else {
      out.types.add(obj.type);
    }
  } else if (Array.isArray(obj.type)) {
    for (const t of obj.type) {
      if (t === 'null') {
        out.nullable = true;
      } else if (typeof t === 'string') {
        out.types.add(t);
      }
    }
  }

  if (typeof obj.format === 'string') out.format = obj.format;
  if (typeof obj.pattern === 'string') out.pattern = obj.pattern;
  if (typeof obj.description === 'string') out.description = obj.description;
  if (obj.example !== undefined) out.example = obj.example;

  if (Array.isArray(obj.enum)) {
    out.enumValues = obj.enum.map((v) => JSON.stringify(v));
  }

  if (typeof obj.minimum === 'number') out.minimum = obj.minimum;
  if (typeof obj.maximum === 'number') out.maximum = obj.maximum;

  // 3.0 boolean exclusiveMinimum/Maximum vs 3.1 numeric
  if (typeof obj.exclusiveMinimum === 'number') {
    out.exclusiveMinimum = obj.exclusiveMinimum;
  } else if (obj.exclusiveMinimum === true && typeof obj.minimum === 'number') {
    out.exclusiveMinimum = obj.minimum;
    out.minimum = undefined;
  }

  if (typeof obj.exclusiveMaximum === 'number') {
    out.exclusiveMaximum = obj.exclusiveMaximum;
  } else if (obj.exclusiveMaximum === true && typeof obj.maximum === 'number') {
    out.exclusiveMaximum = obj.maximum;
    out.maximum = undefined;
  }

  if (typeof obj.minLength === 'number') out.minLength = obj.minLength;
  if (typeof obj.maxLength === 'number') out.maxLength = obj.maxLength;
  if (typeof obj.minItems === 'number') out.minItems = obj.minItems;
  if (typeof obj.maxItems === 'number') out.maxItems = obj.maxItems;

  if (isPlainObject(obj.properties)) {
    for (const [propName, propVal] of Object.entries(obj.properties)) {
      if (!FORBIDDEN_SEGMENTS.has(propName) && isPlainObject(propVal)) {
        out.properties.set(propName, propVal);
      }
    }
  }

  if (Array.isArray(obj.required)) {
    for (const r of obj.required) {
      if (typeof r === 'string') out.required.add(r);
    }
  }

  if (isPlainObject(obj.items)) {
    out.items = obj.items;
  }

  if (Array.isArray(obj.oneOf)) out.oneOf = obj.oneOf;
  if (Array.isArray(obj.anyOf)) out.anyOf = obj.anyOf;

  // Merge allOf defensively
  if (Array.isArray(obj.allOf)) {
    for (const sub of obj.allOf) {
      const subNorm = normalizeSchema(sub, resolver, new Set(seenRefs), depth + 1);
      if (!subNorm) continue;
      for (const t of subNorm.types) out.types.add(t);
      if (subNorm.nullable) out.nullable = true;
      for (const [k, v] of subNorm.properties.entries()) {
        out.properties.set(k, v);
      }
      for (const r of subNorm.required) out.required.add(r);
      if (!out.items && subNorm.items) out.items = subNorm.items;
    }
  }

  return out;
}
