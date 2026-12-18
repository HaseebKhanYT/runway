import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    // Recursive, and scoped to test/unit — everything else under test/ is the
    // integration suite and must not be picked up here.
    include: ['test/unit/**/*.test.ts'],
    env: {TZ: 'UTC'},
  },
});
