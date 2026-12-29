import { parentPort, workerData } from 'node:worker_threads';
import { compareSpecs } from '../engine/compareSpecs';
import {
  ComparisonEngineError,
  type ComparisonEngineOptions,
  type SpecInput,
} from '../engine/engine.types';

async function run(): Promise<void> {
  if (!parentPort) {
    throw new Error('comparison.worker must run inside a worker thread');
  }

  try {
    const data = workerData as {
      oldSpec: SpecInput;
      newSpec: SpecInput;
      options: ComparisonEngineOptions;
    };
    const result = compareSpecs(data.oldSpec, data.newSpec, data.options);
    parentPort.postMessage({ ok: true, result });
  } catch (err) {
    if (err instanceof ComparisonEngineError) {
      parentPort.postMessage({
        ok: false,
        error: { code: err.code, message: err.message },
      });
    } else {
      parentPort.postMessage({
        ok: false,
        error: { code: 'COMPARISON_INTERNAL_ERROR', message: 'Comparison engine failed' },
      });
    }
  }
}

void run();
