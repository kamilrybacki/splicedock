import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    setupFiles: ['tests/setup/log-sink.ts'],
    testTimeout: 15000,
    exclude: ['tests/e2e/**', 'node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      // A browser IIFE bundle served to the admin UI, not Node code: v8
      // coverage of the gateway process can never reach it.
      exclude: ['src/services/admin/adapters/fastify/web/profiles/editor/main.ts'],
      thresholds: { lines: 80, functions: 80, branches: 80 },
    },
  },
});
