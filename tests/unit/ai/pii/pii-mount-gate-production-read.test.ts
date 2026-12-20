/**
 * The mount gate as production calls it: no options, so the base URL and the
 * configuration hash come from the environment and the records and corpus from
 * the process's working directory. `pii-mount-gate.test.ts` drives the gate
 * through its test seams; this file holds the path the app actually takes, plus
 * the shapes of record that only a hand-edited or damaged file produces:
 *
 *   - no records directory at all is "no record", not a crash;
 *   - a record file holding `null`, or a `detector` of `null`, cannot be placed
 *     in time, so it refuses the mount rather than being skipped;
 *   - two records stamped at the same instant are ordered by file name, so
 *     which one decides never depends on the directory listing;
 *   - a read that fails with something other than an Error still refuses, and
 *     says what was thrown;
 *   - the process resolves once: a later change of environment does not move
 *     a detector already decided.
 */
const mockFetch = jest.fn<Promise<Response>, [string, RequestInit]>();
jest.mock('undici', () => ({
    Agent: class {},
    fetch: (url: string, init: RequestInit) => mockFetch(url, init),
}));

/** When set, the named read throws `value` for a path containing `match`. */
let mockFsThrow: { fn: 'readdirSync' | 'readFileSync'; match: string; value: unknown } | null = null;
jest.mock('node:fs', () => {
    const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
    const failing =
        <A extends unknown[], R>(fn: 'readdirSync' | 'readFileSync', real: (...a: A) => R) =>
        (...args: A): R => {
            if (mockFsThrow && mockFsThrow.fn === fn && String(args[0]).includes(mockFsThrow.match)) {
                throw mockFsThrow.value;
            }
            return real(...args);
        };
    return {
        ...actual,
        readdirSync: failing('readdirSync', actual.readdirSync as (...a: unknown[]) => unknown),
        readFileSync: failing('readFileSync', actual.readFileSync as (...a: unknown[]) => unknown),
    };
});

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { PII_CORPUS_FILE, PII_RECORDS_DIR, resolvePiiDetector } from '@/lib/ai/pii/mount';

import { CONFIG_HASH, corpusText, passingRecord } from './pii-record-helpers';

const BASE = 'http://presidio:3000';

const made: string[] = [];
afterAll(() => {
    for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function emptyRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pii-prod-'));
    made.push(root);
    return root;
}

/** A working directory holding `records` and, unless null, the corpus. */
function rootWith(records: Record<string, unknown>, text: string | null = corpusText()): string {
    const root = emptyRoot();
    const dir = path.join(root, PII_RECORDS_DIR);
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, value] of Object.entries(records)) {
        fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
    }
    if (text !== null) {
        fs.mkdirSync(path.dirname(path.join(root, PII_CORPUS_FILE)), { recursive: true });
        fs.writeFileSync(path.join(root, PII_CORPUS_FILE), text);
    }
    return root;
}

const savedEnv = { base: process.env.AI_PII_BASE_URL, hash: process.env.AI_PII_CONFIG_HASH };
let cwd: jest.SpyInstance<string, []>;

function deployedIn(root: string, env: { base?: string; hash?: string } = { base: BASE, hash: CONFIG_HASH }) {
    cwd.mockReturnValue(root);
    if (env.base === undefined) delete process.env.AI_PII_BASE_URL;
    else process.env.AI_PII_BASE_URL = env.base;
    if (env.hash === undefined) delete process.env.AI_PII_CONFIG_HASH;
    else process.env.AI_PII_CONFIG_HASH = env.hash;
}

beforeEach(() => {
    mockFsThrow = null;
    mockFetch.mockReset();
    cwd = jest.spyOn(process, 'cwd');
});

afterEach(() => {
    cwd.mockRestore();
    if (savedEnv.base === undefined) delete process.env.AI_PII_BASE_URL;
    else process.env.AI_PII_BASE_URL = savedEnv.base;
    if (savedEnv.hash === undefined) delete process.env.AI_PII_CONFIG_HASH;
    else process.env.AI_PII_CONFIG_HASH = savedEnv.hash;
});

describe('resolvePiiDetector with no options reads the environment and the working directory', () => {
    it('constructs nothing when the environment names no detector', () => {
        deployedIn(rootWith({ 'r.json': passingRecord() }), {});
        expect(resolvePiiDetector()).toEqual({ state: 'ABSENT' });
    });

    it('refuses a detector the environment names without its configuration', () => {
        deployedIn(rootWith({ 'r.json': passingRecord() }), { base: BASE });
        expect(resolvePiiDetector()).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_CONFIG_HASH' });
    });

    it('mounts from the records and corpus under the working directory', () => {
        deployedIn(rootWith({ 'r.json': passingRecord() }));
        const res = resolvePiiDetector();
        expect(res).toMatchObject({
            state: 'MOUNTED',
            record: { configHash: CONFIG_HASH, ranAt: '2026-11-11T00:00:00.000Z' },
        });
        // It read the directory it was deployed in, not the repository's.
        expect(cwd).toHaveBeenCalled();
    });

    it('reads the corpus from the working directory too: none there is NO_CORPUS', () => {
        deployedIn(rootWith({ 'r.json': passingRecord() }, null));
        expect(resolvePiiDetector()).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_CORPUS' });
    });
});

describe('records the gate cannot place in time', () => {
    const resolveIn = (root: string) => resolvePiiDetector({ baseUrl: BASE, configHash: CONFIG_HASH, root });

    it('a working directory with no records directory at all has no record', () => {
        expect(resolveIn(emptyRoot())).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_RECORD' });
    });

    it('a record file holding null refuses the mount', () => {
        expect(resolveIn(rootWith({ 'a.json': passingRecord(), 'b.json': 'null' }))).toMatchObject({
            state: 'UNMOUNTED',
            reason: 'MALFORMED_RECORD',
            detail: expect.stringContaining('b.json'),
        });
    });

    it('a record whose detector is null refuses the mount', () => {
        const blank = { ...passingRecord(), detector: null };
        expect(resolveIn(rootWith({ 'a.json': passingRecord(), 'b.json': blank }))).toMatchObject({
            state: 'UNMOUNTED',
            reason: 'MALFORMED_RECORD',
            detail: expect.stringContaining('b.json'),
        });
    });

    it('two records stamped at the same instant are ordered by file name: the later name decides', () => {
        const at = '2026-11-12T00:00:00.000Z';
        const pass = passingRecord(corpusText(), { ranAt: at });
        // Broken in a way only the check finds: it answers no case at all.
        const fail = passingRecord(corpusText(), { ranAt: at, answers: [] });
        expect(resolveIn(rootWith({ 'a.json': pass, 'b.json': fail }))).toMatchObject({
            state: 'UNMOUNTED',
            detail: expect.stringContaining('b.json'),
        });
        expect(resolveIn(rootWith({ 'a.json': fail, 'b.json': pass }))).toMatchObject({ state: 'MOUNTED' });
    });
});

describe('a read that fails with something other than an Error', () => {
    const resolveIn = (root: string) => resolvePiiDetector({ baseUrl: BASE, configHash: CONFIG_HASH, root });

    it('a records listing that throws a bare value is RECORDS_UNREADABLE, naming the value', () => {
        const root = rootWith({ 'r.json': passingRecord() });
        mockFsThrow = { fn: 'readdirSync', match: root, value: 'disk gone' };
        expect(resolveIn(root)).toEqual({ state: 'UNMOUNTED', reason: 'RECORDS_UNREADABLE', detail: 'disk gone' });
    });

    it('a corpus read that throws a bare value is NO_CORPUS, naming the value', () => {
        const root = rootWith({ 'r.json': passingRecord() });
        mockFsThrow = { fn: 'readFileSync', match: 'corpus.json', value: 'busy' };
        expect(resolveIn(root)).toEqual({
            state: 'UNMOUNTED',
            reason: 'NO_CORPUS',
            detail: `${PII_CORPUS_FILE}: busy`,
        });
    });
});

describe('getPiiDetectorResolution', () => {
    it('resolves once for the process: a later environment change moves nothing', () => {
        deployedIn(rootWith({ 'r.json': passingRecord() }), {});
        jest.isolateModules(() => {
            const mount = require('@/lib/ai/pii/mount') as typeof import('@/lib/ai/pii/mount');
            const first = mount.getPiiDetectorResolution();
            expect(first).toEqual({ state: 'ABSENT' });

            deployedIn(rootWith({ 'r.json': passingRecord() }));
            expect(mount.getPiiDetectorResolution()).toBe(first);
            // A fresh resolution would now mount; the process keeps its answer.
            expect(mount.resolvePiiDetector()).toMatchObject({ state: 'MOUNTED' });
        });
    });
});
