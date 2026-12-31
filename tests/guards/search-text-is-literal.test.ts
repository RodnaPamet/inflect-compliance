/**
 * What a person types into a search is searched for as typed (#6918).
 *
 * Prisma writes `contains` and an insensitive `equals` as `LIKE` and `ILIKE`, and leaves the
 * `%`, `_` and `\` of the text as they are. So "100%" also found "1000 done", and an equality
 * that decides whether a name is taken refused "Order_1" beside "Order 1". Every such
 * condition of the sources takes its text through `escapeLike` (`src/lib/search/like.ts`),
 * or is given a text that stands in the code.
 *
 * `startsWith` and `endsWith` are left out: what the sources give them is a prefix or a suffix
 * of their own. The behaviour is in `tests/integration/search-text-is-literal.test.ts`.
 */
import * as fs from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const nameOf = (p: ts.ObjectLiteralElementLike) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null);

/** `'text' as const`, `(x)`: what stands inside. */
function bare(node: ts.Expression): ts.Expression {
    return ts.isAsExpression(node) || ts.isParenthesizedExpression(node) ? bare(node.expression) : node;
}

/** A text that stands in the code, or one that went through `escapeLike`, here or where the variable is made. */
function isLiteral(node: ts.Expression, made: ReadonlyMap<string, ts.Expression>): boolean {
    const value = bare(node);
    if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return true;
    if (ts.isCallExpression(value)) return ts.isIdentifier(value.expression) && value.expression.text === 'escapeLike';
    if (!ts.isIdentifier(value)) return false;
    const from = made.get(value.text);
    return from !== undefined && isLiteral(from, made);
}

/** Line and text of every pattern condition, and whether its text is taken as typed. */
function conditionsOf(code: string): Array<{ line: number; text: string; literal: boolean }> {
    const file = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
    const made = new Map<string, ts.Expression>();
    const found: Array<{ line: number; text: string; literal: boolean }> = [];
    const collect = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) made.set(node.name.text, node.initializer);
        ts.forEachChild(node, collect);
    };
    collect(file);
    const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
            const mode = node.properties.find((p) => nameOf(p) === 'mode');
            const insensitive = mode !== undefined && /insensitive/.test(mode.getText(file));
            for (const p of node.properties) {
                const name = nameOf(p);
                if (name !== 'contains' && !(name === 'equals' && insensitive)) continue;
                const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null;
                if (value === null) continue;
                found.push({
                    line: file.getLineAndCharacterOfPosition(p.getStart(file)).line + 1,
                    text: p.getText(file),
                    literal: isLiteral(value, made),
                });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
}

it('knows a text as typed from a pattern', () => {
    const judge = (code: string) => conditionsOf(code).map((c) => c.literal);
    expect(judge("({ name: { contains: q, mode: 'insensitive' } })")).toEqual([false]);
    expect(judge("({ name: { contains: escapeLike(q) } })")).toEqual([true]);
    expect(judge("const contains = q.trim(); const w = { name: { contains, mode: 'insensitive' } };")).toEqual([false]);
    expect(judge("const contains = escapeLike(q); const w = { name: { contains } };")).toEqual([true]);
    expect(judge("({ name: { equals: name, mode: 'insensitive' as const } })")).toEqual([false]);
    // Without the mode it is `=`, and an insensitive `in` compares lowered texts.
    expect(judge("({ name: { equals: name }, email: { in: emails, mode: 'insensitive' } })")).toEqual([]);
    expect(judge("({ title: { contains: 'continuit' } })")).toEqual([true]);
});

it('takes every searched text as typed', () => {
    const conditions = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).flatMap((path) => {
        const code = fs.readFileSync(path, 'utf8');
        if (!/\bcontains\b|insensitive/.test(code)) return [];
        return conditionsOf(code).map((c) => ({ ...c, where: `${repoRelative(path)}:${c.line} ${c.text}` }));
    });
    // The denominator: a reader that finds nothing would pass.
    expect(conditions.length).toBeGreaterThan(80);
    expect(conditions.filter((c) => !c.literal).map((c) => c.where)).toEqual([]);
});
