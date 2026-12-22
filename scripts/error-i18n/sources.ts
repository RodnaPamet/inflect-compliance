/**
 * Every error sentence the server can send a person (#5996).
 *
 * Walks the source for the error factories and classes in
 * `src/lib/errors/types.ts`, and for the `error` of a body a route answers
 * itself through `jsonResponse`, and collects each sentence:
 *
 *   - a fixed sentence (`forbidden('Policy not found')`) as itself;
 *   - a sentence with values (`` notFound(`Control ${code} not found`) ``) as
 *     a pattern, each `${…}` written `{0}`, `{1}`, … in order.
 *
 * A message looked up in a table the same file declares (`MESSAGES[code]`) is
 * collected as every sentence of the table.
 *
 * A message held in a variable is not collected: there is no sentence here to
 * translate, and the runtime leaves it as it is.
 *
 * The error dictionary (`src/data/error-i18n/bg.json`) must hold a translation
 * for every source this returns; `tests/unit/error-i18n/coverage.test.ts`
 * fails otherwise. `npx tsx scripts/error-i18n/sources.ts` prints the sources
 * the dictionary lacks, as JSON, for translating.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

import * as ts from 'typescript';

import { translatablePart } from '../../src/lib/error-i18n/message-parts';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** The factories in `src/lib/errors/types.ts` whose first argument is the message. */
export const ERROR_FACTORIES: ReadonlySet<string> = new Set([
    'badRequest',
    'unauthorized',
    'forbidden',
    'notFound',
    'conflict',
    'rateLimited',
    'gone',
]);

/**
 * Local helpers that wrap a factory and take the field first:
 * `invalid(field, message, …)`, as the ERP usecases write a refused field.
 * The message is their second argument; without this the sentence reaches a
 * person in English whatever language they read.
 */
export const FIELD_ERROR_HELPERS: ReadonlySet<string> = new Set(['invalid', 'invalidPayment', 'cashInvalid']);

/** The error classes whose first constructor argument is the message. */
export const ERROR_CLASSES: ReadonlySet<string> = new Set([
    'ValidationError',
    'NotFoundError',
    'ForbiddenError',
    'UnauthorizedError',
    'ConflictError',
    'RateLimitedError',
    'GoneError',
]);

/**
 * Where an error is only ever read by a machine: an API-key integration, an
 * agent at the MCP or A2A endpoint, a SCIM client, a background job. These
 * callers send no language cookie, so they always receive English (owner
 * decision 2026-11-29: people only), and their sentences need no translation.
 */
export const MACHINE_ONLY_PREFIXES: readonly string[] = [
    'src/app/api/mcp/',
    'src/app/api/a2a/',
    'src/app/api/scim/',
    'src/app/api/stripe/',
    'src/app/api/webhooks/',
    'src/app/api/integrations/webhooks/',
    'src/app/api/storage/av-webhook/',
    'src/app/api/staging/',
    'src/app/api/evals/',
    'src/app-layer/jobs/',
    'src/lib/mcp/',
    'scripts/',
];

/** The messages `toApiErrorResponse` writes itself, which no factory call carries. */
export const ENVELOPE_MESSAGES: readonly string[] = [
    'An unexpected internal server error occurred',
    'An error occurred',
    'Invalid request payload',
    'A resource with that unique constraint already exists',
    'Resource not found or already deleted',
    'Unauthorized',
    'Forbidden',
    'Not Found',
    'Conflict',
    'Too many requests',
    'Gone',
];

export interface ErrorSource {
    /** The sentence, with `{0}`, `{1}`, … where values go. */
    readonly source: string;
    /** Every place it is raised, repo-relative with the line. */
    readonly sites: readonly string[];
}

/** The tracked TypeScript files under `src/`, from git. */
function sourceFiles(): string[] {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    });
    return out
        .split('\n')
        .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
        .filter((f) => fs.existsSync(path.join(REPO_ROOT, f)));
}

function calleeName(node: ts.CallExpression | ts.NewExpression): string | null {
    const e = node.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return null;
}

/** The sentence a literal argument carries, with values as `{n}`; null for anything else. */
export function sentenceOf(arg: ts.Expression): string | null {
    if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
    if (ts.isTemplateExpression(arg)) {
        let out = arg.head.text;
        arg.templateSpans.forEach((span, i) => {
            out += `{${i}}${span.literal.text}`;
        });
        return out;
    }
    if (ts.isParenthesizedExpression(arg)) return sentenceOf(arg.expression);
    // 'a' + 'b' across lines: only when every part is a fixed string.
    if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const left = sentenceOf(arg.left);
        const right = sentenceOf(arg.right);
        if (left !== null && right !== null && !/\{\d+\}/.test(left + right)) return left + right;
    }
    return null;
}

/**
 * The factories a file declares for itself with the refusal's reason first:
 * `const conflict = (reason, message) => …`. Their sentence is the second
 * argument. An imported factory is never one: its second argument is details,
 * which no person reads.
 */
function reasonFirstFactories(sf: ts.SourceFile): ReadonlySet<string> {
    const names = new Set<string>();
    const note = (name: string, params: readonly ts.ParameterDeclaration[]) => {
        if (ERROR_FACTORIES.has(name) && params[0]?.name.getText() === 'reason') names.add(name);
    };
    for (const statement of sf.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name) note(statement.name.text, statement.parameters);
        if (!ts.isVariableStatement(statement)) continue;
        for (const d of statement.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.initializer && ts.isArrowFunction(d.initializer)) note(d.name.text, d.initializer.parameters);
        }
    }
    return names;
}

/** A file worth parsing: it calls a factory, a helper, an error class or `jsonResponse`. */
const RAISES = new RegExp(`(\\b(${[...ERROR_FACTORIES, ...FIELD_ERROR_HELPERS, 'jsonResponse'].join('|')})|Error)\\(`);

/** The sentences of a table this file declares, for `TABLE[code]` as a message. */
function tableSentences(sf: ts.SourceFile, arg: ts.Expression): readonly ts.Expression[] {
    if (!ts.isElementAccessExpression(arg) || !ts.isIdentifier(arg.expression)) return [];
    const table = arg.expression.text;
    for (const statement of sf.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const d of statement.declarationList.declarations) {
            if (!ts.isIdentifier(d.name) || d.name.text !== table || !d.initializer || !ts.isObjectLiteralExpression(d.initializer)) continue;
            return d.initializer.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [p.initializer] : []));
        }
    }
    return [];
}

/** Every error sentence in `files`, with where each is raised. */
export function collectErrorSources(files: readonly string[] = sourceFiles()): ErrorSource[] {
    const sites = new Map<string, string[]>();
    for (const file of files) {
        if (MACHINE_ONLY_PREFIXES.some((p) => file.startsWith(p))) continue;
        if (file === 'src/lib/errors/types.ts') continue;
        const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
        if (!RAISES.test(text)) continue;
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const reasonFirst = reasonFirstFactories(sf);
        const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
                const name = calleeName(node);
                const fieldFirst = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && FIELD_ERROR_HELPERS.has(name ?? '');
                const wanted = fieldFirst || (ts.isNewExpression(node) ? ERROR_CLASSES.has(name ?? '') : ERROR_FACTORIES.has(name ?? ''));
                const first = node.arguments?.[fieldFirst || (ts.isIdentifier(node.expression) && reasonFirst.has(name ?? '')) ? 1 : 0];
                // A route that answers a refusal itself: `jsonResponse({ error: '…' }, …)`.
                if (name === 'jsonResponse' && first && ts.isObjectLiteralExpression(first)) {
                    for (const property of first.properties) {
                        if (!ts.isPropertyAssignment(property) || property.name.getText() !== 'error') continue;
                        const sentence = translatablePart(sentenceOf(property.initializer));
                        if (sentence !== null) {
                            const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
                            const list = sites.get(sentence) ?? [];
                            list.push(`${file}:${line}`);
                            sites.set(sentence, list);
                        }
                    }
                }
                for (const message of wanted && first ? [first, ...tableSentences(sf, first)] : []) {
                    const sentence = translatablePart(sentenceOf(message));
                    if (sentence !== null) {
                        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
                        const list = sites.get(sentence) ?? [];
                        list.push(`${file}:${line}`);
                        sites.set(sentence, list);
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    for (const message of ENVELOPE_MESSAGES) {
        if (!sites.has(message)) sites.set(message, ['src/lib/errors/types.ts']);
    }
    return [...sites.entries()]
        .map(([source, where]) => ({ source, sites: where }))
        .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

if (require.main === module) {
    const dictionary = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'src/data/error-i18n/bg.json'), 'utf8'),
    ) as Record<string, string>;
    const missing = collectErrorSources().filter((s) => !(s.source in dictionary));
    process.stdout.write(`${JSON.stringify(missing.map((s) => s.source), null, 2)}\n`);
    process.stderr.write(`${missing.length} sources have no translation\n`);
}
