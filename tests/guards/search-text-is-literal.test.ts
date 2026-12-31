/**
 * What a person types into a search is searched for as typed (#6918).
 *
 * Prisma writes `contains` and an insensitive `equals` as `LIKE` and `ILIKE`, and leaves the
 * `%`, `_` and `\` of the text as they are. So "100%" also found "1000 done", and an equality
 * that decides whether a name is taken refused "Order_1" beside "Order 1". Every such
 * condition of the sources takes its text through `escapeLike` (`src/lib/search/like.ts`),
 * or is given a text that stands in the code.
 *
 * `startsWith` and `endsWith` are such patterns too. Most hold a prefix or a suffix of the
 * sources' own, with an id in it: those pass, and any other text goes through `escapeLike`
 * (a clean scan of `acme/pay_api` closed the findings of `acme/pay-api`). The behaviour is in `tests/integration/search-text-is-literal.test.ts`.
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

const A_CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const AN_ID = /^id$|Id$/;

/** A prefix or a suffix of the sources' own: constants, ids and a year, or a function that puts one together from them. */
function isOwn(node: ts.Expression, made: ReadonlyMap<string, ts.Expression>): boolean {
    const value = bare(node);
    if (isLiteral(value, made)) return true;
    if (ts.isTemplateExpression(value)) return value.templateSpans.every((s) => isOwn(s.expression, made));
    if (ts.isPropertyAccessExpression(value)) return AN_ID.test(value.name.text);
    if (ts.isElementAccessExpression(value)) return ts.isIdentifier(value.expression) && A_CONSTANT.test(value.expression.text);
    if (ts.isCallExpression(value)) return ts.isIdentifier(value.expression) && /Prefix$/.test(value.expression.text) && value.arguments.every((a) => isOwn(a, made));
    if (!ts.isIdentifier(value)) return false;
    if (A_CONSTANT.test(value.text) || AN_ID.test(value.text)) return true;
    const from = made.get(value.text);
    return from !== undefined && isOwn(from, made);
}

/** Prefixes of the sources' own that the reader above cannot see through, with what they hold. */
const OWN_ALL_THE_SAME: Readonly<Record<string, string>> = {
    'src/app-layer/repositories/IncidentRepository.ts startsWith: prefix': '`INC-2026-`',
    'src/app-layer/usecases/assistant-chats.ts startsWith': 'no condition: what a chat begins with',
    'src/app-layer/usecases/erp/filing/register.ts startsWith: String(year)': 'a year',
    'src/app-layer/usecases/erp/hr/shifts.ts startsWith': 'a month or a year',
    'src/app-layer/usecases/erp/saft/period.ts startsWith: `${label}-`': 'a year',
    'src/app-layer/usecases/integration-passport.ts startsWith: p': 'the prefix of a connection’s tools, with its id',
    'src/app-layer/usecases/integrations.ts startsWith: `${connection.provider}.`': 'a provider of the registry',
    'src/app-layer/usecases/vendor-doc-extraction.ts startsWith: `${p}:`': 'ids of documents',
};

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
                const end = name === 'startsWith' || name === 'endsWith';
                if (name !== 'contains' && !end && !(name === 'equals' && insensitive)) continue;
                const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null;
                if (value === null) continue;
                found.push({
                    line: file.getLineAndCharacterOfPosition(p.getStart(file)).line + 1,
                    text: p.getText(file),
                    literal: end ? isOwn(value, made) : isLiteral(value, made),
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
    expect(judge('({ ref: { startsWith: PREFIX }, at: { startsWith: `${ORIGIN}:${system.id}:` }, by: { endsWith: `@${agentId}` } })')).toEqual([true, true, true]);
    expect(judge('({ ref: { startsWith: `${target}@` }, name: { startsWith: start } })')).toEqual([false, false]);
    expect(judge('({ ref: { startsWith: `${escapeLike(target)}@` } })')).toEqual([true]);
});

it('takes every searched text as typed', () => {
    const conditions = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).flatMap((path) => {
        const code = fs.readFileSync(path, 'utf8');
        if (!/\b(?:contains|startsWith|endsWith)\b|insensitive/.test(code)) return [];
        return conditionsOf(code).map((c) => ({ ...c, where: `${repoRelative(path)}:${c.line} ${c.text}`, named: `${repoRelative(path)} ${c.text}` }));
    });
    // The denominator: a reader that finds nothing would pass.
    expect(conditions.length).toBeGreaterThan(80);
    expect(conditions.filter((c) => !c.literal && !(c.named in OWN_ALL_THE_SAME)).map((c) => c.where)).toEqual([]);
    const unseen = new Set(conditions.filter((c) => !c.literal).map((c) => c.named));
    expect(Object.keys(OWN_ALL_THE_SAME).filter((name) => !unseen.has(name))).toEqual([]);
});
