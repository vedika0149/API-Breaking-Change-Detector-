export type SpecFormat = 'json' | 'yaml';
export type SpecVersion = 'openapi2' | 'openapi3.0' | 'openapi3.1';

export type SpecParseErrorCode =
  | 'SPEC_TOO_LARGE'
  | 'SPEC_INVALID_FORMAT'
  | 'SPEC_INVALID_STRUCTURE'
  | 'SPEC_UNSUPPORTED_VERSION'
  | 'SPEC_EXTERNAL_REF'
  | 'SPEC_TOO_COMPLEX'
  | 'SPEC_PARSE_TIMEOUT';

export class SpecParseError extends Error {
  public readonly code: SpecParseErrorCode;
  public readonly statusCode: number;

  constructor(code: SpecParseErrorCode, message: string, statusCode = 422) {
    super(message);
    this.name = 'SpecParseError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ParsedSpecResult {
  format: SpecFormat;
  specVersion: SpecVersion;
  contentSha256: string;
  normalizedContent: Record<string, unknown>;
  normalizedByteSize: number;
}
