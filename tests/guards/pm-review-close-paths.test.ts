/**
 * EVERY STATE PATH INTO A CLOSED CATEGORY, AND EVERY DELETE, ENDS AN OPEN
 * REVIEW ROUND (Islestone module A13a; Islestone's guard
 * `review-close-paths`, its ADR 0009 section 14 and owner decision 149, same
 * licensor).
 *
 * A function under `src/app-layer/usecases/pm/` that applies
 * `stateTransitionEffects` to an existing item, or soft-deletes items, must
 * also call `endOpenRoundsOnClose` (or, for a state's delete, which moves
 * every item of the state, `endOpenRoundsInState`) in the same function, so in
 * the same transaction. The create paths apply the effects to a new item,
 * which has no round, and are named here. The paths found are pinned, so a new
 * one is a reviewed change.
 *
 * Population: the module's usecase files from git; the detector proves itself
 * against planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const DIR = 'src/app-layer/usecases/pm';

/** Paths that apply the effects to an item being created: no round can be open. */
const CREATE_PATHS: ReadonlySet<string> = new Set([`${DIR}/work-item.ts#createWorkItemInTx`, `${DIR}/work-item.ts#insertTemplateItemInTx`]);

interface Source {
    rel: string;
    text: string;
}
interface ClosePath {
    at: string;
    ends: boolean;
}

function enclosing(node: ts.Node): ts.FunctionDeclaration | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if (ts.isFunctionDeclaration(n) && n.name) return n;
    return null;
}

/** Every function that applies `stateTransitionEffects` or soft-deletes items, and whether it ends open rounds. */
function closePaths(sources: readonly Source[]): ClosePath[] {
    const out = new Map<string, ClosePath>();
    for (const { rel, text } of sources) {
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression.getText(sf);
                if (/\bstateTransitionEffects$/.test(callee) || callee === 'WorkItemRepository.softDelete') {
                    const fn = enclosing(node);
                    const at = `${rel}#${fn?.name!.text ?? '<top level>'}`;
                    out.set(at, { at, ends: fn !== null && callsEnd(fn, sf) });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** A CALL of one of the two enders in the function, not a mention in a comment. */
function callsEnd(fn: ts.FunctionDeclaration, sf: ts.SourceFile): boolean {
    let found = false;
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && /^endOpenRounds(OnClose|InState)$/.test(node.expression.getText(sf))) found = true;
        if (!found) ts.forEachChild(node, visit);
    };
    visit(fn);
    return found;
}

const all = closePaths(repoFiles({ under: DIR, extensions: ['.ts'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') })));
const paths = all.filter((p) => !CREATE_PATHS.has(p.at));

describe('review rounds end on every close', () => {
    it('finds the state paths and the deletes (the population is real)', () => {
        expect(paths.map((p) => p.at)).toEqual([
            `${DIR}/work-item-answer.ts#markWorkItemAnswer`,
            `${DIR}/work-item-bulk.ts#bulkDeleteWorkItems`,
            `${DIR}/work-item-bulk.ts#bulkSetWorkItemState`,
            `${DIR}/work-item-moves.ts#moveWorkItemOnBoard`,
            `${DIR}/work-item-relations.ts#markDuplicateCancelled`,
            `${DIR}/work-item.ts#setWorkItemState`,
            `${DIR}/work-item.ts#softDeleteImportedItemsInTx`,
            `${DIR}/work-item.ts#softDeleteSubtrees`,
            `${DIR}/workflow-state.ts#moveItemsBetweenStates`,
        ]);
    });

    it('every one ends an open round in the same function', () => {
        expect(paths.filter((p) => !p.ends).map((p) => p.at)).toEqual([]);
    });

    it('every named create path still exists', () => {
        expect([...CREATE_PATHS].filter((at) => !all.some((p) => p.at === at))).toEqual([]);
    });
});

describe('the detector, against planted sources', () => {
    const planted = closePaths([
        {
            rel: 'states.ts',
            text: [
                'export async function forgetful(db, ctx, item, to) {',
                '    // endOpenRoundsOnClose(db) is only mentioned here.',
                '    await WorkItemRepository.updateVersioned(db, ctx, v, item.id, 1, { ...stateTransitionEffects(item.stateCategory, to.category, item) });',
                '}',
                'export async function careful(db, ctx, item, to) {',
                '    const effects = stateTransitionEffects(item.stateCategory, to.category, item);',
                "    if (isClosedCategory(to.category)) await endOpenRoundsOnClose(db, ctx, [item.id], 'ITEM_CLOSED');",
                '}',
                'export async function bin(db, ctx, ids) {',
                '    await WorkItemRepository.softDelete(db, ctx, ids, "d", new Date());',
                '}',
            ].join('\n'),
        },
    ]);

    it('flags a state path and a delete that forget the open round, a comment being no call', () => {
        expect(planted.filter((p) => !p.ends).map((p) => p.at)).toEqual(['states.ts#bin', 'states.ts#forgetful']);
        expect(planted.find((p) => p.at.endsWith('#careful'))?.ends).toBe(true);
    });
});
