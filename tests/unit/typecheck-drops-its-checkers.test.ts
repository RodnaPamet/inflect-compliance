/**
 * `npm run typecheck` is `scripts/typecheck.mjs`, which drops its checker, with
 * all its types, whenever it holds too many of them. What could go wrong with
 * that is silent: a file that no checker is handed reads as a clean file. So the
 * script is run here on a small project beside `tsc` itself, once as it is and
 * once with a limit so low that every file gets a checker of its own.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const SCRIPT = path.join(ROOT, 'scripts', 'typecheck.mjs');
const TSC = require.resolve('typescript/bin/tsc');

const CLEAN: Record<string, string> = {
    'tsconfig.json': JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, incremental: true, lib: ['es5'], types: [], module: 'esnext', moduleResolution: 'bundler' },
        include: ['**/*.ts'],
    }),
    'src/lib/a.ts': 'export const a: number = 1;\n',
    'src/app-layer/b.ts': "import { a } from '../lib/a';\nexport const b: number = a;\n",
    'src/app/c.ts': "import { b } from '../app-layer/b';\nexport const c: number = b;\n",
    'packages/d.ts': 'export const d: number = 1;\n',
    'tests/e.ts': "import { c } from '../src/app/c';\nexport const e: number = c;\n",
    'root.config.ts': 'export const f: number = 1;\n',
};

const NAMES = Object.keys(CLEAN).filter((name) => name.endsWith('.ts'));

let dir: string;

function project(files: Record<string, string>): void {
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
}

function run(program: string, args: string[] = [], env: Record<string, string> = {}) {
    const result = spawnSync(process.execPath, [program, ...args], {
        cwd: dir,
        env: { ...process.env, ...env },
        encoding: 'utf8',
        timeout: 60_000,
    });
    const out = `${result.stdout}${result.stderr}`;
    return { status: result.status, out, errors: out.split('\n').filter((line) => /error TS\d+/.test(line)).sort() };
}

const whole = () => run(TSC, ['--noEmit', '--pretty', 'false']);
/** Any checker holds more than one type, so each file is given a new one. */
const apart = () => run(SCRIPT, [], { TYPES_PER_CHECKER: '1' });

beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'typecheck-in-parts-')));
    project(CLEAN);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the type check that drops its checkers', () => {
    it('is what `npm run typecheck` and `typecheck:rendered` run, which CI calls', () => {
        const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
        expect(scripts.typecheck).toMatch(/node scripts\/typecheck\.mjs$/);
        expect(scripts['typecheck:rendered']).toMatch(/node scripts\/typecheck\.mjs tests\/rendered\/tsconfig\.typecheck\.json$/);
    });

    it('passes a clean project, with one checker and with one for each file', () => {
        const one = run(SCRIPT);
        expect(one.out).toMatch(/files checked by 1 checker,/);
        // What loading left of the ceiling: the first thing to read when a check runs out of memory.
        expect(one.out).toMatch(/files loaded: \d+ of \d+ MB; a checker may hold \d+ types/);
        expect(one.status).toBe(0);
        const many = apart();
        // The project's own files and the library's.
        const [, files, checkers] = /(\d+) files checked by (\d+) checkers/.exec(many.out) ?? [];
        expect(Number(files)).toBeGreaterThanOrEqual(NAMES.length);
        expect(Number(checkers)).toBe(Number(files));
        expect(many.status).toBe(0);
        expect(fs.existsSync(path.join(dir, 'tsconfig.tsbuildinfo'))).toBe(false);
    });

    it('finds an error in every file, whichever checker the file gets', () => {
        project(Object.fromEntries(NAMES.map((name) => [name, "export const x: number = 'a word';\n"])));
        const expected = NAMES.map((name) => `${name}(1,14): error TS2322`).sort();
        for (const result of [run(SCRIPT), apart()]) {
            expect(result.errors.filter((line) => line.includes('TS2322')).map((line) => line.replace(/:[^:]*$/, ''))).toEqual(expected);
            expect(result.status).toBe(1);
        }
    });

    it.each([
        [
            'errors of several kinds, through imports',
            {
                'src/lib/a.ts': "export const a: number = 'a word';\n",
                'src/app/c.ts': "import { missing } from '../app-layer/b';\nexport const c = missing;\n",
                'tests/e.ts': "import { nothing } from './nowhere';\nexport const e: string = nothing + 1;\nexport function f(x) { return x; }\n",
            },
        ],
        ['two files that declare one global name', { 'src/one.d.ts': 'declare const same: string;\n', 'src/two.d.ts': 'declare const same: number;\n' }],
        ['a file that does not parse', { 'tests/e.ts': 'export const = ;\n' }],
        ['an option that does not exist', { 'tsconfig.json': '{ "compilerOptions": { "strickt": true, "types": [] } }' }],
        ['a type package that is not installed', { 'tsconfig.json': '{ "compilerOptions": { "types": ["no-such-package"] } }' }],
        ['a config that names no file', { 'tsconfig.json': '{ "compilerOptions": { "types": [] }, "include": ["nowhere/*.ts"] }' }],
    ])('reports what `tsc` reports: %s', (_what, files) => {
        project(files as unknown as Record<string, string>);
        const { errors } = whole();
        expect(errors.length).toBeGreaterThan(0);
        for (const result of [run(SCRIPT), apart()]) {
            expect(result.errors).toEqual(errors);
            expect(result.status).toBe(1);
        }
    });

    it('checks the program of another config', () => {
        project({ 'other/tsconfig.json': '{ "extends": "../tsconfig.json", "include": ["./*.ts"] }', 'other/g.ts': "export const g: number = 'a word';\n" });
        const { status, errors } = run(SCRIPT, ['other/tsconfig.json']);
        expect(errors).toEqual(["other/g.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'."]);
        expect(status).toBe(1);
    });

    it('does not pass a project without its config', () => {
        fs.rmSync(path.join(dir, 'tsconfig.json'));
        expect(run(SCRIPT).status).toBe(1);
    });
});
