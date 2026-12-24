/**
 * A PM page's versions have one writer each way (Islestone module A27a;
 * Islestone's `tests/guards/page-version-write-seam.test.ts`, sub-phase 4.1e,
 * same licensor; its owner decisions 348 and 349):
 *
 *   1. Only `PageVersionRepository` names `PageVersion` in SQL or uses its
 *      Prisma delegate under `src/`.
 *   2. Its `insert` is called by one function, `writePlannedVersions`
 *      (`src/app-layer/usecases/pm/page-version-store.ts`), which only the two
 *      store paths call, a text page's (`storePageContent`) and a canvas's
 *      (`storeCanvasContent`, A30b), in the store's own transaction: a save and a
 *      restore reach it only through the collaboration server's private port,
 *      so a version holds what the live document held.
 *   3. Its `deleteAutomatic` is called by the compaction alone; the trigger
 *      `page_version_write_once` refuses every other delete but a cascade's.
 *
 * The population comes from git; the detectors prove themselves on planted
 * sources.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const SEAM = 'src/app-layer/repositories/pm/PageVersionRepository.ts';
const WRITER = 'src/app-layer/usecases/pm/page-version-store.ts';

interface Source {
    rel: string;
    text: string;
}

/** Files that reach the table, other than the repository. */
function tableTouchers(sources: readonly Source[]): string[] {
    return sources.filter((s) => s.rel !== SEAM && (/"PageVersion"/.test(s.text) || /\.pageVersion\b/.test(s.text))).map((s) => s.rel);
}

function enclosingFunction(node: ts.Node): string {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
    }
    return '<top level>';
}

/** `file#function` of every call of `callee`, outside the repository. */
function callersOf(sources: readonly Source[], callee: string): string[] {
    const out: string[] = [];
    for (const { rel, text } of sources) {
        if (rel === SEAM || !text.includes(callee.split('.')[0]!)) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && node.expression.getText(sf) === callee) out.push(`${rel}#${enclosingFunction(node)}`);
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return out.sort();
}

const SOURCES: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));

describe("a page's versions: one writer each way", () => {
    it('only the repository reaches the table', () => {
        expect(SOURCES.some((s) => s.rel === SEAM)).toBe(true);
        expect(tableTouchers(SOURCES)).toEqual([]);
    });

    it('only the store paths insert a version', () => {
        expect(callersOf(SOURCES, 'PageVersionRepository.insert')).toEqual([`${WRITER}#writePlannedVersions`]);
        expect(callersOf(SOURCES, 'writePlannedVersions')).toEqual([
            'src/app-layer/usecases/pm/canvas-content-store.ts#storeCanvasContent',
            'src/app-layer/usecases/pm/page-content-store.ts#storePageContent',
        ]);
    });

    it('only the compaction deletes one', () => {
        expect(callersOf(SOURCES, 'PageVersionRepository.deleteAutomatic')).toEqual(['src/app-layer/usecases/pm/page-version-compaction.ts#compactWorkspacePageVersions']);
    });
});

describe('the detectors, on planted sources', () => {
    const planted: Source[] = [
        { rel: SEAM, text: 'export class PageVersionRepository { static async insert(db) { return db.pageVersion.create({}); } }' },
        { rel: 'src/app-layer/usecases/pm/page-version.ts', text: 'export async function saveFast(db) { await PageVersionRepository.insert(db, {}, "p", 0, []); }' },
        { rel: 'src/app-layer/jobs/sweep.ts', text: 'export async function wipe(db) { await PageVersionRepository.deleteAutomatic(db, {}, "p", []); }' },
        { rel: 'src/app-layer/usecases/pm/import.ts', text: 'export async function importPages(db) { await writePlannedVersions(db, {}, {}); }' },
        { rel: 'src/app/api/sneaky/route.ts', text: 'export const q = Prisma.sql`DELETE FROM "pm"."PageVersion"`;' },
    ];

    it('flags SQL elsewhere, a second inserter and a second deleter', () => {
        expect(tableTouchers(planted)).toEqual(['src/app/api/sneaky/route.ts']);
        expect(callersOf(planted, 'PageVersionRepository.insert')).toEqual(['src/app-layer/usecases/pm/page-version.ts#saveFast']);
        expect(callersOf(planted, 'PageVersionRepository.deleteAutomatic')).toEqual(['src/app-layer/jobs/sweep.ts#wipe']);
        expect(callersOf(planted, 'writePlannedVersions')).toEqual(['src/app-layer/usecases/pm/import.ts#importPages']);
    });
});
