/**
 * A cached payload reaches only a reader who may read it.
 *
 * `cachedSsrPayload` and `cachedAggregationRead` skip the usecase on a hit,
 * and with it the usecase's read check and the row-level security of its
 * queries. So each call states both itself: `authorize` runs before the cache
 * is read, and the row scope in the key separates readers who see different
 * rows. The types make both required (`REQUIRED_BY_TYPE`, checked by tsc);
 * this guard holds what the types cannot:
 *
 *   1. `authorize` makes every assertion the usecases behind `compute` make,
 *      so a hit refuses whom a miss refuses. The assertions are read from the
 *      usecases, never listed here.
 *   2. A page's payload, and an aggregate that reads tasks, is keyed on
 *      `taskRowScopeKey(ctx)`; an aggregate may say `SHARED_ROW_SCOPE` only
 *      where it reads no task.
 *   3. An aggregate that reads tasks depends on `task`, and its `scopeKey` is
 *      the bare tenant or organization id: the version counters are named
 *      after it, and a counter under any other name is one no write bumps.
 *
 * The population is every call under `src`, from git. A limit worth knowing:
 * a task read inside a repository METHOD is not reached by the call graph, so
 * rule 3 finds only reads made in a function; the registry's own `task`
 * dependency covers the rest.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import type { CachedAggregationOptions } from '@/lib/cache/aggregation-cache';
import { AGGREGATIONS, type AggregationName } from '@/lib/cache/aggregation-registry';
import type { CachedSsrOptions } from '@/lib/cache/ssr-cache';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { createAnalyzer, type ReachedBody } from '../helpers/route-authorization-graph';

const CACHES = ['cachedSsrPayload', 'cachedAggregationRead'] as const;
type CacheName = (typeof CACHES)[number];

const TASK_MODELS = new Set(['task', 'taskLink', 'taskComment', 'taskWatcher']);
const DB_READS = /^(?:find|count|groupBy|aggregate)/;

type IsRequired<T, K extends keyof T> = undefined extends T[K] ? false : true;
/** An option made optional turns its member into `false`, and this stops compiling. */
const REQUIRED_BY_TYPE: {
    page: [IsRequired<CachedSsrOptions<unknown>, 'authorize'>, IsRequired<CachedSsrOptions<unknown>, 'scope'>];
    aggregate: [
        IsRequired<CachedAggregationOptions<unknown>, 'authorize'>,
        IsRequired<CachedAggregationOptions<unknown>, 'rowScope'>,
    ];
} = { page: [true, true], aggregate: [true, true] };

const analyzer = createAnalyzer(REPO_ROOT);

interface CachedCall {
    /** `cachedSsrPayload @src/app/…/page.tsx`. */
    label: string;
    cache: CacheName;
    file: string;
    sourceFile: ts.SourceFile;
    options: Map<string, ts.Expression>;
}

function parse(file: string, text: string): ts.SourceFile {
    const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
    visit(node);
    node.forEachChild((child) => walk(child, visit));
}

function cachedCallsIn(file: string, text: string): CachedCall[] {
    const sourceFile = parse(file, text);
    const out: CachedCall[] = [];
    walk(sourceFile, (n) => {
        if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
        const cache = CACHES.find((c) => c === (n.expression as ts.Identifier).text);
        if (!cache) return;
        const [arg] = n.arguments;
        if (!arg || !ts.isObjectLiteralExpression(arg)) {
            throw new Error(`${cache} @${file} is not called with an object literal, so its options cannot be read`);
        }
        const options = new Map<string, ts.Expression>();
        for (const p of arg.properties) {
            if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) {
                throw new Error(`${cache} @${file} spreads or computes an option: write each one out`);
            }
            options.set(p.name.text, p.initializer);
        }
        out.push({ label: `${cache} @${file}`, cache, file, sourceFile, options });
    });
    return out;
}

function option(call: CachedCall, name: string): ts.Expression {
    const value = call.options.get(name);
    if (!value) throw new Error(`${call.label} passes no ${name}`);
    return value;
}

/** An option's function: written inline, or a `const` of the same file. */
function functionOf(call: CachedCall, expression: ts.Expression): ts.Node {
    if (!ts.isIdentifier(expression)) return expression;
    let found: ts.Expression | undefined;
    walk(call.sourceFile, (n) => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === expression.text) {
            found = n.initializer;
        }
    });
    if (!found) throw new Error(`${call.label}: ${expression.text} is not declared in the file`);
    return found;
}

/** The functions called with the request's context as their first argument. */
function calledWithContext(node: ts.Node): Set<string> {
    const names = new Set<string>();
    walk(node, (n) => {
        if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
        const [first] = n.arguments;
        if (first && ts.isIdentifier(first) && first.text === 'ctx') names.add(n.expression.text);
    });
    return names;
}

const assertionsIn = (node: ts.Node) =>
    new Set([...calledWithContext(node)].filter((name) => name.startsWith('assert')));

function reached(call: CachedCall): ReachedBody[] {
    const roots = call.file.endsWith('/route.ts') ? 'handlers' : 'all';
    return analyzer.reachedBodies(path.join(REPO_ROOT, call.file), { roots });
}

/**
 * The usecases a miss runs, each with the assertions it makes: in its own
 * body, or, where it makes none, in the functions it calls.
 */
function usecasesOf(call: CachedCall): Array<{ name: string; assertions: Set<string> }> {
    const names = [...calledWithContext(functionOf(call, option(call, 'compute')))];
    const bodies = reached(call).map((b) => ({ ...b, steps: b.trail.split('/') }));
    return names.map((name) => {
        const own = bodies.filter((b) => b.steps.length === 2 && b.steps[1] === name);
        if (own.length === 0) throw new Error(`${call.label}: the declaration of ${name} was not found`);
        const called = bodies.filter((b) => b.steps.length === 3 && b.steps[1] === name);
        for (const level of [own, called]) {
            const assertions = new Set(level.flatMap((b) => [...assertionsIn(parse(b.file, b.text))]));
            if (assertions.size > 0) return { name, assertions };
        }
        throw new Error(`${call.label}: ${name} makes no read check, so authorize has nothing to repeat`);
    });
}

/** The assertions a miss makes and a hit would not. */
function assertionsMissingFromAuthorize(call: CachedCall): string[] {
    const asked = assertionsIn(functionOf(call, option(call, 'authorize')));
    return usecasesOf(call).flatMap(({ name, assertions }) =>
        [...assertions].filter((a) => !asked.has(a)).map((a) => `${a} (${name})`),
    );
}

/** The functions behind `compute` that query a task table themselves. */
function taskReadersOf(call: CachedCall): string[] {
    const under = usecasesOf(call).map(({ name }) => name);
    return reached(call)
        .filter((b) => under.includes(b.trail.split('/')[1]))
        .filter((b) => {
            let reads = false;
            walk(parse(b.file, b.text), (n) => {
                if (
                    ts.isPropertyAccessExpression(n) &&
                    DB_READS.test(n.name.text) &&
                    ts.isPropertyAccessExpression(n.expression) &&
                    TASK_MODELS.has(n.expression.name.text)
                ) {
                    reads = true;
                }
            });
            return reads;
        })
        .map((b) => b.trail);
}

function aggregationOf(call: CachedCall): AggregationName {
    const value = option(call, 'aggregation');
    if (!ts.isStringLiteral(value) || !(value.text in AGGREGATIONS)) {
        throw new Error(`${call.label} names no aggregation of the registry`);
    }
    return value.text as AggregationName;
}

const dependsOnTasks = (name: AggregationName) =>
    (AGGREGATIONS[name].dependsOn as readonly string[]).includes('task');

const calls = repoRelativeFiles()
    .filter((f) => /^src\/.*\.tsx?$/.test(f))
    .flatMap((f) => {
        const text = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
        return CACHES.some((c) => text.includes(c)) ? cachedCallsIn(f, text) : [];
    });
const pages = calls.filter((c) => c.cache === 'cachedSsrPayload');
const aggregates = calls.filter((c) => c.cache === 'cachedAggregationRead');

describe('a cached payload reaches only a reader who may read it', () => {
    it('finds the calls of both caches', () => {
        expect(REQUIRED_BY_TYPE).toEqual({ page: [true, true], aggregate: [true, true] });
        expect(pages.length).toBeGreaterThan(0);
        expect(aggregates.map(aggregationOf).sort()).toEqual(Object.keys(AGGREGATIONS).sort());
    });

    it.each(calls.map((c) => [c.label, c] as const))('%s asks on a hit what a miss asks', (_label, call) => {
        expect(usecasesOf(call).length).toBeGreaterThan(0);
        expect(assertionsMissingFromAuthorize(call)).toEqual([]);
    });

    it.each(pages.map((c) => [c.label, c] as const))('%s is keyed on the rows the reader sees', (_label, call) => {
        expect(option(call, 'scope').getText()).toBe('taskRowScopeKey(ctx)');
    });

    it.each(aggregates.map((c) => [c.label, c] as const))(
        '%s is keyed on the rows the reader sees, under the counters writes bump',
        (_label, call) => {
            const name = aggregationOf(call);
            const taskReaders = taskReadersOf(call);
            if (taskReaders.length > 0) {
                expect({ taskReaders, dependsOnTasks: dependsOnTasks(name) }).toEqual({ taskReaders, dependsOnTasks: true });
            }
            expect(option(call, 'rowScope').getText()).toBe(
                dependsOnTasks(name) ? 'taskRowScopeKey(ctx)' : 'SHARED_ROW_SCOPE',
            );
            expect(option(call, 'scopeKey').getText()).toBe(
                AGGREGATIONS[name].scope === 'org' ? 'ctx.organizationId' : 'ctx.tenantId',
            );
        },
    );
});

describe('the detector', () => {
    const withText = (call: CachedCall, from: string, to: string): CachedCall => {
        const text = call.sourceFile.text;
        if (text.split(from).length !== 2) throw new Error(`"${from}" is not in ${call.file} exactly once`);
        return cachedCallsIn(call.file, text.replace(from, to))[0];
    };
    const pageOf = (route: string) => pages.find((c) => option(c, 'route').getText() === `'${route}'`)!;

    it('sees an authorize weaker than the usecase', () => {
        const weaker = withText(pageOf('controls'), '=> assertCanReadControls(ctx)', '=> undefined');
        expect(assertionsMissingFromAuthorize(weaker)).toEqual(['assertCanReadControls (listControls)']);
    });

    it('refuses to read a call whose options are spread in', () => {
        expect(() => withText(pageOf('controls'), 'scope: taskRowScopeKey(ctx),', '...scoped,')).toThrow(/spreads/);
    });

    it('finds the task reads behind an aggregate, through the functions its usecase calls', () => {
        const overview = aggregates.find((c) => aggregationOf(c) === 'audits-readiness-overview')!;
        expect(taskReadersOf(overview).length).toBeGreaterThan(0);
        const vendors = aggregates.find((c) => aggregationOf(c) === 'vendors-metrics')!;
        expect(taskReadersOf(vendors)).toEqual([]);
    });
});
