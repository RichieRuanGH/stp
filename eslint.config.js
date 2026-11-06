import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// The amount-safety rule is added in plan Task 13, once apps/console/src/api/ exists to
// point it at. See the plan's Global Constraints: amounts are strings and must never pass
// through Number(), parseFloat, parseInt or unary +.
export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      // A leading underscore marks a binding that is deliberately unused. The api/ layer
      // needs it: every function there already has the signature it will keep when
      // apps/api exists, so its parameters are declared and ignored on purpose.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    // Global Constraints: amounts are strings. A float conversion anywhere in the data
    // boundary or a page silently violates a rule both CLAUDE.md and decisions.md state
    // explicitly, and no visual check catches it.
    //
    // packages/shared/src/account-formats.ts is deliberately OUTSIDE this glob — its
    // Number() operates on one ASCII digit of an IBAN during the mod-97 check, never on an
    // amount.
    //
    // apps/console/src/api/amount-safety.test.ts scans the same files and fails if this rule
    // is ever suppressed inline, which is how this class of bug actually ships.
    files: ['apps/console/src/api/**/*.{ts,tsx}', 'apps/console/src/pages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'parseFloat', message: 'Amounts are strings. Never convert one to a number.' },
        { name: 'parseInt', message: 'Amounts are strings. Never convert one to a number.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='Number']",
          message: 'Amounts are strings. Never convert one to a number.',
        },
        {
          selector: "UnaryExpression[operator='+'][argument.type!='Literal']",
          message: 'Unary + coerces to a number. Amounts are strings.',
        },
      ],
    },
  },
  {
    // The amount-safety scan test reads source files and must be able to use node:fs.
    files: ['apps/console/src/api/*.test.ts'],
    rules: { 'no-restricted-syntax': 'off', 'no-restricted-globals': 'off' },
  },
  {
    // Build scripts and CommonJS config files run under Node, not in a browser: `console`,
    // `process`, `module` and `__dirname` are globals there. Declared for these paths only, so
    // a stray `console.log` in console or API source is still an error.
    files: [
      'scripts/**/*.{js,mjs}',
      'docs/project_description/**/*.mjs',
      '**/*.config.js',
      '**/*.config.cjs',
    ],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        module: 'writable',
        require: 'readonly',
        __dirname: 'readonly',
      },
    },
  },
  {
    /**
     * A NestJS module is a class with no members: the `@Module` decorator carries everything,
     * and the class is only there to be a token. `no-extraneous-class` is right in general and
     * wrong for exactly this file pattern, so it is switched off here rather than silenced
     * with a comment in each module.
     */
    files: ['apps/api/src/**/*.module.ts'],
    rules: { '@typescript-eslint/no-extraneous-class': 'off' },
  },
);
