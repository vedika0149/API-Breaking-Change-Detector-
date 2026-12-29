import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  ComparisonEngineError,
  type ComparisonEngineOptions,
  type ComparisonEngineResult,
  type SpecInput,
} from '../engine/engine.types';

export interface RunComparisonWorkerOptions extends ComparisonEngineOptions {
  timeoutMs?: number;
  maxOldGenerationSizeMb?: number;
}

export async function runComparisonInWorker(
  oldSpec: SpecInput,
  newSpec: SpecInput,
  options: RunComparisonWorkerOptions = {},
): Promise<ComparisonEngineResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxOldGenerationSizeMb = options.maxOldGenerationSizeMb ?? 256;

  const isTs = __filename.endsWith('.ts');
  const workerPath = path.join(
    __dirname,
    isTs ? 'comparison.worker.ts' : 'comparison.worker.js',
  );

  return new Promise<ComparisonEngineResult>((resolve, reject) => {
    let settled = false;

    const worker = new Worker(workerPath, {
      workerData: {
        oldSpec,
        newSpec,
        options: {
          maxChanges: options.maxChanges,
          maxVisitedNodes: options.maxVisitedNodes,
        },
      },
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
        new ComparisonEngineError(
          'COMPARISON_TIMEOUT',
          `Comparison exceeded ${timeoutMs}ms time limit`,
        ),
      );
    }, timeoutMs);
    timer.unref();

    worker.on(
      'message',
      (
        msg:
          | { ok: true; result: ComparisonEngineResult }
          | { ok: false; error: { code: string; message: string } },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (msg.ok) {
          resolve(msg.result);
        } else {
          const code =
            msg.error.code === 'COMPARISON_UNSUPPORTED_VERSION_PAIR' ||
            msg.error.code === 'COMPARISON_TOO_COMPLEX' ||
            msg.error.code === 'COMPARISON_TIMEOUT'
              ? msg.error.code
              : 'COMPARISON_TOO_COMPLEX';
          reject(new ComparisonEngineError(code, msg.error.message));
        }
      },
    );

    worker.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ComparisonEngineError('COMPARISON_TOO_COMPLEX', 'Comparison worker failed'));
    });

    worker.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new ComparisonEngineError(
          'COMPARISON_TOO_COMPLEX',
          `Comparison worker exited unexpectedly (${code})`,
        ),
      );
    });
  });
}
