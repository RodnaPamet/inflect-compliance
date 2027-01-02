/**
 * Every error sentence the server can send a person (#5996).
 *
 * Walks the source for the error factories and classes in
 * `src/lib/errors/types.ts`, and for the `error` of a body a route answers
 * itself through `jsonResponse`, and collects each sentence:
 *
 *   - a fixed sentence (`forbidden('Policy not found')`) as itself;
 *   - a sentence with values (`` notFound(`Control ${code} not found`) ``) as
 *     a pattern, each `${…}` written `{0}`, `{1}`, … in order;
 *   - a choice of two sentences (`forbidden(own ? 'a' : 'b')`) as both;
 *   - the sentence a class of its own hands to `super(…)`, or has as the
 *     default of the parameter it hands on.
 *
 * Two files word a refusal another way, and are read by name (`NAMED_REFUSALS`):
 * the agent memory refusals, which reach a person on the Memory page and in the
 * behaviour editor.
 *
 * A message looked up in a table the same file declares (`MESSAGES[code]`) is
 * collected as every sentence of the table.
 *
 * A message held in a variable is not collected: there is no sentence here to
 * translate, and the runtime leaves it as it is.
 *
 * The error dictionary (`src/data/error-i18n/bg/`, one file per area) must hold
 * a translation for every source this returns;
 * `tests/unit/error-i18n/coverage.test.ts` fails otherwise.
 * `npx tsx scripts/error-i18n/sources.ts` prints the sources the dictionary
 * lacks as JSON, for translating, under the file each belongs in. With `--place`
 * it first moves every translation into its file and sorts the files, so a new
 * one can be written into any of them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

import * as ts from 'typescript';

import { translatablePart } from '../../src/lib/error-i18n/message-parts';
import { allSentences, areaFile, areasOf, placed, readAreas, writeAreas } from './areas';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * The functions that raise an error, and which argument is its message: the
 * factories of `src/lib/errors/types.ts`, and the PM module's audited refusal
 * (`refusePm(ctx, entity, entityId, reason, message)`,
 * `src/app-layer/usecases/pm/policy.ts`), which hands its message to
 * `forbidden` in a variable, and the ERP usecases' refused field
 * (`invalid(field, message, …)`, and the two of payments and cash), which hands
 * its own to `badRequest` the same way.
 */
export const ERROR_FACTORIES: ReadonlyMap<string, number> = new Map([
    ['badRequest', 0],
    ['unauthorized', 0],
    ['forbidden', 0],
    ['notFound', 0],
    ['conflict', 0],
    ['rateLimited', 0],
    ['gone', 0],
    ['refusePm', 4],
    ['invalid', 1],
    ['invalidPayment', 1],
    ['cashInvalid', 1],
]);

/** The error classes whose first constructor argument is the message. */
export const ERROR_CLASSES: ReadonlySet<string> = new Set([
    'AppError',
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
    'src/app/api/staging/',
    'src/app/api/evals/',
    'src/app-layer/jobs/',
    'src/lib/mcp/',
    'scripts/',
];

/**
 * Files whose refusals go through neither a factory nor an error class, with
 * how each is written: a local `refuse(reason, message)`, or a result object
 * carrying a `message`.
 */
export const NAMED_REFUSALS: Readonly<Record<string, 'refuse-call' | 'message-property'>> = {
    'src/app-layer/usecases/agent-memory.ts': 'refuse-call',
    'src/lib/agentic/memory/profile-memory.ts': 'message-property',
};

/**
 * The messages `toApiErrorResponse` writes itself, which no factory call
 * carries, and the one the rate limiter writes in its 429
 * (`src/lib/security/rate-limit-middleware.ts`).
 */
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
    'Too many requests. Retry after {0} seconds.',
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
        maxBuffer: 64 * 1024 * 1024,
    });
    return out
        .split('\n')
        .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
        .filter((f) => fs.existsSync(path.join(REPO_ROOT, f)));
}

/** A file worth parsing: it calls a factory, an error class or `jsonResponse`, or extends an error class. */
const CANDIDATE = new RegExp(`(\\b(${[...ERROR_FACTORIES.keys(), 'jsonResponse'].join('|')})|Error)\\(|extends \\w+Error\\b`);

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

/** The message a `NAMED_REFUSALS` file writes at this node, if any. */
function namedRefusalMessage(file: string, node: ts.Node): ts.Expression | null {
    const form = Object.hasOwn(NAMED_REFUSALS, file) ? NAMED_REFUSALS[file] : null;
    if (form === 'refuse-call' && ts.isCallExpression(node) && calleeName(node) === 'refuse') {
        return node.arguments[1] ?? null;
    }
    if (form === 'message-property' && ts.isPropertyAssignment(node) && node.name.getText() === 'message') {
        return node.initializer;
    }
    return null;
}

/**
 * The sentences a message argument can be: one, both of a choice's, or none.
 * A choice whose other side is a variable is none, as a variable is: its
 * sentence side is the fallback for a message nobody here can read
 * (`err instanceof Error ? err.message : …`).
 */
export function sentencesOf(arg: ts.Expression): string[] {
    if (ts.isParenthesizedExpression(arg)) return sentencesOf(arg.expression);
    if (ts.isConditionalExpression(arg)) {
        const [yes, no] = [sentencesOf(arg.whenTrue), sentencesOf(arg.whenFalse)];
        return yes.length > 0 && no.length > 0 ? [...yes, ...no] : [];
    }
    const sentence = sentenceOf(arg);
    return sentence === null ? [] : [sentence];
}

/**
 * The sentences an error class of its own raises with: `super('…')` in a class
 * that extends one of `ERROR_CLASSES`, or the default of the constructor's
 * parameter it passes on.
 */
function sentencesOfClass(node: ts.ClassLikeDeclaration): string[] {
    const base = node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    if (!base || !ts.isIdentifier(base) || !ERROR_CLASSES.has(base.text)) return [];
    const constructor = node.members.find(ts.isConstructorDeclaration);
    for (const statement of constructor?.body?.statements ?? []) {
        if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
        if (statement.expression.expression.kind !== ts.SyntaxKind.SuperKeyword) continue;
        const message = statement.expression.arguments[0];
        if (!message) return [];
        if (!ts.isIdentifier(message)) return sentencesOf(message);
        const fallback = constructor?.parameters.find((p) => p.name.getText() === message.text)?.initializer;
        return fallback ? sentencesOf(fallback) : [];
    }
    return [];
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

/** The translatable sentences `text`, the source of `file`, raises, each with its line. */
export function sentencesRaisedIn(file: string, text: string): Array<{ sentence: string; line: number }> {
    if (!Object.hasOwn(NAMED_REFUSALS, file) && !CANDIDATE.test(text)) return [];
    const found: Array<{ sentence: string; line: number }> = [];
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const add = (node: ts.Node, sentences: readonly (string | null)[]) => {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        for (const raised of sentences) {
            const sentence = translatablePart(raised);
            if (sentence !== null) found.push({ sentence, line });
        }
    };
    const reasonFirst = reasonFirstFactories(sf);
    const visit = (node: ts.Node): void => {
        if (ts.isClassLike(node)) add(node, sentencesOfClass(node));
        const refusal = namedRefusalMessage(file, node);
        if (refusal) add(node, sentencesOf(refusal));
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            const name = calleeName(node) ?? '';
            const first = node.arguments?.[0];
            // A route that answers a refusal itself: `jsonResponse({ error: '…' }, …)`. A choice there is a code a
            // machine reads (the device agent's `forbidden` or `unauthorized`), so only one fixed sentence counts.
            if (name === 'jsonResponse' && first && ts.isObjectLiteralExpression(first)) {
                for (const property of first.properties) {
                    if (ts.isPropertyAssignment(property) && property.name.getText() === 'error') add(node, [sentenceOf(property.initializer)]);
                }
            }
            const own = ts.isIdentifier(node.expression) && reasonFirst.has(name) ? 1 : ERROR_FACTORIES.get(name);
            const at = ts.isNewExpression(node) ? (ERROR_CLASSES.has(name) ? 0 : undefined) : own;
            const message = at === undefined ? undefined : node.arguments?.[at];
            if (message) add(node, [message, ...tableSentences(sf, message)].flatMap(sentencesOf));
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

/** Every error sentence in `files`, with where each is raised. */
export function collectErrorSources(files: readonly string[] = sourceFiles()): ErrorSource[] {
    const sites = new Map<string, string[]>();
    for (const file of files) {
        if (MACHINE_ONLY_PREFIXES.some((p) => file.startsWith(p))) continue;
        if (file === 'src/lib/errors/types.ts') continue;
        for (const { sentence, line } of sentencesRaisedIn(file, fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'))) {
            const list = sites.get(sentence) ?? [];
            list.push(`${file}:${line}`);
            sites.set(sentence, list);
        }
    }
    for (const message of ENVELOPE_MESSAGES) {
        if (!sites.has(message)) sites.set(message, ['src/lib/errors/types.ts']);
    }
    return [...sites.entries()]
        .map(([source, where]) => ({ source, sites: where }))
        .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

if (require.main === module) {
    const sources = collectErrorSources();
    if (process.argv.includes('--place')) writeAreas(placed(readAreas(), sources));
    const translated = allSentences(readAreas());
    const missing: Record<string, string[]> = {};
    for (const source of sources) {
        if (!translated.has(source.source)) (missing[areaFile(areasOf(source)[0])] ??= []).push(source.source);
    }
    process.stdout.write(`${JSON.stringify(missing, null, 2)}\n`);
    process.stderr.write(`${Object.values(missing).flat().length} sources have no translation\n`);
}
