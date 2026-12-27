import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import multer from 'multer';
import type { Env } from '../../config/env';
import { AppError, BadRequestError } from '../../lib/errors';
import { requireAuth } from '../../middleware/requireAuth';
import { SpecsRepository } from '../../repositories/specs.repository';
import { MAX_SPEC_BYTES } from './parser/specParser.core';
import type { WorkerParseOptions } from './parser/specParser.service';
import { SpecsController } from './specs.controller';
import { SpecsService } from './specs.service';

export interface SpecsRouterOptions {
  env: Env;
  enableRateLimit?: boolean;
  parserOptions?: WorkerParseOptions;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_SPEC_BYTES,
    files: 1,
    fields: 5,
    fieldSize: 1024,
  },
});

function requireMultipartContentType(req: Request, _res: Response, next: NextFunction): void {
  const ct = req.header('content-type') ?? '';
  if (!ct.toLowerCase().startsWith('multipart/form-data')) {
    next(
      new AppError(
        'Specification upload requires Content-Type: multipart/form-data',
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      ),
    );
    return;
  }
  next();
}

function handleMultipartUpload(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(
          new AppError(
            `Uploaded file exceeds maximum ${MAX_SPEC_BYTES} byte limit`,
            413,
            'SPEC_TOO_LARGE',
          ),
        );
        return;
      }
      next(new BadRequestError(`Invalid multipart upload: ${err.message}`, 'INVALID_UPLOAD'));
      return;
    }
    next(err);
  });
}

export function createSpecsRouter(options: SpecsRouterOptions): Router {
  const router = Router({ mergeParams: true });
  const service = new SpecsService(new SpecsRepository(), options.env, options.parserOptions);
  const controller = new SpecsController(service);

  router.use(requireAuth);

  // Per-user upload rate limit: 20 uploads / hour
  const uploadUserLimiter =
    options.enableRateLimit !== false
      ? rateLimit({
          windowMs: 60 * 60 * 1000,
          limit: 20,
          keyGenerator: (req) => req.auth?.userId ?? ipKeyGenerator(req.ip ?? '127.0.0.1'),
          standardHeaders: 'draft-8',
          legacyHeaders: false,
          handler: (req, res) => {
            res.status(429).json({
              error: {
                code: 'RATE_LIMITED',
                message: 'Upload rate limit exceeded. Please try again later.',
                requestId: req.requestId ?? null,
              },
            });
          },
        })
      : (_req: Request, _res: Response, next: NextFunction) => next();

  router.post(
    '/',
    uploadUserLimiter,
    requireMultipartContentType,
    handleMultipartUpload,
    controller.upload,
  );
  router.get('/', controller.list);
  router.get('/:specId', controller.getOne);
  router.get('/:specId/content', controller.getContent);
  router.delete('/:specId', controller.remove);

  return router;
}
