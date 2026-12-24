/**
 * EVERY CREATE PATH COPIES THE TYPE'S DEFAULT REVIEW STEPS (Islestone module
 * A13b; Islestone's guard `review-defaults-copy-paths`, its ADR 0009 section
 * 15 and owner decision 159, same licensor): the dialog and the API, template
 * sub-items, a project template's starter items, an accepted request and a
 * repeat's copies.
 *
 * Every function under `src/app-layer/usecases/pm/` that writes a new work
 * item (`WorkItemRepository.create`) must call `copyTypeReviewDefaultsInTx` in
 * the same function, so in the create's transaction. The writers found are
 * pinned: the two in-transaction cores every create path shares, so a new
 * writer is a reviewed change.
 *
 * Population: the module's usecase files from git; the detector proves itself
 * against planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const DIR = 'src/app-layer/usecases/pm';

interface Source {
    rel: string;
    text: string;
}
interface Writer {
    at: string;
    copies: boolean;
}

function enclosing(node: ts.Node): ts.FunctionDeclaration | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if (ts.isFunctionDeclaration(n) && n.name) return n;
    return null;
}

function calls(fn: ts.Node, sf: ts.SourceFile, name: string): boolean {
    let found = false;
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(sf) === name) found = true;
        if (!found) ts.forEachChild(node, visit);
    };
    visit(fn);
    return found;
}

/** Every function that creates a work item, and whether it copies the type's defaults. */
function itemWriters(sources: readonly Source[]): Writer[] {
    const out = new Map<string, Writer>();
    for (const { rel, text } of sources) {
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && node.expression.getText(sf) === 'WorkItemRepository.create') {
                const fn = enclosing(node);
                const at = `${rel}#${fn?.name!.text ?? '<top level>'}`;
                out.set(at, { at, copies: fn !== null && calls(fn, sf, 'copyTypeReviewDefaultsInTx') });
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
}

const writers = itemWriters(repoFiles({ under: DIR, extensions: ['.ts'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') })));

describe("every create copies the type's default review steps", () => {
    it('finds the item writers (the population is real)', () => {
        expect(writers.map((w) => w.at)).toEqual([`${DIR}/work-item.ts#createWorkItemInTx`, `${DIR}/work-item.ts#insertTemplateItemInTx`]);
    });

    it('every one copies in the same function', () => {
        expect(writers.filter((w) => !w.copies).map((w) => w.at)).toEqual([]);
    });
});

describe('the detector, against planted sources', () => {
    const planted = itemWriters([
        {
            rel: 'creates.ts',
            text: [
                'export async function forgetful(db, ctx, data) {',
                '    // copyTypeReviewDefaultsInTx(db) is only mentioned here.',
                '    return WorkItemRepository.create(db, ctx, data);',
                '}',
                'export async function careful(db, ctx, data) {',
                '    const row = await WorkItemRepository.create(db, ctx, data);',
                '    await copyTypeReviewDefaultsInTx(db, ctx, { ...row, key: "K-1" });',
                '}',
            ].join('\n'),
        },
    ]);

    it('flags a create that forgets the defaults, a comment being no call', () => {
        expect(planted).toEqual([
            { at: 'creates.ts#careful', copies: true },
            { at: 'creates.ts#forgetful', copies: false },
        ]);
    });
});
