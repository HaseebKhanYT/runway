import {readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import integrationConfig from '../../vitest.integration.config';
import unitConfig from '../../vitest.unit.config';

// A test file that neither vitest config claims is skipped without a word:
// both commands exit 0 and CI goes green (#110). This walks test/ and fails
// unless every *.test.ts is run by exactly one of the two configs.

const API_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const configs = {unit: unitConfig, integration: integrationConfig};

// node:path's matchesGlob would do, but it only exists from Node 22.5 and the
// engines field allows 20.9. This covers the syntax the two configs and
// vitest's configDefaults.exclude actually use: `**` as a whole segment (zero
// or more directories), `*` and `?` within a segment, and `{a,b}` alternation.
function globToRegExp(glob: string): RegExp {
  const segments = glob.split('/');
  const body = segments
    .map((segment, i) => {
      const last = i === segments.length - 1;
      if (segment === '**') return last ? '.*' : '(?:[^/]+/)*';
      let braces = 0;
      const pattern = segment.replace(/[.+^$()|[\]\\*?{},]/g, (c) => {
        if (c === '*') return '[^/]*';
        if (c === '?') return '[^/]';
        if (c === '{') return (braces++, '(?:');
        if (c === '}' && braces > 0) return (braces--, ')');
        if (c === ',' && braces > 0) return '|';
        return `\\${c}`;
      });
      return last ? pattern : `${pattern}/`;
    })
    .join('');
  return new RegExp(`^${body}$`);
}

function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(path);
}

function claimedBy(path: string): string[] {
  return Object.entries(configs)
    .filter(([, config]) => {
      const include = config.test?.include ?? [];
      const exclude = config.test?.exclude ?? [];
      return (
        include.some((glob) => matchesGlob(path, glob)) &&
        !exclude.some((glob) => matchesGlob(path, glob))
      );
    })
    .map(([name]) => name);
}

function testFilesUnder(dir: string): string[] {
  return readdirSync(join(API_ROOT, dir), {recursive: true, encoding: 'utf8'})
    .filter((entry) => entry.endsWith('.test.ts'))
    .map((entry) =>
      relative(API_ROOT, join(API_ROOT, dir, entry))
        .split('\\')
        .join('/'),
    );
}

describe('vitest config coverage', () => {
  it('runs every test file under test/ under exactly one config', () => {
    const files = testFilesUnder('test');
    expect(files).toContain('test/unit/config-coverage.test.ts');
    expect(files).toContain('test/api.test.ts');

    const unclaimedOrDoubled = files
      .map((file) => ({file, configs: claimedBy(file)}))
      .filter(({configs}) => configs.length !== 1);
    expect(unclaimedOrDoubled).toEqual([]);
  });

  it.each([
    ['test/api.test.ts', 'integration'],
    ['test/services/pay-bill.test.ts', 'integration'],
    ['test/routes/deep/cards.test.ts', 'integration'],
    ['test/unit/dates.test.ts', 'unit'],
    ['test/unit/lib/nested.test.ts', 'unit'],
  ])('assigns %s to the %s config', (path, expected) => {
    expect(claimedBy(path)).toEqual([expected]);
  });

  it.each([
    ['test/api.test.ts', 'test/*.test.ts', true],
    ['test/routes/api.test.ts', 'test/*.test.ts', false],
    ['test/api.test.ts', 'test/**/*.test.ts', true],
    ['test/a/b/api.test.ts', 'test/**/*.test.ts', true],
    ['test/unit/x.test.ts', 'test/unit/**', true],
    ['test/units/x.test.ts', 'test/unit/**', false],
    ['test/node_modules/x.test.ts', '**/node_modules/**', true],
    ['test/.cache/x.test.ts', '**/.{idea,git,cache,output,temp}/**', true],
    ['test/xcache/x.test.ts', '**/.{idea,git,cache,output,temp}/**', false],
    ['vite.config.ts', '**/{vite,vitest}.config.*', true],
  ])('matches %s against %s: %s', (path, glob, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
});
