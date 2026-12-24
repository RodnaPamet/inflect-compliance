/**
 * One seam for the PM module's search vectors (Islestone module A11a;
 * Islestone's `search-vector-write-seam.test.ts`, sub-phase 2.7f, same
 * licensor; its owner decision 124).
 *
 *   1. Only `src/app-layer/repositories/pm/SearchVectorRepository.ts` touches
 *      the `SearchVector` table: no other file under `src/` names it in SQL,
 *      reaches its Prisma delegate or calls `search_item_contents`, the search
 *      function that reads it (its body is pinned by
 *      `pm-search-definer-functions.test.ts`).
 *   2. Every function under `src/app-layer/` that writes a description or a
 *      comment's body calls the seam in the same function, so in the same
 *      transaction: a call of `WorkItemRepository.create`,
 *      `CommentRepository.create` or `CommentRepository.edit`, or a versioned
 *      update in a function that handles a `description`, must call
 *      `SearchVectorRepository.replaceForSource`; a comment's soft delete must
 *      call `removeForSource`. The writers found are pinned, so a new one is a
 *      reviewed change here. Bulk edits, templates, repeats, intake and email
 *      all create and edit through these functions; an undo and a restore bring
 *      a row back with its vector.
 *   2b. The seam's bulk path, `insertBulkForSeed`, has one caller: the scale
 *      seeder (`scripts/pm-seed-scale/work.ts`). No application code may write
 *      vectors in bulk, and nothing under `scripts/` writes the table any other
 *      way (a script may read it: the seed's verification counts it).
 *   3. Every full-text call in the module's sources and in the migrations from
 *      A11 on names the one configuration, `pm.pm_bg_en`, as a literal (a
 *      planner matches an expression index only on a constant, and nothing may
 *      fall back to `simple` or `english`).
 *
 * The population comes from git; the detectors prove themselves on planted
 * sources.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, sqlCodeOf } from '../helpers/source-blocks';

interface Source {
    rel: string;
    text: string;
}

const SEAM = 'src/app-layer/repositories/pm/SearchVectorRepository.ts';

// ─── 1) The table's one module ────────────────────────────────────────

/** Files under src/ (other than the seam) that name the table in SQL or reach its delegate. */
function tableTouchers(sources: readonly Source[]): string[] {
    return sources
        .filter(({ rel }) => rel.startsWith('src/') && /\.tsx?$/.test(rel) && rel !== SEAM)
        .filter(({ text: src }) => {
            return (
                /"SearchVector"/.test(src) ||
                /\.searchVector\b/.test(src) ||
                /\bsearch_item_contents\b/.test(src)
            );
        })
        .map((s) => s.rel);
}

/** Files under scripts/ that write the table other than through the seam. */
function scriptWriters(sources: readonly Source[]): string[] {
    return sources
        .filter(({ rel }) => rel.startsWith('scripts/') && /\.(ts|mts|mjs|js)$/.test(rel))
        .filter(({ text: src }) => {
            return (
                /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+("pm"\.)?"SearchVector"/i.test(src) ||
                /\.searchVector\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(src)
            );
        })
        .map((s) => s.rel);
}

/** The one caller of the bulk path. */
const BULK_CALLERS = ['scripts/pm-seed-scale/work.ts'];

/** Files other than the seam that call its `insertBulkForSeed`. */
function bulkCallers(sources: readonly Source[]): string[] {
    return sources
        .filter(({ rel }) => /\.(ts|tsx|mts)$/.test(rel) && rel !== SEAM && !rel.startsWith('tests/'))
        .filter(({ text }) => /(?<![A-Za-z])SearchVectorRepository\.insertBulkForSeed\s*\(/.test(text))
        .map((s) => s.rel);
}

// ─── 2) The writers ───────────────────────────────────────────────────

const ITEM_OR_COMMENT_WRITES = ['WorkItemRepository.create', 'CommentRepository.create', 'CommentRepository.edit'];
const COMMENT_DELETE = 'CommentRepository.softDelete';

interface Writer {
    file: string;
    fn: string;
    needs: 'replaceForSource' | 'removeForSource';
    calls: boolean;
}

function calleeText(node: ts.CallExpression, sf: ts.SourceFile): string {
    return node.expression.getText(sf);
}

function enclosingFunctionName(node: ts.Node): { node: ts.Node; name: string } | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) return { node: n, name: n.name?.getText() ?? '<anonymous>' };
        if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.parent) {
            // An inner callback (`runInPmContext(ctx, async (db) => …)`) belongs to its outer function.
            continue;
        }
    }
    return null;
}

/** Every writer function under src/app-layer/ and whether it calls the seam it needs. */
function writers(sources: readonly Source[]): Writer[] {
    const out = new Map<string, Writer>();
    for (const { rel, text } of sources.filter((s) => s.rel.startsWith('src/app-layer/') && s.rel.endsWith('.ts') && !s.rel.startsWith('src/app-layer/repositories/') && s.text.includes('Repository.'))) {
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = calleeText(node, sf);
                let needs: Writer['needs'] | null = null;
                if (ITEM_OR_COMMENT_WRITES.includes(callee)) needs = 'replaceForSource';
                else if (callee === COMMENT_DELETE) needs = 'removeForSource';
                // A work item's versioned write; a goal's, an initiative's, a time entry's, a dashboard's,
                // an automation rule's or the workload's description or note is not a search source.
                else if (/(^|\.)updateVersioned$/.test(callee) && !/^(GoalRepository|InitiativeRepository|TimeEntryRepository|DashboardRepository|WorkloadRepository|AutomationRuleRepository)\./.test(callee)) {
                    const fn = enclosingFunctionName(node);
                    if (fn && /\bdescription\b/.test(fn.node.getText(sf))) needs = 'replaceForSource';
                }
                if (needs) {
                    const fn = enclosingFunctionName(node);
                    if (fn) {
                        const body = fn.node.getText(sf);
                        const key = `${rel}#${fn.name}#${needs}`;
                        out.set(key, { file: rel, fn: fn.name, needs, calls: body.includes(`SearchVectorRepository.${needs}(`) });
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out.values()].sort((a, b) => (`${a.file}#${a.fn}` < `${b.file}#${b.fn}` ? -1 : 1));
}

// ─── 3) The configuration, spelled ────────────────────────────────────

const TS_FUNCTIONS = /\b(to_tsvector|plainto_tsquery|websearch_to_tsquery|phraseto_tsquery|to_tsquery)\s*\(\s*([^,)]*)/g;
/** The first migration that can name the configuration it makes. */
const FIRST_MIGRATION_ON_THE_CONFIGURATION = '20270116100000_pm_search_configuration';
/** Platform's check casts the constant on purpose (it asks whether the configuration exists). */
const PARAMETER_ALLOWED = new Set(['src/lib/security/startup-pm-search-check.ts']);

function configurationOffenders(sources: readonly Source[]): string[] {
    const out: string[] = [];
    for (const { rel, text: raw } of sources) {
        const migration = /^prisma\/migrations\/([^/]+)\/migration\.sql$/.exec(rel);
        const isSource = rel.startsWith('src/') && /\.tsx?$/.test(rel);
        if (!isSource && !(migration && migration[1]! >= FIRST_MIGRATION_ON_THE_CONFIGURATION)) continue;
        // Comments may name another configuration (history, a warning); code may not.
        const text = isSource ? codeOf(raw) : sqlCodeOf(raw);
        for (const m of text.matchAll(TS_FUNCTIONS)) {
            const arg = m[2]!.trim();
            if (arg === `'pm.pm_bg_en'`) continue;
            if (PARAMETER_ALLOWED.has(rel) && arg.includes('SEARCH_CONFIGURATION')) continue;
            // `to_tsvector($1)` names no configuration and would use the server default.
            out.push(`${rel}: ${m[1]}(${arg}`);
        }
    }
    return out;
}

const read = (abs: string): Source => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') });
const SOURCES: Source[] = [
    ...repoFiles({ under: 'prisma/migrations', extensions: ['.sql'] }).map(read),
    ...repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(read),
    ...repoFiles({ under: 'scripts', extensions: ['.ts', '.mts', '.mjs', '.js'] }).map(read),
];

describe('search vectors — one seam', () => {
    it('only SearchVectorRepository touches the SearchVector table', () => {
        expect(tableTouchers(SOURCES)).toEqual([]);
    });

    it('nothing under scripts/ writes the table except through the seam', () => {
        expect(scriptWriters(SOURCES)).toEqual([]);
    });

    it("the seam's bulk path has exactly one caller, the scale seeder", () => {
        expect(bulkCallers(SOURCES)).toEqual(BULK_CALLERS);
    });

    it('finds the writers of descriptions and comments (the population is real)', () => {
        expect(writers(SOURCES).map((w) => `${w.file}#${w.fn}`)).toEqual([
            'src/app-layer/usecases/pm/work-item-collab.ts#addComment',
            'src/app-layer/usecases/pm/work-item-collab.ts#addImportedCommentInTx',
            'src/app-layer/usecases/pm/work-item-collab.ts#deleteComment',
            'src/app-layer/usecases/pm/work-item-collab.ts#editComment',
            'src/app-layer/usecases/pm/work-item.ts#createWorkItemInTx',
            'src/app-layer/usecases/pm/work-item.ts#insertTemplateItemInTx',
            'src/app-layer/usecases/pm/work-item.ts#updateWorkItemInTx',
        ]);
    });

    it('every writer calls the seam in the same function, so in the same transaction', () => {
        expect(writers(SOURCES).filter((w) => !w.calls).map((w) => `${w.file}#${w.fn} must call SearchVectorRepository.${w.needs}`)).toEqual([]);
    });

    it('every full-text call names pm.pm_bg_en, as a literal', () => {
        expect(configurationOffenders(SOURCES)).toEqual([]);
    });
});

describe('the detectors, on planted sources', () => {
    const planted: Source[] = [];

    beforeAll(() => {
        const plant = (rel: string, text: string) => planted.push({ rel, text });
        plant(
            'src/app-layer/usecases/forgetful.ts',
            [
                'export async function addNote(db, ctx, id, body) {',
                '    return runInPmContext(ctx, async (db) => CommentRepository.create(db, ctx, id, body));',
                '}',
                'export async function rewrite(db, ctx, id, description) {',
                '    await WorkItemRepository.updateVersioned(db, ctx, v, id, 1, { description });',
                '}',
                'export async function careful(db, ctx, id, body) {',
                '    await CommentRepository.edit(db, ctx, id, body);',
                '    await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: id, commentId: id }, body);',
                '}',
            ].join('\n'),
        );
        plant('src/app-layer/usecases/sneaky.ts', 'export const q = Prisma.sql`DELETE FROM "pm"."SearchVector"`;\n');
        plant('src/app-layer/repositories/OtherRepository.ts', 'export const q = Prisma.sql`SELECT * FROM "pm"."search_item_contents"(${x})`;\n');
        plant('scripts/seed-other.ts', 'await db.$executeRawUnsafe(`INSERT INTO "pm"."SearchVector" ("id") VALUES (1)`);\n');
        plant('scripts/verify-other.ts', 'await db.$queryRawUnsafe(`SELECT count(*) FROM "pm"."SearchVector"`);\n');
        plant('src/app-layer/usecases/bulky.ts', 'await SearchVectorRepository.insertBulkForSeed(db, ctx, rows);\n');
        plant('src/lib/fallback.ts', "// to_tsvector('english', x) in a comment is history\nexport const q = `to_tsvector('simple', title)`;\n");
        plant('prisma/migrations/20270118000000_later/migration.sql', "CREATE INDEX x ON y USING gin (to_tsvector('english', z));\n");
        plant('prisma/migrations/20260101000000_before/migration.sql', "CREATE INDEX x ON y USING gin (to_tsvector('simple', z));\n");
    });

    it('flags a writer that skips the seam and passes one that calls it', () => {
        const found = writers(planted);
        expect(found.filter((w) => !w.calls).map((w) => w.fn).sort()).toEqual(['addNote', 'rewrite']);
        expect(found.find((w) => w.fn === 'careful')?.calls).toBe(true);
    });

    it('flags SQL against the table, or a call of its search function, outside the seam', () => {
        expect(tableTouchers(planted)).toEqual([
            'src/app-layer/usecases/sneaky.ts',
            'src/app-layer/repositories/OtherRepository.ts',
        ]);
    });

    it('flags a script that writes the table, not one that reads it', () => {
        expect(scriptWriters(planted)).toEqual(['scripts/seed-other.ts']);
    });

    it('flags a caller of the bulk path outside the seeder', () => {
        expect(bulkCallers(planted)).toEqual(['src/app-layer/usecases/bulky.ts']);
    });

    it('flags another configuration in source and in a later migration, not in an earlier one', () => {
        expect(configurationOffenders(planted).sort()).toEqual([
            "prisma/migrations/20270118000000_later/migration.sql: to_tsvector('english'",
            "src/lib/fallback.ts: to_tsvector('simple'",
        ]);
    });
});
