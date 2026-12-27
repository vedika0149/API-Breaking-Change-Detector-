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
              importNames: ['withPublicAuthRlsContext'],
              message: 'withPublicAuthRlsContext is restricted to src/modules/auth only.',
            },
            {
              name: '../../db/prisma',
              importNames: ['withPublicAuthRlsContext'],
              message: 'withPublicAuthRlsContext is restricted to src/modules/auth only.',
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
          ],
        },
      ],
    },
  },
);
