// ESLint for the Worker: the recommended TypeScript rules.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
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
    rules: {
      // `any` is debt, not a bug: reported, but it does not fail the run
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    // the demo scripts are plain JavaScript run with Node
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
]);
