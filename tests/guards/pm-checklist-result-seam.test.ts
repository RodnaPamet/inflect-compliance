/**
 * CHECK RESULTS ARE WRITTEN THROUGH ONE SEAM (Islestone module A33b; Islestone's guard
 * `checklist-result-seam`, same licensor; its ADR 0018 and owner decisions 468, 470
 * and 478).
 *
 *   1. Only `ChecklistRecordRepository` writes the `CheckResult` table: no other
 *      file under `src/` uses a writing method of its Prisma delegate or names it
 *      in a writing SQL statement.
 *   2. A result's value is written by two repository methods, `insertResult` and
 *      `updateResult`, each called by one function, `recordCheckResult`, which asks
 *      `assertActingAsPerson`. So no job, automation rule, import, API key or agent
 *      records a result.
 *   3. A result is repointed (`repointResults`) or removed (`markResultsRemoved`)
 *      only by `moveChecklistRecordToVersion`, and only that function sets the
 *      move's marker (`setMoveMarker`), the one place in `src/` that names the
 *      setting the triggers read.
 *
 * The population comes from git; the detectors prove themselves against planted
 * sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const SEAM = 'src/app-layer/repositories/pm/ChecklistRecordRepository.ts';
const USECASE = 'src/app-layer/usecases/pm/checklist-record.ts';
const MARKER = 'app.checklist_record_move';

const DELEGATE_WRITE = /\.checkResult\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const SQL_WRITE = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?pm"?\.)?"CheckResult"/i;

/** Every usecase that is a person's own act: never an API key, an agent or a job. */
const PERSON_ACTS = ['cancelChecklistRecord', 'completeChecklistRecord', 'moveChecklistRecordToVersion', 'nameChecklistRecordSigner', 'recordCheckResult', 'signChecklistRecordSection'];

interface Source {
    rel: string;
    text: string;
}

const parse = (s: Source) => ts.createSourceFile(s.rel, s.text, ts.ScriptTarget.Latest, true);
const writes = (text: string) => DELEGATE_WRITE.test(text) || SQL_WRITE.test(text);

/** Files other than the seam that write the result table. */
const tableWriters = (sources: readonly Source[]) => sources.filter((s) => s.rel !== SEAM && writes(s.text)).map((s) => s.rel);

/** Files that name the move's marker setting. */
const markerNamers = (sources: readonly Source[]) => sources.filter((s) => s.text.includes(MARKER)).map((s) => s.rel);

/** The seam's methods whose body writes the result table. */
function seamWriters(sources: readonly Source[]): string[] {
    const seam = sources.find((s) => s.rel === SEAM);
    if (!seam) return [];
    const sf = parse(seam);
    const out: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isMethodDeclaration(node) && node.body && writes(node.body.getText(sf))) out.push(node.name.getText(sf));
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out.sort();
}

/** `file: function` of every call of `ChecklistRecordRepository.<method>`. */
function callersOf(sources: readonly Source[], method: string): string[] {
    const out = new Set<string>();
    for (const s of sources.filter((x) => x.text.includes(method))) {
        const sf = parse(s);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === method && node.expression.expression.getText(sf).endsWith('ChecklistRecordRepository')) {
                let fn = '(module)';
                for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
                    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) {
                        fn = n.name.getText(sf);
                        break;
                    }
                }
                out.add(`${s.rel}: ${fn}`);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out].sort();
}

/** Top-level functions of the usecase file that call `assertActingAsPerson`. */
function personActs(sources: readonly Source[]): string[] {
    const usecase = sources.find((s) => s.rel === USECASE);
    if (!usecase) return [];
    const sf = parse(usecase);
    return sf.statements
        .filter((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name !== undefined && s.body !== undefined)
        .filter((s) => /\bassertActingAsPerson\s*\(/.test(s.body!.getText(sf)))
        .map((s) => s.name!.text)
        .sort();
}

const real: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((f) => ({ rel: repoRelative(f), text: readFileSync(f, 'utf8') }));

describe('check results are written through one seam', () => {
    it('writes the result table only in its repository', () => {
        expect(real.length).toBeGreaterThan(1000);
        expect(tableWriters(real)).toEqual([]);
    });

    it('writes it in four methods, and no more', () => {
        expect(seamWriters(real)).toEqual(['insertResult', 'markResultsRemoved', 'repointResults', 'updateResult']);
    });

    it('records a value only in recordCheckResult', () => {
        expect(callersOf(real, 'insertResult')).toEqual([`${USECASE}: recordCheckResult`]);
        expect(callersOf(real, 'updateResult')).toEqual([`${USECASE}: recordCheckResult`]);
    });

    it('repoints and removes results, and sets the marker, only in the move', () => {
        const move = [`${USECASE}: moveChecklistRecordToVersion`];
        expect(callersOf(real, 'repointResults')).toEqual(move);
        expect(callersOf(real, 'markResultsRemoved')).toEqual(move);
        expect(callersOf(real, 'setMoveMarker')).toEqual(move);
        expect(markerNamers(real)).toEqual([SEAM]);
    });

    it("records, signs, completes and moves as a person's own act", () => {
        expect(personActs(real)).toEqual(PERSON_ACTS);
    });
});

describe('the detectors, against planted sources', () => {
    const planted: Source[] = [
        {
            rel: SEAM,
            text: "export class ChecklistRecordRepository {\n  static async insertResult(db: any) { return db.checkResult.create({ data: {} }); }\n  static async results(db: any) { return db.checkResult.findMany({}); }\n  static async setMoveMarker(db: any) { await db.$executeRaw`SELECT set_config('app.checklist_record_move', 'x', true)`; }\n}\n",
        },
        {
            rel: 'src/app-layer/jobs/stamp.ts',
            text: 'export async function stampResults(db: any) {\n  await db.checkResult.updateMany({ data: { value: "PASSED" } });\n  await ChecklistRecordRepository.insertResult(db);\n}\n',
        },
        { rel: 'src/app-layer/jobs/raw.ts', text: 'export const sql = `UPDATE "pm"."CheckResult" SET "value" = \'PASSED\'`;\nexport const marker = "app.checklist_record_move";\n' },
        { rel: 'src/app-layer/jobs/reads.ts', text: 'export const read = (db: any) => db.checkResult.findMany({});\nexport const sql = `SELECT 1 FROM "pm"."CheckResult"`;\n' },
        { rel: USECASE, text: 'export async function sign(ctx: any) { assertActingAsPerson(ctx); }\nexport async function read(ctx: any) { return ctx; }\n' },
    ];

    it('finds a delegate write and a raw write outside the seam, and no plain read', () => {
        expect(tableWriters(planted)).toEqual(['src/app-layer/jobs/stamp.ts', 'src/app-layer/jobs/raw.ts']);
    });

    it("names the seam's writers, a caller outside the usecase and a second file with the marker", () => {
        expect(seamWriters(planted)).toEqual(['insertResult']);
        expect(callersOf(planted, 'insertResult')).toEqual(['src/app-layer/jobs/stamp.ts: stampResults']);
        expect(markerNamers(planted)).toEqual([SEAM, 'src/app-layer/jobs/raw.ts']);
    });

    it('names only the function that asks for a person', () => {
        expect(personActs(planted)).toEqual(['sign']);
    });
});
