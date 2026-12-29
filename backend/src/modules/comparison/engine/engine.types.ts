export type ChangeSeverity = 'critical' | 'major' | 'minor' | 'info';

export type ChangeType =
  // critical (breaking)
  | 'path_removed'
  | 'operation_removed'
  | 'request_param_added_required'
  | 'request_body_added_required'
  | 'request_property_added_required'
  | 'response_success_code_removed'
  | 'response_property_removed'
  | 'property_type_changed_incompatible'
  | 'security_requirement_added'
  // major (breaking)
  | 'request_param_became_required'
  | 'request_property_became_required'
  | 'request_param_removed'
  | 'request_enum_value_removed'
  | 'request_constraint_tightened'
  | 'response_property_became_optional'
  | 'response_enum_value_added'
  | 'response_media_type_removed'
  | 'request_media_type_removed'
  | 'response_success_code_changed'
  // minor (non-breaking)
  | 'path_added'
  | 'operation_added'
  | 'request_param_added_optional'
  | 'request_property_added_optional'
  | 'response_property_added'
  | 'response_code_added'
  | 'request_enum_value_added'
  | 'constraint_relaxed'
  | 'deprecated_added'
  | 'operation_id_changed'
  // info (non-breaking)
  | 'description_changed'
  | 'summary_changed'
  | 'example_changed'
  | 'tags_changed'
  | 'server_changed'
  | 'path_param_renamed'
  | 'title_version_changed';

export type ComparisonEngineErrorCode =
  | 'COMPARISON_UNSUPPORTED_VERSION_PAIR'
  | 'COMPARISON_TOO_COMPLEX'
  | 'COMPARISON_TIMEOUT';

export class ComparisonEngineError extends Error {
  public readonly code: ComparisonEngineErrorCode;

  constructor(code: ComparisonEngineErrorCode, message: string) {
    super(message);
    this.name = 'ComparisonEngineError';
    this.code = code;
  }
}

export interface ComparisonChange {
  changeType: ChangeType;
  severity: ChangeSeverity;
  isBreaking: boolean;
  method: string;
  path: string;
  location: string;
  oldValue: unknown;
  newValue: unknown;
  description: string;
}

export interface ComparisonEngineOptions {
  maxChanges?: number;
  maxVisitedNodes?: number;
}

export interface ComparisonEngineResult {
  changes: ComparisonChange[];
  truncated: boolean;
  breakingCount: number;
  nonBreakingCount: number;
  criticalCount: number;
  majorCount: number;
  minorCount: number;
  infoCount: number;
}

export interface SpecInput {
  specVersion: string;
  content: Record<string, unknown>;
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function sanitizeSpecText(value: unknown, maxLen = 200): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 3)}...`;
}

const MAX_VALUE_JSON_BYTES = 2048;

export function truncateJsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value === null) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return null;
    if (serialized.length <= MAX_VALUE_JSON_BYTES) {
      return value;
    }
    return {
      _truncated: true,
      preview: serialized.slice(0, MAX_VALUE_JSON_BYTES - 128),
    };
  } catch {
    return { _truncated: true, preview: '[unserializable]' };
  }
}

export function makeChange(input: {
  changeType: ChangeType;
  severity: ChangeSeverity;
  isBreaking: boolean;
  method: string;
  path: string;
  location: string;
  oldValue?: unknown;
  newValue?: unknown;
  description: string;
}): ComparisonChange {
  return {
    changeType: input.changeType,
    severity: input.severity,
    isBreaking: input.isBreaking,
    method: input.method.slice(0, 16),
    path: input.path.slice(0, 512),
    location: input.location.slice(0, 512),
    oldValue: truncateJsonValue(input.oldValue),
    newValue: truncateJsonValue(input.newValue),
    description: input.description.slice(0, 1000),
  };
}
