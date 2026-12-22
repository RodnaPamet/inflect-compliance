/**
 * EVERY STATE PATH INTO DONE ASKS THE ITEM'S REVIEW FIRST (Islestone module
 * A13b; Islestone's guard `review-done-paths`, its ADR 0009 section 14 and
 * owner decision 149, same licensor): a type may require its review to finish
 * before Done.
 *
 * A function under `src/app-layer/usecases/pm/` that applies
 * `stateTransitionEffects` must also call `assertReviewAllowsDone` (or, for a
 * state's delete, which moves every item of the state,
 * `assertReviewAllowsDoneInState`) in the same function, so before its write
 * in the same transaction. The two create paths apply the effects to a new
 * item and are covered by `copyTypeReviewDefaultsInTx`, which refuses a create
 * into Done that the defaults it copies would hold. A path that only ever
 * cancels is never held and is named in `CANCEL_ONLY` with its reason. The
 * paths found are pinned, so a new one is a reviewed change.
 *
 * Population: the module's usecase files from git; the detector proves itself
 * against planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const DIR = 'src/app-layer/usecases/pm';
const ASKS = /^(assertReviewAllowsDone|assertReviewAllowsDoneInState|copyTypeReviewDefaultsInTx)$/;

/** Paths whose only move is into CANCELLED, which the check never holds. */
const CANCEL_ONLY: Readonly<Record<string, string>> = {
    [`${DIR}/work-item-relations.ts#markDuplicateCancelled`]: 'marking a duplicate cancels the item: it never moves into Done',
};

interface Source {
    rel: string;
    text: string;
}
interface StatePath {
    at: string;
    asks: boolean;
}

function enclosing(node: ts.Node): ts.FunctionDeclaration | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if (ts.isFunctionDeclaration(n) && n.name) return n;
    return null;
}

/** A CALL of one of the checks in the function, not a mention in a comment. */
function asksReview(fn: ts.FunctionDeclaration, sf: ts.SourceFile): boolean {
    let found = false;
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ASKS.test(node.expression.getText(sf))) found = true;
        if (!found) ts.forEachChild(node, visit);
    };
    visit(fn);
    return found;
}

/** Every function that applies `stateTransitionEffects`, and whether it asks the Done check. */
function statePaths(sources: readonly Source[]): StatePath[] {
    const out = new Map<string, StatePath>();
    for (const { rel, text } of sources) {
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && /\bstateTransitionEffects$/.test(node.expression.getText(sf))) {
                const fn = enclosing(node);
                const at = `${rel}#${fn?.name!.text ?? '<top level>'}`;
                out.set(at, { at, asks: fn !== null && asksReview(fn, sf) });
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
}

const all = statePaths(repoFiles({ under: DIR, extensions: ['.ts'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') })));
const paths = all.filter((p) => !(p.at in CANCEL_ONLY));

describe('every state path into Done asks the review first', () => {
    it('finds the state paths (the population is real)', () => {
        expect(paths.map((p) => p.at)).toEqual([
            `${DIR}/work-item-answer.ts#markWorkItemAnswer`,
            `${DIR}/work-item-bulk.ts#bulkSetWorkItemState`,
            `${DIR}/work-item-moves.ts#moveWorkItemOnBoard`,
            `${DIR}/work-item.ts#createWorkItemInTx`,
            `${DIR}/work-item.ts#insertTemplateItemInTx`,
            `${DIR}/work-item.ts#setWorkItemState`,
            `${DIR}/workflow-state.ts#moveItemsBetweenStates`,
        ]);
    });

    it('every one asks the Done check in the same function', () => {
        expect(paths.filter((p) => !p.asks).map((p) => p.at)).toEqual([]);
    });

    it('every cancel-only path still exists (no stale entry)', () => {
        expect(Object.keys(CANCEL_ONLY).filter((at) => !all.some((p) => p.at === at))).toEqual([]);
    });
});

describe('the detector, against planted sources', () => {
    const planted = statePaths([
        {
            rel: 'states.ts',
            text: [
                'export async function forgetful(db, ctx, item, from, to) {',
                '    // assertReviewAllowsDone(db) is only mentioned here.',
                '    await WorkItemRepository.updateVersioned(db, ctx, v, item.id, 1, { ...stateTransitionEffects(from.category, to.category, item) });',
                '}',
                'export async function careful(db, ctx, item, from, to) {',
                '    await assertReviewAllowsDone(db, ctx, [{ item, fromCategory: from.category, toCategory: to.category }]);',
                '    const effects = stateTransitionEffects(from.category, to.category, item);',
                '}',
            ].join('\n'),
        },
    ]);

    it('flags a state path that forgets the check, a comment being no call', () => {
        expect(planted).toEqual([
            { at: 'states.ts#careful', asks: true },
            { at: 'states.ts#forgetful', asks: false },
        ]);
    });
});
