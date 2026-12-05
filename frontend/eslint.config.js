// ESLint for the frontend: the recommended TypeScript rules plus the two
// classic React hooks rules. (The plugin's newer compiler rules are not
// switched on — this code was not written against them.)
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['dist', 'node_modules']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      // a `_` prefix marks a deliberately unused name — the compiler's own
      // noUnusedLocals / noUnusedParameters read it the same way
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    // the service worker is plain JavaScript in a worker's global scope
    files: ['public/**/*.js'],
    languageOptions: { globals: { ...globals.serviceworker, ...globals.worker, console: 'readonly' } },
  },
]);
