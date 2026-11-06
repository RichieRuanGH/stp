/**
 * Two projects, because the two kinds of test have different costs and different
 * prerequisites. `pnpm test` runs only the unit project and needs nothing; `pnpm test:int`
 * needs the PostgreSQL container and `stp_db_test`, and runs serially because its tests share
 * one database.
 *
 * A file is an integration test when it is named `*.int-spec.ts`, never by its directory, so
 * a rule's test sits beside the code it covers.
 */
const ts = ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }];

/**
 * `@stp/shared` ships TypeScript source rather than a build, so Jest is pointed at it
 * directly and ts-jest compiles it with this project's CommonJS settings. The alternative
 * would be a build step in the shared package that only the API needs.
 */
const moduleNameMapper = {
  '^@stp/shared$': '<rootDir>/../../packages/shared/src/index.ts',
  '^@stp/rooroo-ex-client$': '<rootDir>/../../packages/rooroo-ex-client/src/index.ts',
  '^@stp/zai-client$': '<rootDir>/../../packages/zai-client/src/index.ts',
};

/** @type {import('jest').Config} */
module.exports = {
  // One database, shared state: parallel workers would truncate each other's rows. Jest only
  // accepts this at the root, so it applies to the unit project too, which does not care.
  maxWorkers: 1,
  projects: [
    {
      displayName: 'unit',
      rootDir: __dirname,
      testEnvironment: 'node',
      testMatch: ['<rootDir>/src/**/*.spec.ts'],
      transform: { '^.+\\.ts$': ts },
      moduleNameMapper,
    },
    {
      displayName: 'integration',
      rootDir: __dirname,
      testEnvironment: 'node',
      testMatch: ['<rootDir>/src/**/*.int-spec.ts', '<rootDir>/test/**/*.int-spec.ts'],
      transform: { '^.+\\.ts$': ts },
      moduleNameMapper,
      setupFilesAfterEnv: ['<rootDir>/test/setup-int.ts'],
    },
  ],
};
