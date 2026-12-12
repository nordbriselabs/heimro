import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      // Every source file counts, also those no test imports yet. No `exclude` needed: Vitest
      // always leaves out test files, and files without runtime code (types only, re-exports)
      // have nothing to measure and do not show up.
      // The bundle generator in scripts/ counts too: its checks guard what reaches the devices.
      include: ['src/**/*.ts', 'scripts/**/*.mjs'],
      reporter: ['text', 'html'],
      // Quality bar from CLAUDE.md ("Ways of working") and docs/specs/heimro/spec.md ("Quality"),
      // checked for every file. Never lower it to get green – add tests.
      thresholds: {
        lines: 80,
        branches: 80,
        functions: 80,
        statements: 80,
        perFile: true,
      },
    },
  },
});
