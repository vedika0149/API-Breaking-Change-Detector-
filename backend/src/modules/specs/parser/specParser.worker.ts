import { parentPort, workerData } from 'node:worker_threads';
import { parseAndValidateSpecBytes } from './specParser.core';
import { SpecParseError } from './specParser.types';

async function run(): Promise<void> {
  if (!parentPort) {
    throw new Error('specParser.worker must be run inside a worker thread');
  }

  try {
    const bytes = workerData as Uint8Array;
    const result = await parseAndValidateSpecBytes(bytes);
    parentPort.postMessage({ ok: true, result });
  } catch (err) {
    if (err instanceof SpecParseError) {
      parentPort.postMessage({
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          statusCode: err.statusCode,
        },
      });
    } else {
      parentPort.postMessage({
        ok: false,
        error: {
          code: 'SPEC_INVALID_FORMAT',
          message: 'Failed to parse specification',
          statusCode: 422,
        },
      });
    }
  }
}

void run();
