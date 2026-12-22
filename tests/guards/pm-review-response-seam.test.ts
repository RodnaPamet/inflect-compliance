/**
 * ONLY PEOPLE REVIEW, THROUGH ONE SEAM (Islestone module A13a; Islestone's
 * guard `review-response-seam`, its ADR 0009 section 10 and owner decisions
 * 158 and 162, same licensor).
 *
 *   1. Only `src/app-layer/repositories/pm/ReviewRepository.ts` reaches the
 *      reviewer table: no other file under `src/` names it in SQL or uses its
 *      Prisma delegate.
 *   2. In that repository a reviewer's `outcome` is written by one method,
 *      `recordResponse`: no other write's `data` names `outcome`.
 *   3. `recordResponse` is called by one function, `respondToReviewStep`
 *      (`usecases/pm/work-item-review.ts`), which refuses a caller who is not
 *      a signed-in person (`isPersonContext`), who is not the named reviewer
 *      and who is the item's assignee. So no job, automation, import or agent
 *      path can stamp a response.
 *
 * Population: the files under `src/` from git; the detectors prove themselves
 * against planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const SEAM = 'src/app-layer/repositories/pm/ReviewRepository.ts';
const USECASE = 'src/app-layer/usecases/pm/work-item-review.ts';

interface Source {
    rel: string;
    text: string;
}

/** Files other than the seam that reach the reviewer table. */
const tableTouchers = (sources: readonly Source[]): string[] =>
    sources.filter(({ rel, text }) => rel !== SEAM && (/"WorkItemReviewer"/.test(text) || /\.workItemReviewer\b/.test(text))).map((s) => s.rel);

function enclosingFunction(node: ts.Node): string | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
    }
    return null;
}

/**
 * The methods of the seam whose write `data` names `outcome`: an object
 * literal with an `outcome` key, or a parameter passed as `data` whose
 * declared type names one.
 */
function outcomeWriters(text: string): string[] {
    const sf = ts.createSourceFile(SEAM, text, ts.ScriptTarget.Latest, true);
    const out = new Set<string>();
    const methodOf = (node: ts.Node): ts.MethodDeclaration | null => {
        for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if (ts.isMethodDeclaration(n)) return n;
        return null;
    };
    const paramNamesOutcome = (m: ts.MethodDeclaration, name: string) => {
        const p = m.parameters.find((x) => x.name.getText(sf) === name);
        return Boolean(p?.type && /\boutcome\b/.test(p.type.getText(sf)));
    };
    const visit = (node: ts.Node) => {
        const m = methodOf(node);
        if (m && ts.isPropertyAssignment(node) && node.name.getText(sf) === 'data') {
            const init = node.initializer;
            const literalNames =
                ts.isObjectLiteralExpression(init) &&
                init.properties.some((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText(sf) === 'outcome');
            if (literalNames || (ts.isIdentifier(init) && paramNamesOutcome(m, init.text))) out.add(m.name.getText(sf));
        }
        if (m && ts.isShorthandPropertyAssignment(node) && node.name.getText(sf) === 'data' && paramNamesOutcome(m, 'data')) out.add(m.name.getText(sf));
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return [...out].sort();
}

/** `file#function` of every call of `recordResponse` outside the seam. */
function recordResponseCallers(sources: readonly Source[]): string[] {
    const out: string[] = [];
    for (const { rel, text } of sources) {
        if (rel === SEAM || !text.includes('recordResponse')) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && /\brecordResponse$/.test(node.expression.getText(sf))) out.push(`${rel}#${enclosingFunction(node) ?? '<top level>'}`);
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return out.sort();
}

const sources: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));
const textOf = (rel: string) => sources.find((s) => s.rel === rel)!.text;

describe('review responses: one seam', () => {
    it('only ReviewRepository reaches the reviewer table', () => {
        expect(sources.map((s) => s.rel)).toContain(SEAM);
        expect(tableTouchers(sources)).toEqual([]);
    });

    it("only recordResponse writes a reviewer's outcome", () => {
        expect(outcomeWriters(textOf(SEAM))).toEqual(['recordResponse']);
    });

    it('only respondToReviewStep records a response, as a person and the named reviewer', () => {
        expect(recordResponseCallers(sources)).toEqual([`${USECASE}#respondToReviewStep`]);
        const sf = ts.createSourceFile(USECASE, textOf(USECASE), ts.ScriptTarget.Latest, true);
        const fn = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'respondToReviewStep')!;
        const body = fn.getText(sf);
        const recorded = body.indexOf('ReviewRepository.recordResponse(');
        for (const check of [/if \(!isPersonContext\(ctx\)\)/, /r\.userId === ctx\.userId/, /isOwnWork\(ctx\.userId, item\)/]) {
            const asked = body.search(check);
            expect(asked).toBeGreaterThan(-1);
            expect(asked).toBeLessThan(recorded);
        }
    });
});

describe('the detectors, against planted sources', () => {
    const seam = [
        'export class ReviewRepository {',
        '    static async recordResponse(db, ctx, id, previous, data: { outcome: string }) {',
        '        return db.workItemReviewer.updateMany({ where: { id, outcome: previous }, data });',
        '    }',
        '    static async withdraw(db, ctx, ids) {',
        '        return db.workItemReviewer.updateMany({ where: { id: { in: ids }, outcome: null }, data: { withdrawnAt: new Date() } });',
        '    }',
        '    static async stamp(db, ctx, id) {',
        "        return db.workItemReviewer.update({ where: { id }, data: { outcome: 'SIGNED_OFF' } });",
        '    }',
        '}',
    ].join('\n');
    const planted: Source[] = [
        { rel: SEAM, text: seam },
        { rel: 'src/app-layer/jobs/robot.ts', text: 'export async function nightly(db, ctx) {\n    await ReviewRepository.recordResponse(db, ctx, "r", null, { outcome: "SIGNED_OFF" });\n}\n' },
        { rel: 'src/app-layer/usecases/sneaky.ts', text: 'export const q = Prisma.sql`UPDATE pm."WorkItemReviewer" SET "outcome" = \'RETURNED\'`;\n' },
    ];

    it('flags a second outcome writer in the seam, and passes the where clauses', () => {
        expect(outcomeWriters(seam)).toEqual(['recordResponse', 'stamp']);
    });

    it('flags a caller of recordResponse other than the respond usecase', () => {
        expect(recordResponseCallers(planted)).toEqual(['src/app-layer/jobs/robot.ts#nightly']);
    });

    it('flags SQL against the table outside the seam', () => {
        expect(tableTouchers(planted)).toEqual(['src/app-layer/usecases/sneaky.ts']);
    });
});
