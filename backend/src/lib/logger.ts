import pino from 'pino';

const isTest = process.env.NODE_ENV === 'test';
const level = isTest ? 'silent' : (process.env.LOG_LEVEL ?? 'info');

export const logger = pino({
  level,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.password_hash',
      '*.token',
      '*.accessToken',
      '*.refreshToken',
      '*.secret',
    ],
    censor: '[REDACTED]',
  },
  base: {
    service: 'api-break-backend',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});
