module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  globalSetup: '<rootDir>/tests/globalSetup.ts',
  setupFiles: ['<rootDir>/tests/setupEnv.ts'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  testTimeout: 30000,
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: { strict: true, esModuleInterop: true } }],
  },
  collectCoverageFrom: ['src/**/*.ts', '!src/server.ts'],
  // Node's global fetch (undici) keeps keep-alive sockets open after SSE tests;
  // tests themselves complete and all teardown hooks run before forced exit.
  forceExit: true,
};