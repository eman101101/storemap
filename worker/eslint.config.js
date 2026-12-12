// ESLint for the Worker: the recommended TypeScript rules.
//
// It lints the code the Worker shares with the page too (shared/, at the
// repo's root): `npm run lint` runs this config a second time from up there,
// because ESLint only reaches files inside the folder it is run from.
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
    // the scripts are plain JavaScript run with Node
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
]);
