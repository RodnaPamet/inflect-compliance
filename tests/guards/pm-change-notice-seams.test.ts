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
 * A1 and A2 add the third rule with the first noticed tables: every
 * repository writer of one records a notice.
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
});
