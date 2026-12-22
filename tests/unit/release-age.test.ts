/**
 * No version is proposed by automation until it has been public for the
 * minimum release age: `scripts/lib/release-age.js` (the rule),
 * `scripts/check-lockfile-release-age.mjs` (over a lockfile change) and
 * `scripts/check-override-freshness.mjs` (over what it calls lagging).
 *
 * The two scripts are run as the workflow runs them, with `fetch` answered
 * from a fixture through `--import`, so nothing here reaches the registry.
 *
 * RUN: npx jest tests/unit/release-age.test.ts
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const {
    MIN_RELEASE_AGE_DAYS,
    releaseCutoff,
    parseCutoff,
    releasedBefore,
    newestReleasedBefore,
    introducedVersions,
    refusalOf,
} = require('../../scripts/lib/release-age.js');

const ROOT = path.resolve(__dirname, '../..');
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-22T00:00:00.000Z');
const CUTOFF: Date = releaseCutoff(NOW);
const daysAgo = (n: number, from: number = Date.now()) => new Date(from - n * DAY).toISOString();

describe('the cutoff', () => {
    it('is seven days before now', () => {
        expect(MIN_RELEASE_AGE_DAYS).toBe(7);
        expect(CUTOFF.toISOString()).toBe('2026-12-15T00:00:00.000Z');
    });

    it('can be handed on, and only made stricter', () => {
        expect(parseCutoff(undefined, NOW)).toEqual(CUTOFF);
        expect(parseCutoff('', NOW)).toEqual(CUTOFF);
        expect(parseCutoff('2026-12-15T00:00:00.000Z', NOW)).toEqual(CUTOFF);
        expect(parseCutoff('2026-12-01T00:00:00.000Z', NOW).toISOString()).toBe('2026-12-01T00:00:00.000Z');
        expect(() => parseCutoff('2026-12-15T00:00:01.000Z', NOW)).toThrow(/less than 7 days ago/);
        expect(() => parseCutoff('2027-01-01T00:00:00.000Z', NOW)).toThrow(/less than 7 days ago/);
        expect(() => parseCutoff('soon', NOW)).toThrow(/unreadable/);
    });
});

describe('the age of one version', () => {
    const time = {
        '1.0.0': '2026-12-15T00:00:00.000Z',
        '1.0.1': '2026-12-15T00:00:00.001Z',
        '1.0.2': 'not a time',
    };

    it('counts from its publish time, the cutoff itself included', () => {
        expect(releasedBefore(time, '1.0.0', CUTOFF)).toBe(true);
        expect(releasedBefore(time, '1.0.1', CUTOFF)).toBe(false);
    });

    it('is unknown, never old, when the registry gives no readable time', () => {
        expect(releasedBefore(time, '1.0.2', CUTOFF)).toBeNull();
        expect(releasedBefore(time, '9.9.9', CUTOFF)).toBeNull();
        expect(releasedBefore(undefined, '1.0.0', CUTOFF)).toBeNull();
    });

    it('decides which newer version is proposed', () => {
        expect(newestReleasedBefore(['1.0.0', '1.0.1', '1.0.2'], time, CUTOFF)).toBe('1.0.0');
        expect(newestReleasedBefore(['1.0.1', '1.0.2'], time, CUTOFF)).toBeUndefined();
    });
});

const entry = (name: string, version: string, over: Record<string, unknown> = {}) => ({
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`,
    integrity: `sha512-${name}-${version}`,
    ...over,
});

describe('what a lockfile change brings in', () => {
    const lock = (packages: Record<string, unknown>) => ({ lockfileVersion: 3, packages: { '': {}, ...packages } });
    const names = (base: unknown, head: unknown) =>
        introducedVersions(base, head).map((e: { name: string; version: string }) => `${e.name}@${e.version}`);

    it('is every version main does not have, transitive ones included', () => {
        const base = lock({ 'node_modules/a': entry('a', '1.0.0'), 'node_modules/b': entry('b', '2.0.0') });
        const head = lock({
            'node_modules/a': entry('a', '1.0.1'),
            'node_modules/a/node_modules/@s/c': entry('@s/c', '3.0.0'),
            'node_modules/b': entry('b', '2.0.0'),
        });
        expect(names(base, head)).toEqual(['a@1.0.1', '@s/c@3.0.0']);
        expect(names(base, base)).toEqual([]);
    });

    it('does not count a version that only moved to another folder', () => {
        const base = lock({ 'node_modules/a': entry('a', '1.0.0') });
        const head = lock({ 'node_modules/b/node_modules/a': entry('a', '1.0.0') });
        expect(names(base, head)).toEqual([]);
    });

    it('counts a version whose address or hash is no longer the recorded one', () => {
        const base = lock({ 'node_modules/a': entry('a', '1.0.0') });
        const at = (over: Record<string, unknown>) => names(base, lock({ 'node_modules/a': entry('a', '1.0.0', over) }));
        expect(at({ integrity: 'sha512-other' })).toEqual(['a@1.0.0']);
        expect(at({ resolved: 'https://elsewhere.example/a.tgz' })).toEqual(['a@1.0.0']);
        expect(at({ integrity: undefined })).toEqual(['a@1.0.0']);
    });

    it('does not count an address and hash npm fills in for a version already locked', () => {
        const base = lock({ 'node_modules/a': { version: '1.0.0' } });
        expect(names(base, lock({ 'node_modules/a': entry('a', '1.0.0') }))).toEqual([]);
    });

    it('skips workspaces, links and copies bundled in their parent, and reads an alias', () => {
        const head = lock({
            'packages/ui': { version: '9.0.0' },
            'node_modules/@inflect/ui': { resolved: 'packages/ui', link: true },
            'node_modules/npm/node_modules/tar': { version: '7.0.0', inBundle: true },
            'node_modules/renamed': entry('real', '4.0.0', { name: 'real' }),
        });
        expect(names(lock({}), head)).toEqual(['real@4.0.0']);
    });
});

describe('why an introduced version may not be proposed', () => {
    const time = { '1.0.0': '2026-12-01T00:00:00.000Z', '1.0.1': '2026-12-21T00:00:00.000Z' };
    const refusal = (over: Record<string, unknown>, version = '1.0.0') =>
        refusalOf({ name: 'a', ...entry('a', version, over) }, time, CUTOFF);

    it('is nothing for an old enough version from the registry', () => {
        expect(refusal({})).toBeNull();
    });

    it.each([
        ['too young', {}, '1.0.1', 'less than 7 days'],
        ['of unknown age', {}, '1.0.2', 'no readable publish time'],
        ['from another host', { resolved: 'https://registry.npmjs.org.example/a.tgz' }, '1.0.0', 'not resolved from'],
        ['without an address', { resolved: undefined }, '1.0.0', 'not resolved from'],
        ['without a hash', { integrity: undefined }, '1.0.0', 'no integrity hash'],
    ])('is stated for one %s', (_label, over, version, reason) => {
        expect(refusal(over, version)).toContain(reason);
    });
});

/** Run a script with `fetch` answered from `documents`, a registry document by its URL; anything else is a 404. */
function runWithRegistry(script: string, args: string[], documents: Record<string, unknown>, env: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-age-'));
    try {
        const preload = path.join(dir, 'registry.mjs');
        fs.writeFileSync(path.join(dir, 'documents.json'), JSON.stringify(documents));
        fs.writeFileSync(
            preload,
            `import { readFileSync } from 'node:fs';
             const documents = JSON.parse(readFileSync(new URL('./documents.json', import.meta.url), 'utf8'));
             globalThis.fetch = async (url) => {
                 const body = documents[decodeURIComponent(String(url))];
                 return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body };
             };`,
        );
        const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script, ...args], {
            cwd: ROOT,
            encoding: 'utf8',
            env: { ...process.env, PUBLISHED_BEFORE: '', GITHUB_STEP_SUMMARY: '', ...env },
        });
        return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('check-lockfile-release-age', () => {
    const script = 'scripts/check-lockfile-release-age.mjs';

    function check(moved: string, time: Record<string, string> | undefined) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-age-locks-'));
        try {
            const write = (name: string, version: string) => {
                const p = path.join(dir, name);
                fs.writeFileSync(p, JSON.stringify({ packages: { 'node_modules/a': entry('a', version) } }));
                return p;
            };
            const args = [write('before.json', '1.0.0'), write('after.json', moved)];
            return runWithRegistry(script, args, { 'https://registry.npmjs.org/a': { time } });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }

    it('passes a version past the minimum age', () => {
        const r = check('1.0.1', { '1.0.1': daysAgo(8) });
        expect(r.out).toContain('1 version(s) introduced, 0 refused');
        expect(r.status).toBe(0);
    });

    it('refuses a younger one, and names it', () => {
        const r = check('1.0.1', { '1.0.1': daysAgo(6) });
        expect(r.out).toContain('::error title=Release too new to propose::a@1.0.1');
        expect(r.status).toBe(1);
    });

    it('refuses when the registry cannot say how old it is', () => {
        expect(check('1.0.1', undefined).status).toBe(1);
        expect(check('1.0.1', {}).status).toBe(1);
    });

    it('prints a cutoff npm can take, and refuses one that shortens the wait', () => {
        const printed = runWithRegistry(script, ['--print-cutoff'], {});
        expect(printed.status).toBe(0);
        expect(Date.now() - Date.parse(printed.stdout.trim())).toBeGreaterThanOrEqual(7 * DAY);
        const later = runWithRegistry(script, ['--print-cutoff'], {}, { PUBLISHED_BEFORE: daysAgo(1) });
        expect(later.status).not.toBe(0);
    });
});

describe('check-override-freshness', () => {
    type Finding = { level: string; name: string; locked?: string; newestInRange?: string; note?: string };
    const script = 'scripts/check-override-freshness.mjs';
    const overrides = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).overrides as Record<string, unknown>;
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as {
        packages: Record<string, { version: string }>;
    };
    // Any caret override with one hoisted copy will do; the versions above it are made up.
    const target = Object.keys(overrides).find(
        (k) =>
            /^[a-z-]+$/.test(k)
            && /^\^[1-9]/.test(String(overrides[k]))
            && `node_modules/${k}` in lock.packages
            && Object.keys(lock.packages).filter((p) => p.endsWith(`node_modules/${k}`)).length === 1,
    ) as string;
    const locked = lock.packages[`node_modules/${target}`].version;
    const [major, minor, patch] = locked.split('.').map(Number);
    const next = `${major}.${minor}.${patch + 1}`;
    const later = `${major}.${minor}.${patch + 2}`;

    /** What the report says about the target when the registry holds two newer versions in range. */
    function levelsFor(time: Record<string, string>): Finding[] {
        const doc = { versions: { [locked]: {}, [next]: {}, [later]: {} }, time };
        const r = runWithRegistry(
            script,
            ['--json'],
            { [`https://registry.npmjs.org/${target}`]: doc },
        );
        return (JSON.parse(r.stdout) as Finding[]).filter((f) => f.name === target && !/advisory lookup|advisory id/.test(f.note ?? ''));
    }

    it('calls a package lagging only towards a version past the minimum age', () => {
        const found = levelsFor({ [locked]: daysAgo(90), [next]: daysAgo(20), [later]: daysAgo(2) });
        expect(found).toEqual([expect.objectContaining({ level: 'lagging', locked, newestInRange: next })]);
    });

    it('waits while every newer version is younger than that', () => {
        const found = levelsFor({ [locked]: daysAgo(90), [next]: daysAgo(3), [later]: daysAgo(2) });
        expect(found).toEqual([expect.objectContaining({ level: 'settling', locked, newestInRange: later })]);
    });

    it('waits for a version whose publish time is missing', () => {
        const found = levelsFor({ [locked]: daysAgo(90) });
        expect(found).toEqual([expect.objectContaining({ level: 'settling', locked })]);
    });
});
