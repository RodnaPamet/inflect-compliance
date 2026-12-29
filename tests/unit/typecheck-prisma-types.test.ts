/**
 * The type check reads the generated Prisma client with each copied type said as what it
 * copies (`scripts/prisma-types.mjs`, #6936). What could go wrong is silent: a type said
 * too widely lets a wrong write pass. So the rewriting is held to be exact, and the check
 * is run beside `tsc` itself on a small client in Prisma's own form, with writes that are
 * right and writes that are wrong.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const TSC = require.resolve('typescript/bin/tsc');

const body = (...fields: string[]) => fields.map((f) => `    ${f}\n`).join('');
const type = (name: string, ...fields: string[]) => `  export type ${name} = {\n${body(...fields)}  }\n`;
const RISK = ['id?: string', 'title: string', "note?: string | null", 'tenant: TenantCreateNestedOneWithoutRisksInput', 'tasks?: TaskCreateNestedManyWithoutRiskInput'];
const without = (fields: string[], ...gone: string[]) => fields.filter((f) => !gone.includes(f.replace(/\??:.*$/, '')));
const CLIENT = [
    'export namespace Prisma {\n',
    type('RiskCreateInput', ...RISK),
    type('RiskCreateWithoutTenantInput', ...without(RISK, 'tenant')),
    type('RiskUncheckedCreateInput', 'id?: string', 'tenantId: string', 'firmId: string', 'title: string'),
    type('RiskUncheckedCreateWithoutTenantInput', 'id?: string', 'title: string'),
    type('TenantCreateInput', 'name: string', 'risks?: RiskCreateNestedManyWithoutTenantInput'),
    type('TenantCreateWithoutRisksInput', 'name: string'),
    type('TenantCreateNestedOneWithoutRisksInput', 'create?: TenantCreateWithoutRisksInput'),
    type('RiskCreateNestedManyWithoutTenantInput', 'create?: RiskCreateWithoutTenantInput[]'),
    type('TaskCreateNestedManyWithoutRiskInput', 'create?: { title: string }[]'),
    '}\n',
].join('');

/** `sayOnce` of a text, asked in a process of its own: the script is an ES module, which these suites do not load. */
function sayOnce(text: string): { text: string; copies: number } {
    const ask = "import('./scripts/prisma-types.mjs').then(async ({ sayOnce }) => { let text = ''; for await (const part of process.stdin) text += part; process.stdout.write(JSON.stringify(sayOnce(text))); })";
    const { stdout, stderr, status } = spawnSync(process.execPath, ['-e', ask], { cwd: ROOT, input: text, encoding: 'utf8', timeout: 60_000 });
    if (status !== 0) throw new Error(stderr);
    return JSON.parse(stdout) as { text: string; copies: number };
}

describe('a copied type of the Prisma client', () => {
    it('is said as the type it was copied from, less the fields it lacks, and nothing else is touched', () => {
        const said = sayOnce(CLIENT);
        expect(said.copies).toBe(3);
        expect(said.text).toContain("  export type RiskCreateWithoutTenantInput = Omit<RiskCreateInput, 'tenant'>\n");
        expect(said.text).toContain("  export type RiskUncheckedCreateWithoutTenantInput = Omit<RiskUncheckedCreateInput, 'tenantId' | 'firmId'>\n");
        expect(said.text).toContain("  export type TenantCreateWithoutRisksInput = Omit<TenantCreateInput, 'risks'>\n");
        // The three are gone and nothing else is.
        const kept = CLIENT.split('\n').filter((line) => /Input = \{$/.test(line) && !/(Risk(Unchecked)?CreateWithoutTenant|TenantCreateWithoutRisks)Input/.test(line));
        expect(said.text.split('\n').filter((line) => /Input = \{$/.test(line))).toEqual(kept);
        expect(sayOnce(said.text)).toEqual({ text: said.text, copies: 0 });
    });

    it.each([
        ['has a field of its own', [...without(RISK, 'tenant'), 'more?: string']],
        ['says a field otherwise', ['id?: string', 'title?: string', 'note?: string | null', 'tasks?: TaskCreateNestedManyWithoutRiskInput']],
        ['has the fields in another order', ['title: string', 'id?: string', 'note?: string | null']],
        ['lacks nothing', RISK],
    ])('stays as it was written where it %s', (_what, fields) => {
        const text = type('RiskCreateInput', ...RISK) + type('RiskCreateWithoutTenantInput', ...fields);
        expect(sayOnce(text)).toEqual({ text, copies: 0 });
    });

    it('stays where what is missing is not a field, or the type it would copy is not there', () => {
        const odd = type('RiskCreateInput', '[key: string]: unknown', ...RISK) + type('RiskCreateWithoutTenantInput', ...RISK);
        const alone = type('RiskCreateWithoutTenantInput', ...without(RISK, 'tenant'));
        for (const text of [odd, alone]) expect(sayOnce(text)).toEqual({ text, copies: 0 });
    });
});

describe('the type check over such a client', () => {
    let dir: string;
    const put = (name: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    };
    const run = (program: string, ...args: string[]) => {
        const { stdout, stderr, status } = spawnSync(process.execPath, [program, ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
        // Where and which, not the words: they name the type as it is said.
        const errors = `${stdout}${stderr}`.split('\n').flatMap((line) => /^([^:]*): error (TS\d+)/.exec(line)?.slice(1).join(' ') ?? []);
        return { status, out: stdout, errors: errors.sort() };
    };

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'typecheck-prisma-types-')));
        put('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, lib: ['es5'], types: [], module: 'esnext', moduleResolution: 'bundler' }, files: ['use.ts'] }));
        put('node_modules/.prisma/client/index.d.ts', CLIENT);
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const USE = (writes: string[]) => ["import type { Prisma } from './node_modules/.prisma/client/index';", 'declare function tenant(data: Prisma.TenantCreateInput): void;', 'declare function risk(data: Prisma.RiskUncheckedCreateWithoutTenantInput): void;', ...writes, ''].join('\n');

    it('passes what is right, and says what it read', () => {
        put('use.ts', USE(["tenant({ name: 'A', risks: { create: [{ title: 'Fire' }, { title: 'Flood', note: null, tasks: { create: [{ title: 'Drain' }] } }] } });", "risk({ title: 'Fire' });"]));
        expect(run(TSC, '--noEmit').errors).toEqual([]);
        const { status, out } = run(path.join(ROOT, 'scripts', 'typecheck.mjs'));
        expect(out).toMatch(/the Prisma client: 3 copied types read as what they copy/);
        expect(status).toBe(0);
    });

    it('finds what `tsc` finds: a field too many, one too few, the one that was left out, and a wrong type', () => {
        put('use.ts', USE([
            "tenant({ name: 'A', risks: { create: [{ title: 'Fire', colour: 'red' }] } });",
            "tenant({ name: 'A', risks: { create: [{ note: 'no title' }] } });",
            "tenant({ name: 'A', risks: { create: [{ title: 'Fire', tenant: {} }] } });",
            "tenant({ name: 'A', risks: { create: [{ title: 1 }] } });",
            "tenant({ name: 'A', risks: { create: [{ title: 'Fire', tasks: { create: [{}] } }] } });",
            "risk({ title: 'Fire', tenantId: 't' });",
            "export const id: string = ({} as Prisma.RiskCreateWithoutTenantInput).id;",
        ]));
        const { errors } = run(TSC, '--noEmit', '--pretty', 'false');
        expect(errors).toHaveLength(7);
        const ours = run(path.join(ROOT, 'scripts', 'typecheck.mjs'));
        expect(ours.errors).toEqual(errors);
        expect(ours.status).toBe(1);
    });
});
