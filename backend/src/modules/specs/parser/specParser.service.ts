import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { SpecParseError, type ParsedSpecResult, type SpecParseErrorCode } from './specParser.types';

export interface WorkerParseOptions {
  timeoutMs?: number;
  maxOldGenerationSizeMb?: number;
}

const DEFAULT_PARSE_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_OLD_GEN_MB = 256;

export async function parseSpecInWorker(
  rawBuffer: Buffer,
  options: WorkerParseOptions = {},
): Promise<ParsedSpecResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS;
  const maxOldGenerationSizeMb = options.maxOldGenerationSizeMb ?? DEFAULT_MAX_OLD_GEN_MB;

  const isTs = __filename.endsWith('.ts');
  const workerPath = path.join(
    __dirname,
    isTs ? 'specParser.worker.ts' : 'specParser.worker.js',
  );

  return new Promise<ParsedSpecResult>((resolve, reject) => {
    let settled = false;

    const worker = new Worker(workerPath, {
      workerData: new Uint8Array(rawBuffer),
      resourceLimits: {
        maxOldGenerationSizeMb,
        maxYoungGenerationSizeMb: 32,
      },
      ...(isTs ? { execArgv: ['--import', 'tsx'] } : {}),
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      reject(
        new SpecParseError(
          'SPEC_PARSE_TIMEOUT',
          `Specification parsing exceeded ${timeoutMs}ms time limit`,
          422,
        ),
      );
    }, timeoutMs);
    timer.unref();

    worker.on(
      'message',
      (
        msg:
          | { ok: true; result: ParsedSpecResult }
          | { ok: false; error: { code: SpecParseErrorCode; message: string; statusCode: number } },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (msg.ok) {
          resolve(msg.result);
        } else {
          reject(new SpecParseError(msg.error.code, msg.error.message, msg.error.statusCode));
        }
      },
    );

    worker.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new SpecParseError(
          'SPEC_INVALID_FORMAT',
          'Specification parser worker failed',
          422,
        ),
      );
    });

    worker.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new SpecParseError(
          code === 0 ? 'SPEC_INVALID_FORMAT' : 'SPEC_TOO_COMPLEX',
          'Specification parser worker terminated unexpectedly',
          422,
        ),
      );
    });
  });
}
