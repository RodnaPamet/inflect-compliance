/**
 * EVERY PM REPOSITORY READ OF A GUARDED TABLE IS PLAN-CHECKED OR EXEMPT WITH A
 * REASON (Islestone; module map, F3; Islestone's owner decision 168 and its
 * guard `plan-checked-queries-coverage`).
 *
 * A method of a class in `src/app-layer/repositories/pm/` whose body reads one
 * of the module's guarded tables, through a Prisma delegate or raw SQL naming
 * the table, is named by a query in `PM_PLAN_CHECKED_QUERIES` or carries a
 * reason in `PM_PLAN_CHECK_EXEMPT`; a name in either that no method holds is
 * stale and fails too. The lists are empty until A1 and A2; the planted
 * repository below proves the detector.
 *
 * Population: the module's repository files from git; methods are found on
 * the TypeScript AST.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { GUARDED_TABLES } from '../pm-perf/plan-capture';
import { PM_PLAN_CHECK_EXEMPT, PM_PLAN_CHECKED_QUERIES } from '../pm-perf/plan-checked-queries';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { SEARCH_DEFINER_FUNCTIONS } from '../helpers/pm-search-definer';

/** The Prisma delegate of a model: its name with a lower-case first letter. */
const delegateOf = (model: string) => model[0]!.toLowerCase() + model.slice(1);

const PRISMA_READ = new RegExp(
    `\\.(${GUARDED_TABLES.map(delegateOf).join('|')})\\s*\\.\\s*(findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|count|aggregate|groupBy)\\s*\\(`,
);
const RAW_READ = /\$queryRaw/;
const GUARDED_TABLE = new RegExp(`"(${GUARDED_TABLES.join('|')})"`);
/**
 * A search function that reads a guarded table (A11; Islestone's guard has the
 * same): its call names no table, but its body reads them
 * (`tests/helpers/pm-search-definer.ts`).
 */
const GUARDED_SEARCH_FUNCTION = new RegExp(
    `"pm"\\."(${SEARCH_DEFINER_FUNCTIONS.filter((f) => Object.values(f.tables).some((t) => t !== 'Project'))
        .map((f) => f.name)
        .join('|')})"\\s*\\(`,
);

interface Source {
    rel: string;
    text: string;
}

/**
 * The names of a file's top-level functions whose body names a guarded table
 * (a SQL fragment helper, such as A22a's `completionsCte`; Islestone's guard has the same): a method that runs
 * raw SQL and calls one reads that table though its own text never names it.
 */
function guardedHelpers(sf: ts.SourceFile): Set<string> {
    const out = new Set<string>();
    for (const statement of sf.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name && statement.body && GUARDED_TABLE.test(statement.body.getText(sf))) out.add(statement.name.text);
    }
    return out;
}

/** `Class.method` of every module repository method that reads a guarded table. */
function readers(sources: readonly Source[]): string[] {
    const out = new Set<string>();
    for (const src of sources) {
        const sf = ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true);
        const helpers = guardedHelpers(sf);
        const callsHelper = (body: string) => [...helpers].some((h) => new RegExp(`\\b${h}\\s*\\(`).test(body));
        const visit = (node: ts.Node) => {
            if (ts.isClassDeclaration(node) && node.name) {
                for (const member of node.members) {
                    if (!ts.isMethodDeclaration(member) || !member.body) continue;
                    const body = member.body.getText(sf);
                    if (PRISMA_READ.test(body) || (RAW_READ.test(body) && (GUARDED_TABLE.test(body) || GUARDED_SEARCH_FUNCTION.test(body) || callsHelper(body)))) out.add(`${node.name.text}.${member.name.getText(sf)}`);
                }
                return;
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out].sort();
}

/** The readers neither listed nor exempt, and the listed or exempt names no reader holds. */
function coverage(found: readonly string[], listed: ReadonlySet<string>, exempt: ReadonlySet<string>): { unchecked: string[]; stale: string[] } {
    const unchecked = found.filter((m) => !listed.has(m) && !exempt.has(m));
    const stale = [...new Set([...listed, ...exempt])].filter((m) => !found.includes(m)).sort();
    return { unchecked, stale };
}

const sources: Source[] = repoFiles({ under: 'src/app-layer/repositories/pm', extensions: ['.ts'] }).map((abs) => ({
    rel: repoRelative(abs),
    text: readFileSync(abs, 'utf8'),
}));
const listed = new Set(PM_PLAN_CHECKED_QUERIES.flatMap((q) => q.methods));
const exempt = new Set(Object.keys(PM_PLAN_CHECK_EXEMPT));

describe("the PM module's plan-checked reads, in this repository", () => {
    it('every repository read of a guarded table is listed or exempt, and nothing listed is stale', () => {
        expect(coverage(readers(sources), listed, exempt)).toEqual({ unchecked: [], stale: [] });
    });

    it('a query held over its budget says why, and to a figure above it', () => {
        const over = PM_PLAN_CHECKED_QUERIES.filter((q) => q.overBudget);
        expect(over.filter((q) => q.overBudget!.upTo <= q.maxBuffers || q.overBudget!.because.length < 40).map((q) => q.name)).toEqual([]);
        // Two of A41a's five; A41d brought the others back. One that comes back within its budget leaves this list; none joins it without the owner's decision.
        expect(over.map((q) => q.name)).toEqual(['my work: to review', 'refs: work items (100 ids)']);
    });

    it('every exemption carries a reason, and every query an index or why none', () => {
        for (const [method, reason] of Object.entries(PM_PLAN_CHECK_EXEMPT)) expect({ method, long: reason.length > 20 }).toEqual({ method, long: true });
        for (const q of PM_PLAN_CHECKED_QUERIES) {
            expect({ name: q.name, explained: q.indexes.length > 0 || (q.noIndexBecause ?? '').length > 20 }).toEqual({ name: q.name, explained: true });
            expect({ name: q.name, ordered: q.maxBuffers100k >= q.maxBuffers }).toEqual({ name: q.name, ordered: true });
        }
        expect(new Set(PM_PLAN_CHECKED_QUERIES.map((q) => q.name)).size).toBe(PM_PLAN_CHECKED_QUERIES.length);
    });
});

describe('the detector (a planted repository)', () => {
    const planted: Source = {
        rel: 'src/app-layer/repositories/pm/WorkItemRepository.ts',
        text: [
            'export class WorkItemRepository {',
            '    static async list(db: Db) { return db.workItem.findMany({ take: 50 }); }',
            '    static async counts(db: Db) { return db.$queryRaw`SELECT count(*) FROM pm."WorkItem"`; }',
            '    static async ofTeam(db: Db) { return db.$queryRaw`SELECT 1 FROM pm."Team"`; }',
            '    static async create(db: Db) { return db.workItem.create({ data: {} }); }',
            '    static async open(db: Db) { return db.$queryRaw`WITH o AS (${openCte()}) SELECT count(*) FROM o`; }',
            '}',
            'function openCte() { return Prisma.sql`SELECT "id" FROM "pm"."WorkItem"`; }',
            'export class CommentRepository {',
            '    static async page(db: Db) { return db.pmComment.findMany({ take: 50 }); }',
            '    static async viaFunction(db: Db) { return db.$queryRaw`SELECT m."workItemId" FROM "pm"."search_item_contents"(${q}) m`; }',
            '    static async projectsOnly(db: Db) { return db.$queryRaw`SELECT t."id" FROM "pm"."search_project_names"(${q}) t`; }',
            '}',
        ].join('\n'),
    };

    it('finds the reads of guarded tables (through a SQL helper or a search function too), and not a write or another table', () => {
        expect(readers([planted])).toEqual(['CommentRepository.page', 'CommentRepository.viaFunction', 'WorkItemRepository.counts', 'WorkItemRepository.list', 'WorkItemRepository.open']);
    });

    it('refuses an unlisted reader and a stale name', () => {
        expect(coverage(readers([planted]), new Set(['WorkItemRepository.list', 'WorkItemRepository.gone']), new Set(['CommentRepository.page', 'CommentRepository.viaFunction']))).toEqual({
            unchecked: ['WorkItemRepository.counts', 'WorkItemRepository.open'],
            stale: ['WorkItemRepository.gone'],
        });
    });
});
