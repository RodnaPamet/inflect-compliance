/**
 * TIME IS A PERSON'S OWN STATEMENT, WRITTEN THROUGH ONE SEAM (Islestone modules
 * A19c and A19d; Islestone's guard `time-entry-write-seam`, same licensor; its ADR 0012
 * §2 and owner decisions 267 and 278).
 *
 *   1. Only `src/app-layer/repositories/pm/TimeEntryRepository.ts` reaches the
 *      `TimeEntry` table: no other file under `src/` names it in SQL or uses
 *      its Prisma delegate.
 *   2. The repository's writing methods are called only from the writing
 *      usecases, `WRITERS`: the entries themselves, and the timesheets, which
 *      only stamp and clear an approved week's rates (A20b).
 *   3. Every exported write of `time-entry.ts` asks `assertCanRecordTime` (the
 *      `pm_time.track` key and a person: never an API key, an agent or a job),
 *      except the member removal's stop of a timer, which only the module's
 *      removal hook calls.
 *   4. No job module imports a writing usecase: no job writes time.
 *
 * The population comes from git; the detectors prove themselves against
 * planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const SEAM = 'src/app-layer/repositories/pm/TimeEntryRepository.ts';
const WRITERS = ['src/app-layer/usecases/pm/time-entry.ts', 'src/app-layer/usecases/pm/timesheet.ts'];
const TABLE = /"TimeEntry"|\.timeEntry\b/;
const WRITE_CALL = /\.timeEntry\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(|\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+(?:"?pm"?\.)?"TimeEntry"/;

interface Source {
    rel: string;
    text: string;
}

const parse = (s: Source) => ts.createSourceFile(s.rel, s.text, ts.ScriptTarget.Latest, true);

/** Files other than the seam that reach the table. */
const tableTouchers = (sources: readonly Source[]) => sources.filter((s) => s.rel !== SEAM && TABLE.test(s.text)).map((s) => s.rel);

/** The seam's methods that write. */
function writingMethods(sources: readonly Source[]): string[] {
    const seam = sources.find((s) => s.rel === SEAM);
    if (!seam) return [];
    const sf = parse(seam);
    const out: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isMethodDeclaration(node) && node.body && WRITE_CALL.test(node.body.getText(sf))) out.push(node.name.getText(sf));
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out.sort();
}

/** Files outside the writing usecases that call one of the seam's writing methods. */
function strayWrites(sources: readonly Source[]): string[] {
    const methods = writingMethods(sources);
    if (methods.length === 0) return [];
    const call = new RegExp(`\\bTimeEntryRepository\\s*\\.\\s*(${methods.join('|')})\\b`);
    return sources.filter((s) => s.rel !== SEAM && !WRITERS.includes(s.rel) && call.test(s.text)).map((s) => s.rel);
}

/** Job modules that import a writing usecase. */
function jobImporters(sources: readonly Source[]): string[] {
    const modules = WRITERS.map((w) => w.replace(/^src\/app-layer\//, '').replace(/\.ts$/, ''));
    return sources.filter((s) => s.rel.startsWith('src/app-layer/jobs/') && modules.some((m) => new RegExp(`['"][^'"]*${m}['"]`).test(s.text))).map((s) => s.rel);
}

/** Files, but the one that declares it, that name `fn`. */
const filesNaming = (sources: readonly Source[], fn: string) =>
    sources.filter((s) => new RegExp(`\\b${fn}\\b`).test(s.text) && !new RegExp(`function\\s+${fn}\\b`).test(s.text)).map((s) => s.rel);

/** The exported functions of a writing usecase that write, themselves or through `stopRunningInTx`, and whether each asks `assertCanRecordTime(ctx`. */
function exportedWrites(source: Source, methods: readonly string[]): Record<string, boolean> {
    const sf = parse(source);
    const write = new RegExp(`\\bTimeEntryRepository\\s*\\.\\s*(${methods.join('|')})\\b|\\bstopRunningInTx\\(`);
    const out: Record<string, boolean> = {};
    for (const s of sf.statements) {
        if (!ts.isFunctionDeclaration(s) || !s.name || !s.body) continue;
        if (!s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
        const body = s.body.getText(sf);
        if (write.test(body)) out[s.name.text] = /assertCanRecordTime\(ctx\b/.test(body);
    }
    return out;
}

const sources: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));

describe('time entries: one seam, a person only', () => {
    it('only TimeEntryRepository reaches the TimeEntry table', () => {
        expect(sources.length).toBeGreaterThan(1_000);
        expect(tableTouchers(sources)).toEqual([]);
    });

    it('its writing methods are called only by the writing usecases', () => {
        expect(writingMethods(sources)).toEqual(['clearFrozenRates', 'create', 'delete', 'finishTimer', 'stampFrozenRates', 'updateVersioned']);
        expect(strayWrites(sources)).toEqual([]);
        // The timesheets write no entry: they stamp the rates of an approved week and clear them (decision 273).
        const timesheet = sources.find((s) => s.rel === WRITERS[1])!;
        const called = [...timesheet.text.matchAll(/\bTimeEntryRepository\s*\.\s*(\w+)/g)].map((m) => m[1]!).filter((m) => writingMethods(sources).includes(m));
        expect([...new Set(called)].sort()).toEqual(['clearFrozenRates', 'stampFrozenRates']);
    });

    it("every exported write asks for a person recording their own time, but the removal's stop", () => {
        const usecase = sources.find((s) => s.rel === WRITERS[0])!;
        expect(exportedWrites(usecase, writingMethods(sources))).toEqual({
            addTimeEntry: true,
            updateTimeEntry: true,
            deleteTimeEntry: true,
            startTimer: true,
            stopTimer: true,
            stopTimerOfRemovedMemberInTx: false,
        });
        expect(filesNaming(sources, 'stopTimerOfRemovedMemberInTx')).toEqual(['src/app-layer/usecases/pm/member-removal.ts']);
    });

    it('no job imports a writing usecase', () => {
        expect(jobImporters(sources)).toEqual([]);
    });
});

describe('the detectors, against planted sources', () => {
    const planted: Source[] = [
        {
            rel: SEAM,
            text: [
                'export class TimeEntryRepository {',
                '    static async get(db, ctx, id) { return db.timeEntry.findFirst({ where: { id } }); }',
                '    static async create(db, ctx, data) { return db.timeEntry.create({ data }); }',
                '    static async wipe(db, ctx) { return db.timeEntry.deleteMany({ where: {} }); }',
                '    static async stamp(db, ctx) { return db.$executeRaw`UPDATE pm."TimeEntry" SET "billable" = true`; }',
                '}',
            ].join('\n'),
        },
        {
            rel: WRITERS[0]!,
            text: 'export async function addTimeEntry(ctx) {\n    await assertCanRecordTime(ctx);\n    return TimeEntryRepository.create(db, ctx, {});\n}\nexport async function sneak(ctx) {\n    return TimeEntryRepository.create(db, ctx, {});\n}\nexport async function halt(ctx) {\n    return stopRunningInTx(db, ctx, running, {});\n}\nexport async function read(ctx) {\n    return TimeEntryRepository.get(db, ctx, "x");\n}\n',
        },
        { rel: 'src/app-layer/jobs/robot.ts', text: "import { addTimeEntry } from '@/app-layer/usecases/pm/time-entry';\nexport async function nightly(db, ctx) {\n    await TimeEntryRepository.wipe(db, ctx);\n}\n" },
        { rel: 'src/app-layer/usecases/sneaky.ts', text: 'export const q = Prisma.sql`DELETE FROM pm."TimeEntry"`;\n' },
        { rel: 'src/app-layer/usecases/reader.ts', text: 'export const r = (db, ctx) => TimeEntryRepository.get(db, ctx, "x");\n' },
    ];

    it('flag SQL outside the seam, a stray write, a write without the person check and a job, and pass a read', () => {
        expect(tableTouchers(planted)).toEqual(['src/app-layer/usecases/sneaky.ts']);
        expect(writingMethods(planted)).toEqual(['create', 'stamp', 'wipe']);
        expect(strayWrites(planted)).toEqual(['src/app-layer/jobs/robot.ts']);
        expect(exportedWrites(planted[1]!, ['create', 'stamp', 'wipe'])).toEqual({ addTimeEntry: true, sneak: false, halt: false });
        expect(filesNaming(planted, 'halt')).toEqual([]);
        expect(filesNaming(planted, 'addTimeEntry')).toEqual(['src/app-layer/jobs/robot.ts']);
        expect(jobImporters(planted)).toEqual(['src/app-layer/jobs/robot.ts']);
    });
});
