/**
 * One seam that keeps the knowledge index true of what the PM module writes
 * (Islestone module 6.5b2), beside the two search-vector seams.
 *
 *   1. Only `KnowledgeSourceRepository` touches the `KnowledgeSource` table, and
 *      only `knowledge-marks.ts` calls its `markDue`: a change is said through
 *      `markKnowledge`, gathered, and written once at the end of its transaction.
 *   2. Every function under `src/` that writes a row of `WorkItem`, `Page`,
 *      `PmComment` or `PageContent`, by Prisma or by SQL, says so in the same
 *      function, or is named below with why it changes no text, no deletion and
 *      no project. Both lists are pinned, so a new writer is a reviewed change
 *      here; one named as writing no text may not name a text column.
 *   3. A move takes the passages along and a purge removes them: whoever calls
 *      the repository method that does either calls `knowledge-records.ts` in
 *      the same function.
 *
 * Rules 2 and 3 stop at the repositories' methods, so everything above them is
 * covered: bulk edits, templates, repeats, automation rules, agents' approved
 * proposals, the email intake, imports and their undo all write through these.
 *
 * The population comes from git; the detectors prove themselves on planted
 * sources.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

interface Source {
    rel: string;
    text: string;
}

const TABLE = 'src/app-layer/repositories/pm/KnowledgeSourceRepository.ts';
const MARKS = 'src/app-layer/repositories/pm/knowledge-marks.ts';

// ─── 1) The table's one module, and its one way in ───────────────────

const tableTouchers = (sources: readonly Source[]): string[] =>
    sources.filter(({ rel, text }) => rel.startsWith('src/') && rel !== TABLE && (/"KnowledgeSource"/.test(codeOf(text)) || /\.knowledgeSource\b/.test(codeOf(text)))).map((s) => s.rel);

const markDueCallers = (sources: readonly Source[]): string[] =>
    sources.filter(({ rel, text }) => rel.startsWith('src/') && rel !== TABLE && /\bmarkDue\s*\(/.test(codeOf(text))).map((s) => s.rel);

// ─── 2) The writers ───────────────────────────────────────────────────

const DELEGATES = new Set(['workItem', 'page', 'pmComment', 'pageContent']);
const WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany']);
const RAW_WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?pm"?\.)?"(?:WorkItem|Page|PmComment|PageContent)"/i;
/** The columns search by meaning reads. */
const TEXT_COLUMN = /\b(?:title|description|plainText|body)\b/;

interface Fn {
    /** `file#function`. */
    at: string;
    text: string;
}

/** The outermost named function a node is in: an inner callback belongs to it. */
function functionOf(node: ts.Node, sf: ts.SourceFile, rel: string): Fn {
    let found: ts.FunctionDeclaration | ts.MethodDeclaration | ts.VariableDeclaration | null = null;
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) found = n;
        else if (ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) found = n;
    }
    return { at: `${rel}#${found?.name?.getText(sf) ?? '<file>'}`, text: codeOf((found ?? sf).getText(sf)) };
}

/** The functions in which `match` finds a node, each once, by name. */
function functionsWith(sources: readonly Source[], maybe: RegExp, match: (node: ts.Node, sf: ts.SourceFile) => boolean): Fn[] {
    const out = new Map<string, Fn>();
    for (const { rel, text } of sources) {
        if (!rel.startsWith('src/') || !/\.tsx?$/.test(rel) || !maybe.test(text)) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (match(node, sf)) {
                const fn = functionOf(node, sf, rel);
                out.set(fn.at, fn);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
}

function isTextTableWrite(node: ts.Node, sf: ts.SourceFile): boolean {
    if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node)) return RAW_WRITE.test(node.getText(sf));
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !WRITES.has(node.expression.name.text)) return false;
    const on = node.expression.expression;
    return ts.isPropertyAccessExpression(on) && DELEGATES.has(on.name.text);
}

const writers = (sources: readonly Source[]): Fn[] => functionsWith(sources, /\.(?:workItem|page|pmComment|pageContent)\b|"(?:WorkItem|Page|PmComment|PageContent)"/, isTextTableWrite);
const marks = (fn: Fn): boolean => /\bmarkKnowledge\s*\(/.test(fn.text);

const R = 'src/app-layer/repositories/pm';
const SAYS_SO = [
    `${R}/PageCommentRepository.ts#create`,
    `${R}/PageCommentRepository.ts#edit`,
    `${R}/PageCommentRepository.ts#softDelete`,
    `${R}/PageContentRepository.ts#store`,
    `${R}/PageRepository.ts#create`,
    `${R}/PageRepository.ts#rename`,
    `${R}/PageRepository.ts#restoreGroup`,
    `${R}/PageRepository.ts#setTree`,
    `${R}/PageRepository.ts#softDeleteMany`,
    `${R}/WorkItemCollabRepository.ts#create`,
    `${R}/WorkItemCollabRepository.ts#edit`,
    `${R}/WorkItemCollabRepository.ts#softDelete`,
    `${R}/WorkItemRepository.ts#bulkUpdate`,
    `${R}/WorkItemRepository.ts#create`,
    `${R}/WorkItemRepository.ts#moveRow`,
    `${R}/WorkItemRepository.ts#restoreDeletion`,
    `${R}/WorkItemRepository.ts#softDelete`,
    `${R}/WorkItemRepository.ts#updateVersioned`,
];

/** Writers that change nothing the index has, and what they write. */
const WRITES_NO_TEXT: Readonly<Record<string, string>> = {
    [`${R}/PageCommentRepository.ts#setResolved`]: 'whether a thread is resolved',
    [`${R}/PageRepository.ts#place`]: "a page's parent and order in its own tree",
    [`${R}/PageRepository.ts#rewriteSortKeys`]: 'sort keys',
    [`${R}/PageRepository.ts#setSortKey`]: 'a sort key',
    [`${R}/TeamRepository.ts#moveItemsToState`]: "the items' state",
    [`${R}/WorkItemMemberRepository.ts#clearPersonValues`]: 'the version of items whose person field was emptied',
    [`${R}/WorkItemMemberRepository.ts#clearWaitingOnAll`]: 'whom items wait on',
    [`${R}/WorkItemMemberRepository.ts#unassignAll`]: 'assignees',
    [`${R}/WorkItemRepository.ts#bumpVersion`]: 'a version',
    [`${R}/WorkItemRepository.ts#clearCycleIncludingDeleted`]: 'a cycle',
    [`${R}/WorkItemRepository.ts#clearMilestoneIncludingDeleted`]: 'a milestone',
    [`${R}/WorkItemRepository.ts#moveCycle`]: 'a cycle',
    [`${R}/WorkItemRepository.ts#renumberDeleted`]: "a deleted item's number",
    [`${R}/WorkItemRepository.ts#rewriteSortKey`]: 'a sort key',
    [`${R}/WorkItemRepository.ts#setDatesOfLocked`]: 'dates',
    [`${R}/WorkItemRepository.ts#setSortKey`]: 'a sort key',
};
/** Rows deleted for good: rule 3 holds their callers. */
const PURGES = [`${R}/PageRepository.ts#purge`, `${R}/WorkItemRepository.ts#hardDelete`];

// ─── 3) Moves and purges ──────────────────────────────────────────────

/** A repository method, and what its caller must call in the same function. */
const TAKES_ALONG: ReadonlyArray<readonly [method: string, needs: string]> = [
    ['WorkItemRepository.moveRow', 'moveKnowledgeOf'],
    ['PageRepository.setTree', 'moveKnowledgeOf'],
    ['WorkItemRepository.hardDelete', 'deleteKnowledgeOf'],
    ['PageRepository.purge', 'deleteKnowledgeOf'],
    ['WorkItemRepository.hardDeleteProject', 'purgeProjectKnowledge'],
    ['WorkItemRepository.tombstoneProject', 'purgeProjectKnowledge'],
];

function callersOf(sources: readonly Source[], method: string): Fn[] {
    return functionsWith(sources, new RegExp(method.replace('.', '\\.')), (node, sf) => ts.isCallExpression(node) && node.expression.getText(sf) === method);
}
const forgets = (fn: Fn, needs: string): boolean => !new RegExp(`\\b${needs}\\s*\\(`).test(fn.text);

const SOURCES: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));

describe('what the module writes and the knowledge index: one seam', () => {
    it('only KnowledgeSourceRepository touches the table, and only knowledge-marks.ts marks', () => {
        expect(tableTouchers(SOURCES)).toEqual([]);
        expect(markDueCallers(SOURCES)).toEqual([MARKS]);
    });

    it('every writer of an item, a page, a comment or a body says so, or is named as writing no text', () => {
        const found = writers(SOURCES);
        expect(found.filter(marks).map((f) => f.at)).toEqual(SAYS_SO);
        expect(found.filter((f) => !marks(f)).map((f) => f.at)).toEqual([...Object.keys(WRITES_NO_TEXT), ...PURGES].sort());
    });

    it('a writer named as writing no text names no text column', () => {
        expect(writers(SOURCES).filter((f) => f.at in WRITES_NO_TEXT && TEXT_COLUMN.test(f.text)).map((f) => f.at)).toEqual([]);
    });

    it.each(TAKES_ALONG)('whoever calls %s calls %s in the same function', (method, needs) => {
        const callers = callersOf(SOURCES, method);
        expect(callers.length).toBeGreaterThan(0);
        expect(callers.filter((f) => forgets(f, needs)).map((f) => f.at)).toEqual([]);
    });
});

describe('the detectors, on planted sources', () => {
    const planted: Source[] = [
        {
            rel: 'src/app-layer/repositories/pm/Forgetful.ts',
            text: [
                'export class Forgetful {',
                '    static async retitle(db, ctx, id, title) { return db.workItem.updateMany({ where: { id }, data: { title } }); }',
                '    static async careful(db, ctx, id, title) { await db.page.update({ where: { id }, data: { title } }); markKnowledge(db, ctx, { sources: pageTexts([id]) }); }',
                '    static async bySql(db, id) { await db.$executeRaw`UPDATE pm."PmComment" SET "body" = NULL WHERE "id" = ${id}`; }',
                '    static async reads(db, id) { return db.workItem.findFirst({ where: { id } }); }',
                '}',
                'export const viaArrow = async (db) => { await inTx(async () => db.pageContent.deleteMany({})); };',
            ].join('\n'),
        },
        { rel: 'src/lib/pm/sneaky.ts', text: 'export const q = Prisma.sql`DELETE FROM pm."KnowledgeSource"`;\n// markDue( in a comment\n' },
        { rel: 'src/lib/pm/direct.ts', text: 'export const f = (db) => KnowledgeSourceRepository.markDue(db, ctx, {}, { addNew: true });\n' },
        {
            rel: 'src/app-layer/usecases/pm/moves.ts',
            text: 'export async function left(db) { await WorkItemRepository.moveRow(db); }\nexport async function taken(db) { await WorkItemRepository.moveRow(db); await moveKnowledgeOf(db); }\n',
        },
    ];

    it('finds a write by Prisma and by SQL, in the function that makes it, and tells one that marks', () => {
        const found = writers(planted);
        expect(found.map((f) => f.at)).toEqual([
            'src/app-layer/repositories/pm/Forgetful.ts#bySql',
            'src/app-layer/repositories/pm/Forgetful.ts#careful',
            'src/app-layer/repositories/pm/Forgetful.ts#retitle',
            'src/app-layer/repositories/pm/Forgetful.ts#viaArrow',
        ]);
        expect(found.filter(marks).map((f) => f.at)).toEqual(['src/app-layer/repositories/pm/Forgetful.ts#careful']);
        expect(TEXT_COLUMN.test(found[2]!.text)).toBe(true);
    });

    it('finds the table touched and a mark made past the seam, not one in a comment', () => {
        expect(tableTouchers(planted)).toEqual(['src/lib/pm/sneaky.ts']);
        expect(markDueCallers(planted)).toEqual(['src/lib/pm/direct.ts']);
    });

    it('finds a move that leaves the passages behind', () => {
        expect(callersOf(planted, 'WorkItemRepository.moveRow').filter((f) => forgets(f, 'moveKnowledgeOf')).map((f) => f.at)).toEqual(['src/app-layer/usecases/pm/moves.ts#left']);
    });
});
