/**
 * THE PM MODULE'S CLOCK AND WRITE-QUEUE SEAMS HAVE ONE DOOR EACH (Islestone;
 * module map, F2; Islestone's owner decisions 174, 180 and 254, and its
 * guards `today-clock-seam` and the write-queue rule of `docs/work-items.md`).
 *
 *   1. Only `src/env.ts` and `src/lib/pm/clock.ts` name `PM_E2E_TODAY`, so
 *      nothing reads the E2E server's fixed day around the seam.
 *   2. In the module's code, no fresh clock read (`new Date()`, `Date.now()`)
 *      is passed to a function whose name says it turns an instant into a day
 *      (`today…`, `dayKey…`, `…DayIn…`): a request asks `todayClock(zone)`,
 *      which the E2E server pins; a job passes the `now` its runner gave it.
 *   3. In the module's code, only `src/app-layer/usecases/pm/write-queue.ts`
 *      constructs an `AsyncLocalStorage` or a queue of waiting writes: every
 *      queue the module needs is a `keyedWriteQueue` with its own key and
 *      concurrency, never a second implementation.
 *
 * Population: the TypeScript in `src/` from git; rules 2 and 3 read the files
 * the path rule calls PM's (`modulesOfPath`). Calls are found on the AST, so a
 * comment or a string naming one is not a call. The detectors prove themselves
 * on planted sources below.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { modulesOfPath } from '../helpers/module-boundaries';

const CLOCK_VALUE_READERS = new Set(['src/env.ts', 'src/lib/pm/clock.ts']);
const QUEUE_IMPLEMENTATION = 'src/app-layer/usecases/pm/write-queue.ts';

interface Source {
    rel: string;
    text: string;
}

function parse(src: Source): ts.SourceFile {
    return ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true, src.rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function isFreshClockRead(node: ts.Node): boolean {
    if (ts.isNewExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === 'Date' && (node.arguments?.length ?? 0) === 0;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const callee = node.expression;
        return ts.isIdentifier(callee.expression) && callee.expression.text === 'Date' && callee.name.text === 'now';
    }
    return false;
}

function calleeName(call: ts.CallExpression): string | null {
    if (ts.isIdentifier(call.expression)) return call.expression.text;
    if (ts.isPropertyAccessExpression(call.expression)) return call.expression.name.text;
    return null;
}

/** A function whose name says it turns an instant into a day. */
function isDayHelper(name: string): boolean {
    if (name === 'todayClock') return false;
    return /^today/i.test(name) || /^dayKey/i.test(name) || /DayIn|dayOf/i.test(name);
}

/** Rule 1: files outside the two readers that name the variable. */
function clockValueReaders(sources: readonly Source[]): string[] {
    return sources.filter((s) => !CLOCK_VALUE_READERS.has(s.rel) && /\bPM_E2E_TODAY\b/.test(codeOf(s.text))).map((s) => s.rel);
}

/** Rule 2: `file:line helper` for each day helper fed a fresh clock read. */
function freshTodayReads(sources: readonly Source[]): string[] {
    const found: string[] = [];
    for (const src of sources) {
        const sf = parse(src);
        const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node)) {
                const name = calleeName(node);
                if (name && isDayHelper(name) && node.arguments.some(isFreshClockRead)) {
                    found.push(`${src.rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${name}`);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return found;
}

/** Rule 3: `file:line what` for a second queue implementation. */
function secondQueues(sources: readonly Source[]): string[] {
    const found: string[] = [];
    for (const src of sources) {
        if (src.rel === QUEUE_IMPLEMENTATION) continue;
        const sf = parse(src);
        const visit = (node: ts.Node): void => {
            if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'AsyncLocalStorage') {
                found.push(`${src.rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} new AsyncLocalStorage`);
            }
            // A waiters array of resolvers: the shape of a hand-written queue.
            if (ts.isPropertyAccessExpression(node) && node.name.text === 'push' && /waiters?$/i.test(node.expression.getText(sf))) {
                found.push(`${src.rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} a waiters queue`);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return found;
}

const sources: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }))
    .filter((s) => !s.rel.endsWith('.d.ts'));
const moduleSources = sources.filter((s) => modulesOfPath(s.rel).includes('PM'));

describe("the PM module's clock and write-queue seams, in this repository", () => {
    it('reads the sources (the populations are not empty)', () => {
        expect(sources.length).toBeGreaterThan(1000);
        expect(moduleSources.map((s) => s.rel)).toEqual(expect.arrayContaining(['src/lib/pm/clock.ts', QUEUE_IMPLEMENTATION]));
    });

    it('only the env schema and the seam name PM_E2E_TODAY', () => {
        expect(clockValueReaders(sources)).toEqual([]);
    });

    it("no day helper in the module's code takes a fresh clock read (ask todayClock)", () => {
        expect(freshTodayReads(moduleSources)).toEqual([]);
    });

    it("the module's code has one write-queue implementation", () => {
        expect(secondQueues(moduleSources)).toEqual([]);
    });
});

describe('the detectors (planted sources)', () => {
    it('finds a second reader of the variable, but not a comment naming it', () => {
        expect(
            clockValueReaders([
                { rel: 'src/lib/pm/clock.ts', text: 'env.PM_E2E_TODAY' },
                { rel: 'src/app-layer/usecases/pm/cycle.ts', text: 'const d = env.PM_E2E_TODAY;' },
                { rel: 'src/app-layer/usecases/pm/note.ts', text: '// PM_E2E_TODAY is read by the clock\nconst x = 1;' },
            ]),
        ).toEqual(['src/app-layer/usecases/pm/cycle.ts']);
    });

    it('finds a fresh clock read fed to a day helper, and admits todayClock and a passed instant', () => {
        expect(
            freshTodayReads([
                {
                    rel: 'src/app-layer/usecases/pm/due.ts',
                    text: [
                        'const a = todayInZone(new Date(), tz);',
                        'const b = dayKeyIn(Date.now(), tz);',
                        'const c = todayInZone(todayClock(tz), tz);',
                        'const d = todayInZone(now, tz);',
                        'const e = todayClock(tz, new Date());',
                    ].join('\n'),
                },
            ]),
        ).toEqual(['src/app-layer/usecases/pm/due.ts:1 todayInZone', 'src/app-layer/usecases/pm/due.ts:2 dayKeyIn']);
    });

    it('finds a second queue, and admits the one implementation', () => {
        const queue = 'const held = new AsyncLocalStorage();\nstate.waiters.push(resolve);';
        expect(
            secondQueues([
                { rel: QUEUE_IMPLEMENTATION, text: queue },
                { rel: 'src/app-layer/usecases/pm/my-queue.ts', text: queue },
            ]),
        ).toEqual(['src/app-layer/usecases/pm/my-queue.ts:1 new AsyncLocalStorage', 'src/app-layer/usecases/pm/my-queue.ts:2 a waiters queue']);
    });
});
