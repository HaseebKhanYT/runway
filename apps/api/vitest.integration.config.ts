import {configDefaults, defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    // Recursive, minus test/unit/. Together with vitest.unit.config.ts this
    // claims every test file under test/ exactly once, so a test placed in a
    // new subdirectory runs against Postgres instead of silently not running
    // (#110). test/unit/config-coverage.test.ts enforces the partition.
    include: ['test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'test/unit/**'],
    // One shared Postgres schema, and wipeUser() does a blanket deleteMany —
    // concurrent files would delete each other's rows.
    fileParallelism: false,
    testTimeout: 20_000,
    // Pinned here rather than inherited from the shell. turbo runs tasks in
    // strict env mode, so a TZ exported by CI or a developer never reaches
    // vitest; the flake in #41 only reproduced west of UTC.
    env: {TZ: 'UTC'},
  },
});
