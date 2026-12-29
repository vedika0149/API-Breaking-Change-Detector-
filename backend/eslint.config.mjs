import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'prisma/**', 'prisma.config.js'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  security.configs.recommended,
  {
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'child_process',
              message: 'child_process is prohibited in backend runtime code.',
            },
            {
              name: 'node:child_process',
              message: 'node:child_process is prohibited in backend runtime code.',
            },
            {
              name: '../db/prisma',
              importNames: ['withPublicAuthRlsContext', 'withComparisonWorkerContext'],
              message:
                'withPublicAuthRlsContext is restricted to src/modules/auth and withComparisonWorkerContext to src/modules/comparison/worker.',
            },
            {
              name: '../../db/prisma',
              importNames: ['withPublicAuthRlsContext', 'withComparisonWorkerContext'],
              message:
                'withPublicAuthRlsContext is restricted to src/modules/auth and withComparisonWorkerContext to src/modules/comparison/worker.',
            },
            {
              name: '../../../db/prisma',
              importNames: ['withPublicAuthRlsContext', 'withComparisonWorkerContext'],
              message:
                'withPublicAuthRlsContext is restricted to src/modules/auth and withComparisonWorkerContext to src/modules/comparison/worker.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'CallExpression[callee.property.name="$queryRawUnsafe"]',
          message: '$queryRawUnsafe is prohibited; use parameterized Prisma methods or tagged $queryRaw.',
        },
        {
          selector: 'CallExpression[callee.property.name="$executeRawUnsafe"]',
          message: '$executeRawUnsafe is prohibited; use parameterized Prisma methods.',
        },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/modules/auth/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'child_process',
              message: 'child_process is prohibited in backend runtime code.',
            },
            {
              name: 'node:child_process',
              message: 'node:child_process is prohibited in backend runtime code.',
            },
            {
              name: '../../db/prisma',
              importNames: ['withComparisonWorkerContext'],
              message: 'withComparisonWorkerContext is restricted to src/modules/comparison/worker.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/modules/comparison/worker/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'child_process',
              message: 'child_process is prohibited in backend runtime code.',
            },
            {
              name: 'node:child_process',
              message: 'node:child_process is prohibited in backend runtime code.',
            },
            {
              name: '../../../db/prisma',
              importNames: ['withPublicAuthRlsContext'],
              message: 'withPublicAuthRlsContext is restricted to src/modules/auth.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/modules/comparison/engine/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'fs', message: 'Engine must be pure: no fs imports.' },
            { name: 'node:fs', message: 'Engine must be pure: no node:fs imports.' },
            { name: 'fs/promises', message: 'Engine must be pure: no fs/promises imports.' },
            { name: 'node:fs/promises', message: 'Engine must be pure: no node:fs/promises imports.' },
            { name: 'http', message: 'Engine must be pure: no network imports.' },
            { name: 'node:http', message: 'Engine must be pure: no network imports.' },
            { name: 'https', message: 'Engine must be pure: no network imports.' },
            { name: 'node:https', message: 'Engine must be pure: no network imports.' },
            { name: 'net', message: 'Engine must be pure: no network imports.' },
            { name: 'node:net', message: 'Engine must be pure: no network imports.' },
            { name: 'pg', message: 'Engine must be pure: no db imports.' },
            { name: '@prisma/client', message: 'Engine must be pure: no db imports.' },
            { name: 'child_process', message: 'Engine must be pure: no child_process.' },
            { name: 'node:child_process', message: 'Engine must be pure: no child_process.' },
          ],
          patterns: [
            {
              group: ['**/db/*', '**/repositories/*'],
              message: 'Engine must be pure: no database or repository imports.',
            },
          ],
        },
      ],
    },
  },
);
