/**
 * THE PM MODULE'S CHANGE NOTICES HAVE ONE PUBLISHER AND ONE TRANSACTION DOOR
 * (Islestone; module map, F2; Islestone's owner decision 427 and its guard
 * `change-notice-write-seam`).
 *
 *   1. Only the collector (`src/lib/pm/live/collector.ts`) calls
 *      `publishChangeNotices`, so a notice is published after a commit and
 *      never after a rollback.
 *   2. In the module's code, only `src/lib/pm/db-context.ts` opens a
 *      transaction through Platform's wrappers (`runInTenantContext`,
 *      `runInTenantReadContext`, `withTenantDb`): every other PM file uses
 *      `runInPmContext` / `runInPmReadContext`, which bind the collector, so a
 *      writer's `recordNotice` always has one to record into.
 *
 *   3. Every function or method in the module's code that writes one of its
 *      noticed tables (through the Prisma delegate's `create`, `createMany`,
 *      `update`, `updateMany`, `upsert`, `delete` or `deleteMany`, or in SQL
 *      with `INSERT INTO`, `UPDATE` or `DELETE FROM` on `pm."Table"`) calls
 *      `recordNotice` in the same function, or is in `EXEMPT` with its
 *      reason; and no exemption is stale (Islestone module A2c; Islestone's
 *      rule 1 of the same guard).
 *
 * Population: the TypeScript in `src/` from git; rule 2 reads the files the
 * path rule calls PM's. Calls are found on the AST, so a comment or a string
 * naming one is not a call. The detectors prove themselves on planted sources.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { modulesOfPath } from '../helpers/module-boundaries';

const PUBLISHER = 'src/lib/pm/live/collector.ts';
const TRANSACTION_DOOR = 'src/lib/pm/db-context.ts';
const PLATFORM_WRAPPERS = new Set(['runInTenantContext', 'runInTenantReadContext', 'withTenantDb']);

interface Source {
    rel: string;
    text: string;
}

/** `file:line name` for each call of one of `names` outside `allowed`. */
function callsOutside(sources: readonly Source[], names: ReadonlySet<string>, allowed: string): string[] {
    const found: string[] = [];
    for (const src of sources) {
        if (src.rel === allowed) continue;
        const sf = ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true, src.rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression;
                const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
                if (name && names.has(name)) found.push(`${src.rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${name}`);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return found;
}

const sources: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }))
    .filter((s) => !s.rel.endsWith('.d.ts'));
const moduleSources = sources.filter((s) => modulesOfPath(s.rel).includes('PM'));

/** The Prisma delegates of the module's noticed tables, and the tables' SQL names. */
const NOTICED = {
    workItem: 'WorkItem',
    pmComment: 'PmComment',
    workItemWatcher: 'WorkItemWatcher',
    workItemLink: 'WorkItemLink',
    workItemRelation: 'WorkItemRelation',
    workItemLabel: 'WorkItemLabel',
    project: 'Project',
    customFieldValue: 'CustomFieldValue',
    savedView: 'SavedView',
    page: 'Page',
} as const;

const WRITE_VERBS = /^(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)$/;
const SQL_WRITE = new RegExp(`\\b(UPDATE|INSERT\\s+INTO|DELETE\\s+FROM)\\s+"?pm"?\\."(${Object.values(NOTICED).join('|')})"(?=[\\s(]|$)`, 'i');

/** `file#function` → why it writes a noticed table without a notice. */
const EXEMPT: Record<string, string> = {
    'src/app-layer/repositories/pm/WorkItemRepository.ts#rewriteSortKey':
        "a restore's new place for a row whose kept place a live row took (the restore's own `restoreDeletion` records an upsert notice for every row of the group in the same transaction), and the nightly rebalance's rewrite, which keeps every row's order, so no view shows anything different",
    'src/app-layer/repositories/pm/WorkItemRepository.ts#hardDelete':
        'the nightly purge of items deleted more than 30 days ago: no live view shows them, and the Deleted view reads its list again on its next notice or focus',
    'src/app-layer/repositories/pm/WorkItemRepository.ts#hardDeleteProject':
        'the nightly purge of a project deleted more than 30 days ago, after its items: no live view shows it',
    'src/app-layer/repositories/pm/WorkItemRepository.ts#tombstoneProject':
        'the same purge leaving a tombstone of a deleted project that time entries name (Islestone decision 281): no live view shows it',
    'src/app-layer/repositories/pm/PageRepository.ts#purge':
        'the nightly purge of pages deleted more than 30 days ago (A24): no live view shows them, and the Deleted list reads its tree again on its next notice or focus',
    'src/app-layer/repositories/pm/PageContentRepository.ts#store':
        "a page's content and `contentUpdatedAt` (A25): the editor's own document carries the change to everyone in it, and the `page` kind names deletes, moves and scope changes only",
    'src/app-layer/repositories/pm/WorkItemMemberRepository.ts#clearPersonValues':
        "a member's removal clearing the person values naming them (A5a), in Platform's transaction, which binds no PM collector; as for `unassignAll`, the removal's `access` notice ends the person's streams and every other view reads the items again on its next notice or focus",
    'src/app-layer/repositories/pm/WorkItemMemberRepository.ts#clearWaitingOnAll':
        "a member's removal clearing the items that wait on them (A10a), in the same transaction and for the same reason as `unassignAll`",
    'src/app-layer/repositories/pm/WorkItemMemberRepository.ts#unassignAll':
        "a member's removal, in Platform's transaction, which binds no PM collector; the removal's `access` notice ends the person's streams and every other view reads the items again on its next notice or focus",
};

type Fn = ts.FunctionLikeDeclaration;

function enclosingNamed(node: ts.Node): Fn | null {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
        if (ts.isMethodDeclaration(p) || ts.isFunctionDeclaration(p)) return p;
        if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent && (ts.isVariableDeclaration(p.parent) || ts.isPropertyAssignment(p.parent))) return p;
    }
    return null;
}

function nameOf(fn: Fn, sf: ts.SourceFile): string {
    if ((ts.isMethodDeclaration(fn) || ts.isFunctionDeclaration(fn)) && fn.name) return fn.name.getText(sf);
    const parent = fn.parent;
    if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent))) return parent.name.getText(sf);
    return '<anonymous>';
}

/** `file#function` → the noticed writes it makes, for every writer of a noticed table. */
function writers(srcs: readonly Source[]): Map<string, { writes: string[]; records: boolean }> {
    const out = new Map<string, { writes: string[]; records: boolean }>();
    for (const src of srcs) {
        const sf = ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            let write: string | null = null;
            if (
                ts.isCallExpression(node) &&
                ts.isPropertyAccessExpression(node.expression) &&
                WRITE_VERBS.test(node.expression.name.text) &&
                ts.isPropertyAccessExpression(node.expression.expression) &&
                Object.hasOwn(NOTICED, node.expression.expression.name.text)
            ) {
                write = `${node.expression.expression.name.text}.${node.expression.name.text}`;
            } else if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node) || ts.isStringLiteral(node)) {
                const m = SQL_WRITE.exec(node.getText(sf));
                if (m) write = `${m[1]!.toUpperCase().replace(/\s+/g, ' ')} pm."${m[2]}"`;
            }
            if (write) {
                const fn = enclosingNamed(node);
                const key = `${src.rel}#${fn ? nameOf(fn, sf) : '<top level>'}`;
                const entry = out.get(key) ?? { writes: [], records: fn ? /\brecordNotice\(/.test(fn.getText(sf)) : false };
                if (!entry.writes.includes(write)) entry.writes.push(write);
                out.set(key, entry);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return out;
}

const unnoticed = (srcs: readonly Source[], exempt: Record<string, string>) =>
    [...writers(srcs)].filter(([key, w]) => !w.records && !(key in exempt)).map(([key, w]) => `${key}: ${w.writes.join(', ')}`).sort();
const staleExemptions = (srcs: readonly Source[], exempt: Record<string, string>) => {
    const found = writers(srcs);
    return Object.keys(exempt).filter((key) => !found.has(key) || found.get(key)!.records).sort();
};

describe("the PM module's change-notice seams, in this repository", () => {
    it('reads the sources (the populations are not empty)', () => {
        expect(moduleSources.map((s) => s.rel)).toEqual(expect.arrayContaining([PUBLISHER, TRANSACTION_DOOR]));
    });

    it('only the collector publishes', () => {
        expect(callsOutside(sources, new Set(['publishChangeNotices']), PUBLISHER)).toEqual([]);
    });

    it("the module's transactions go through its own wrappers", () => {
        expect(callsOutside(moduleSources, PLATFORM_WRAPPERS, TRANSACTION_DOOR)).toEqual([]);
    });

    it('every writer of a noticed table records its notice, or is exempt with a reason', () => {
        expect(unnoticed(moduleSources, EXEMPT)).toEqual([]);
    });

    it('every exemption still names a writer that records nothing', () => {
        expect(staleExemptions(moduleSources, EXEMPT)).toEqual([]);
        for (const reason of Object.values(EXEMPT)) expect(reason.length).toBeGreaterThan(40);
    });

    it('finds the writers it guards (the population is not empty)', () => {
        const found = writers(moduleSources);
        expect(found.size).toBeGreaterThan(20);
        expect(found.get('src/app-layer/repositories/pm/WorkItemRepository.ts#updateVersioned')?.records).toBe(true);
        expect(found.get('src/app-layer/repositories/pm/WorkItemCollabRepository.ts#create')?.records).toBe(true);
    });
});

describe('the detectors (planted sources)', () => {
    it('finds a second publisher and a direct transaction, and admits the doors and a comment', () => {
        const planted: Source[] = [
            { rel: PUBLISHER, text: 'await publishChangeNotices(t, n);' },
            { rel: TRANSACTION_DOOR, text: 'return runInTenantContext(ctx, cb);' },
            { rel: 'src/app-layer/usecases/pm/work-item.ts', text: 'await runInTenantContext(ctx, (db) => db.x());\n// publishChangeNotices(t, n)' },
            { rel: 'src/app-layer/usecases/pm/notify.ts', text: 'void live.publishChangeNotices(t, n);' },
        ];
        expect(callsOutside(planted, new Set(['publishChangeNotices']), PUBLISHER)).toEqual(['src/app-layer/usecases/pm/notify.ts:1 publishChangeNotices']);
        expect(callsOutside(planted, PLATFORM_WRAPPERS, TRANSACTION_DOOR)).toEqual(['src/app-layer/usecases/pm/work-item.ts:1 runInTenantContext']);
    });

    it('finds a writer that records nothing, by delegate and by SQL, and a stale exemption', () => {
        const planted: Source[] = [
            {
                rel: 'src/app-layer/repositories/pm/Planted.ts',
                text: [
                    'export class Planted {',
                    '    static async quiet(db) { return db.workItem.updateMany({ where: {}, data: {} }); }',
                    '    static async loud(db) { const r = await db.pmComment.create({ data: {} }); recordNotice(db, t, n); return r; }',
                    '    static async raw(db) { return db.$executeRaw`UPDATE pm."WorkItemLink" SET "title" = NULL`; }',
                    '    static async other(db) { return db.team.update({ where: {}, data: {} }); }',
                    '}',
                ].join('\n'),
            },
        ];
        expect(unnoticed(planted, {})).toEqual([
            'src/app-layer/repositories/pm/Planted.ts#quiet: workItem.updateMany',
            'src/app-layer/repositories/pm/Planted.ts#raw: UPDATE pm."WorkItemLink"',
        ]);
        expect(staleExemptions(planted, { 'src/app-layer/repositories/pm/Planted.ts#loud': 'x'.repeat(50), 'src/app-layer/repositories/pm/Gone.ts#gone': 'x'.repeat(50) })).toEqual([
            'src/app-layer/repositories/pm/Gone.ts#gone',
            'src/app-layer/repositories/pm/Planted.ts#loud',
        ]);
    });
});
