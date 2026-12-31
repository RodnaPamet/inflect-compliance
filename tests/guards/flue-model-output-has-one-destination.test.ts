/**
 * The model's free-text output is not egress-scanned, and the reason that is
 * safe is a claim about WHERE it can go. This file is that claim.
 *
 * ── WHY A GUARD AND NOT A COMMENT ───────────────────────────────────────────
 *
 * `tools-adapter.ts` justifies the absent scan in prose, and that prose was
 * WRONG for the whole life of the read-only adapter: it said the output
 * "becomes an `AgentProposal`" while no propose tool was offered, so the path
 * it pointed at did not exist. A comment explaining why a guard is unnecessary
 * is load-bearing exactly like the guard, and nothing checked this one.
 *
 * So the two destinations are asserted rather than described:
 *
 *   1. OUTPUT THAT BECOMES AN ACTION is a tool argument, and the egress slice
 *      runs BEFORE the funnel. Already scanned.
 *   2. OUTPUT THAT BECOMES NOTHING reaches exactly one column — the Art 12
 *      row's `outputSummary`, sanitised and bounded — and no other.
 *
 * The assertion with teeth is the SECOND HALF of (2): that `reply.text` has
 * one destination and not two. A new sink for model output added without a
 * scan is the regression this catches, and it is the kind that arrives as a
 * helpful-looking one-line addition to a ledger write.
 */
import { readFileSync } from 'fs';

import { repoRelativeFiles } from '../helpers/repo-files';
import { toolCallIdsOf } from '@/lib/agentic/flue/turn-tool-calls';
import path from 'path';

import {
    callExpressionOf,
    allCallExpressionsOf,
    codeOf,
    declarationOf,
    functionBodyOf,
    interfaceBodyOf,
} from '../helpers/source-blocks';

/**
 * `ROOT` computed LOCALLY — `tests/helpers/assertion-reach.ts` constant-folds a
 * `path.resolve(__dirname, …)` and declines an imported identifier, which would
 * put every assertion here in the Class D un-analysable set.
 */
const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => codeOf(readFileSync(path.join(ROOT, rel), 'utf8'));

const EXECUTE = 'src/lib/agentic/flue/execute.ts';
/**
 * `recordModelDecision` moved out of `execute.ts` so a CJS suite could load and
 * RUN it. The reply object now crosses that one module boundary, so the count
 * below is taken over BOTH halves — counting only one file would let a second
 * sink added in the other pass, which is precisely the regression this file
 * exists to catch.
 */
const RECORDER = 'src/lib/agentic/flue/model-decision.ts';
/** The one module that reads a `turn` event's reply, for its tool-call ids (Inspect task 9). */
const TURN_CALLS = 'src/lib/agentic/flue/turn-tool-calls.ts';
const A2A_INBOUND = 'src/app-layer/usecases/a2a-inbound.ts';
const A2A_ANSWER = 'src/app-layer/usecases/a2a-run-answer.ts';
const AGENT365_EXPORT = 'src/app-layer/usecases/agent-365-telemetry-export.ts';
const AGENT365_REPLY = 'src/app-layer/usecases/agent-365-message-replies.ts';
const MODULE_RUN_RESULTS = 'src/app-layer/usecases/module-agent-run-results.ts';

describe('output that becomes an action was already scanned', () => {
    it('the egress slice runs before the funnel, on the propose path too', () => {
        // The sandwich moved with the engine-neutral core (Step 0a).
        const adapter = read('src/lib/agentic/engine-tools/run-guarded-tool.ts');
        const egress = adapter.indexOf('await guardEgress(ctx, args,');
        const funnel = adapter.indexOf('isProposeTool(name)');
        expect(egress).toBeGreaterThan(-1);
        expect(funnel).toBeGreaterThan(egress);
    });

    it('and the proposal queue guards each item again on its own', () => {
        // The second scan, which is what makes the missing one here a choice
        // rather than a gap.
        //
        // The CALL, not the bare name: a needle satisfied by the import would
        // still pass with the call deleted — the assertion would then be
        // claiming a second scan that no longer runs, which is the exact shape
        // of the wrong comment this whole file exists to replace.
        //
        // Since #5304 the scan is the queue's `prepareAgentProposal`, run over
        // every item of a batch before any is written; `createAgentProposal`
        // then writes the item it prepared. Both calls are asserted, the
        // second at its one queueing site.
        const proposeTools = read('src/lib/mcp/tools/propose-tools.ts');
        expect(proposeTools).toContain('await prepareAgentProposal(');
        expect(proposeTools).toContain('const proposal = await createAgentProposal(ctx, item);');
    });
});

describe('output that becomes nothing reaches ONE column', () => {
    const engine = read(EXECUTE);
    const recorder = read(RECORDER);

    it('the Art 12 summary, and that is the only read of the reply text', () => {
        // THE ASSERTION WITH TEETH. Counted, not merely present: a second sink
        // for model output is exactly the regression this file exists for, and
        // it arrives looking like a helpful addition to a ledger write.
        //
        // Summed across the dispatch half and the recording half, because the
        // reply travels from one to the other — so the total is still ONE.
        const uses =
            engine.split('reply.text').length - 1 + (recorder.split('reply.text').length - 1);
        expect({ readsOfReplyText: uses }).toEqual({ readsOfReplyText: 1 });
        expect(engine).toContain('await settleTurns(reply.text ?? null)');
        // …and it reaches the row as a PARAMETER. The recorder lives in
        // `./model-decision` since #2791 and cannot reach the reply itself, so
        // the single read above is the whole supply.
        expect(
            functionBodyOf(read(RECORDER), 'recordModelDecision'),
        ).toContain('outputSummary,');
    });

    it('and the RENAME does not open a second sink the count cannot see', () => {
        // THE HOLE THIS FILE HAD. The count above watches the literal
        // `reply.text`, and the value stops being spelled that way one line
        // later: `settleTurns(reply.text ?? null)` renames it to `finalText`
        // at the parameter boundary, so every sink added INSIDE that function
        // is invisible to the assertion that claims to cover them.
        //
        // Measured, not supposed. Adding `summary: finalText` to the ledger
        // write inside `settleTurns` — a second, unscanned, unbounded copy of
        // model output, rendered on the runs list — left this file GREEN at
        // 7/7 while a sink spelled `reply.text` in the same commit turned it
        // red. That is the file's own stated regression arriving through the
        // one spelling it does not watch.
        //
        // So the settled text is counted on the OTHER side of the rename too.
        // TWO uses: the parameter itself, and the ternary that gives the text
        // to the LAST turn and no other. A third is a new destination.
        const settle = declarationOf(engine, 'settleTurns');
        const uses = settle.split('finalText').length - 1;
        expect({ usesOfSettledText: uses }).toEqual({ usesOfSettledText: 2 });
        // And the run's own progress write must not be one of them — that is
        // the column the runs list renders, and `logAiDecision`'s sanitise +
        // 500-char bound do not apply to it.
        expect(callExpressionOf(settle, 'updateRun')).not.toContain('finalText');
        expect(callExpressionOf(settle, 'updateRun')).not.toContain('summary');
    });

    it('the per-call path reads TOKENS off the event stream, never model output', () => {
        // The sink this change could have added. A `turn` event carries
        // `response.output` — the assistant message that call produced —
        // beside the usage the accounting needs, and taking the call's own text
        // for its decision row is the obvious-looking per-call improvement.
        //
        // It is a second, unscanned copy of model output arriving through a
        // channel nobody reviews, which is the exact shape this file exists to
        // refuse. `TurnRecord` carries four numbers and no text, and the
        // subscriber reads only `response.usage`.
        expect(interfaceBodyOf(engine, 'TurnRecord')).not.toContain('string');
        expect(engine).not.toContain('response.output');
        expect(declarationOf(engine, 'onTurn')).toContain('event.response.usage');
    });

    it('the turn a tool call came from is read as IDS, in one module, never as the reply', () => {
        // Owner decision 2026-11-15 (Inspect task 9): each Flue TOOL_CALL step
        // names the model call that issued it, which only the `turn` event's
        // reply can say. The reply is model output, so `execute.ts` still never
        // reads `response.output` (above); one module does, and hands back the
        // runtime's correlation ids and nothing else.
        const turnCalls = read(TURN_CALLS);
        expect(turnCalls.split('response.output').length - 1).toBe(1);
        const body = functionBodyOf(turnCalls, 'toolCallIdsOf');
        expect(body).toContain("block.type === 'toolCall'");
        expect(body).toContain('ids.push(block.id)');
        for (const field of ['.text', '.thinking', '.arguments', '.name']) expect(body).not.toContain(field);
        expect(declarationOf(engine, 'onTurn')).toContain('toolCallIdsOf(event.response)');
        // Behaviour: a reply carrying text, thinking and two calls yields the two ids.
        expect(
            toolCallIdsOf({
                output: {
                    content: [
                        { type: 'text', text: 'model prose' } as { type: string },
                        { type: 'thinking', thinking: 'model thought' } as { type: string },
                        { type: 'toolCall', id: 'call-1', name: 'list_risks', arguments: { q: 'x' } } as { type: string; id: string },
                        { type: 'toolCall', id: 'call-2', name: 'list_controls', arguments: {} } as { type: string; id: string },
                    ],
                },
            }),
        ).toEqual(['call-1', 'call-2']);
    });

    it('which `logAiDecision` sanitises and bounds', () => {
        const log = read('src/app-layer/ai/decision-log/index.ts');
        // SANITISE-THEN-BOUND is the claim, and it survives the bound becoming
        // per-feature. The needle used to pin the literal `SUMMARY_MAX`, which
        // would have failed this change for the wrong reason: the safety
        // property is that the text is sanitised and truncated before it is
        // stored, not which number truncates it.
        expect(log).toContain('sanitizePlainText(input.outputSummary).slice(0, summaryCapFor(input.feature))');
    });

    it('and the agentic bound is larger than the one-shot bound, not unbounded', () => {
        // The cap moved because 500 discarded ~93% of a real production
        // conclusion — measured, not guessed. What must NOT follow is an
        // unbounded store: this log's whole premise is a bounded summary, and
        // "raise it until nothing truncates" is how a log becomes a copy of
        // the model's output.
        const log = read('src/app-layer/ai/decision-log/index.ts');
        const oneShot = Number(/const SUMMARY_MAX = (\d+)/.exec(log)?.[1]);
        const agentic = Number(/const AGENTIC_SUMMARY_MAX = (\d+)/.exec(log)?.[1]);
        expect(Number.isFinite(oneShot) && Number.isFinite(agentic)).toBe(true);
        expect(agentic).toBeGreaterThan(oneShot);
        expect(agentic).toBeLessThanOrEqual(8000);
    });

    it('the step ledger does NOT record it', () => {
        // A copy in the step ledger would be un-guarded model output in a
        // second, unreviewed place — and the ledger is rendered on the run
        // timeline, which the decision log's own surface is not a substitute
        // for.
        //
        // BOUND to the call, not sliced between two anchors. The old slice ran
        // from the ledger write to the `recordModelDecision` call, and the
        // second anchor moved above the first when the recorder gained a
        // caller — a backwards slice is silently empty, so every `not.toContain`
        // in it would have passed while checking nothing.
        //
        // AND NOW OVER EVERY `recordStep` CALL, not whichever comes first.
        // `callExpressionOf` takes the FIRST match, which was the MODEL_CALL
        // write while the engine had one ledger write. #3473 part 3 added a
        // delegation write ahead of it and this guard read that instead —
        // a drifted citation, not a changed claim.
        //
        // Sweeping them all is also the stronger claim: "the model's text
        // reaches no step" should be true of every step the engine writes, not
        // of the one that happens to be first. The MODEL_CALL write keeps its
        // extra condition — no `output:` at all — because that is the step
        // whose subject IS the model's answer.
        const writes = allCallExpressionsOf(engine, 'recordStep');
        // THE DENOMINATOR FIRST: more than one write, so the sweep below is
        // over a population rather than over the single call this guard used
        // to read.
        expect(writes.length).toBeGreaterThanOrEqual(2);

        // JOINED AND ASSERTED ONCE rather than looped. A `for (const w of
        // writes)` makes the subject a loop VARIABLE, which
        // `assertion-needle-uniqueness-ratchet` cannot resolve — measured,
        // that shape added two blind spots it counts. One derived subject with
        // literal needles is both analysable and a smaller claim to read.
        const everyWrite = writes.join('\n');
        expect(everyWrite).not.toContain('reply.text');
        expect(everyWrite).not.toContain('response.text');

        const modelStep = writes.find((w) => w.includes("'MODEL_CALL'"));
        expect(modelStep).toBeDefined();
        expect(modelStep).not.toContain('output:');
    });

    it('and the run returns a status, never the text', () => {
        // The third way output could escape: handed back to the caller, which
        // for a queued run is the job executor and then the API.
        expect(engine).toContain("return { status: 'COMPLETED', stepFailures };");
        // The EMPTY_CATALOGUE settle (#3869 deploy 2) is a SECOND return on
        // this path and is pinned for the same reason — an unpinned return is
        // one this assertion says nothing about. Both are literals rather than
        // one ternary precisely so each can be named here.
        expect(engine).toContain("return { status: 'EMPTY_CATALOGUE', stepFailures };");
        expect(engine).not.toContain('text: reply');
        expect(engine).not.toContain('summary: reply.text');
    });
});

/**
 * ── THE INVARIANT AFTER #3863: NO SINK WITHOUT A SCAN ───────────────────────
 *
 * The blocks above pin where model prose GOES: a tool argument, already
 * scanned, or one column. They say nothing about who reads that column back
 * out, and until #3863 that did not matter, because every reader kept the text
 * inside the organisation — a stored narrative row, a decision-log view, an
 * attribution.
 *
 * The synchronous A2A answer is the first reader that sends it to ANOTHER
 * ORGANISATION. So the claim this file makes is extended rather than relaxed:
 * the set of readers is pinned, and the one that crosses the boundary has to
 * pass an egress scan.
 *
 * Note what is deliberately NOT asserted: that there is one reader. There were
 * already three before this, and counting them would fail for a reason that has
 * nothing to do with safety.
 */
describe('a reader that sends model prose out of the organisation scans it (#3863)', () => {
    /** Every file that READS `AiDecisionLog.outputSummary` back out. */
    const READERS = [
        // Keeps it inside: stamps the Art 12 row's own attribution.
        'src/app-layer/usecases/agent-harness-attribution.ts',
        // Keeps it inside: the operator's view of the decision log.
        'src/app-layer/usecases/ai-decision-log.ts',
        // Keeps it inside: captures the narrative onto its workpaper row.
        'src/app-layer/usecases/audit-workpaper-narrative.ts',
        // LEAVES: the synchronous answer to a host consumer (#3863).
        A2A_ANSWER,
        // LEAVES: the Agent 365 telemetry export to the customer's own
        // Microsoft tenant (#6338), each reply scanned first (below).
        AGENT365_EXPORT,
    ];

    it('the readers are exactly these, so a new one is a reviewed diff', () => {
        // Derived from the tree, not asserted about it: a reader added without
        // a line here fails, and the failure names the file.
        const found = repoRelativeFiles()
            .filter((f) => f.startsWith('src/') && f.endsWith('.ts'))
            .filter((f) => {
                const body = readFileSync(path.join(ROOT, f), 'utf8');
                return /select:\s*\{[^}]*outputSummary:\s*true/.test(body)
                    || /outputSummary:\s*true/.test(body);
            })
            .sort();
        expect(found).toEqual([...READERS].sort());
    });

    it('the one that leaves the organisation is answered through a scan', () => {
        const inbound = read(A2A_INBOUND);
        // ONE scan, in `guardedTask` (#6123 moved it there from each closure),
        // and every way out goes through it: `guardedResultBody` for both
        // `answer` closures — the peer's and the host's — and both streams'
        // `emit`, and the push sender directly. Counted, because the host ones
        // were added later and a third principal would arrive the same way.
        expect(inbound.split('guardEgress(').length - 1).toBe(1);
        expect(functionBodyOf(inbound, 'guardedTask')).toContain(
            "guardEgress(sys, result, { source: 'a2a-inbound-answer' })",
        );
        expect(functionBodyOf(inbound, 'guardedResultBody')).toContain('await guardedTask(sys, result)');
        const each = (name: string) =>
            inbound
                .split(`const ${name} = `)
                .slice(1)
                .map((rest) => declarationOf(`const ${name} = ${rest}`, name));
        const closures = each('answer');
        const streams = each('stream');
        expect({ closures: closures.length, streams: streams.length }).toEqual({ closures: 2, streams: 2 });
        // Each body asked as a boolean, so the subject is never a loop binding
        // the assertion-reach analyser cannot resolve.
        expect([...closures, ...streams].map((body) => body.includes('guardedResultBody(sys, '))).toEqual([true, true, true, true]);
        expect(streams.map((body) => body.includes('emit: async'))).toEqual([true, true]);
    });

    it('the Agent 365 export sends a reply only through the egress scan (#6338)', () => {
        const exporter = read(AGENT365_EXPORT);
        // One scanner, and the only path from a stored text to a TEXT content
        // goes through it: a scan that blocks or flags is a placeholder.
        const scanner = functionBodyOf(exporter, 'scannedContent');
        expect(scanner).toContain('await guardEgress(sys, text,');
        expect(scanner).toContain("if (outcome.blocked || outcome.reviewRequired) return { kind: 'WITHHELD', reason: 'SECRET_SCAN'");
        // Every stored text the export carries is handed to that scanner.
        const facts = functionBodyOf(exporter, 'readRunFacts');
        for (const text of ['d.outputSummary', 't.inputJson', 'run.contextJson', 'run.summary']) {
            expect([text, facts.includes(`await scan(${text},`)]).toEqual([text, true]);
        }
        // And no TEXT content is built anywhere but the scanner.
        expect(exporter.split("kind: 'TEXT'").length - 1).toBe(1);
        expect(scanner).toContain("return { kind: 'TEXT', text }");
    });

    it('a push carries only a task that went through the same scan (#6123)', () => {
        const push = read('src/app-layer/usecases/a2a-push.ts');
        // The push sender builds no task of its own and scans nothing of its
        // own: every `taskFor` it calls is the argument of `guardedTask`, and
        // the body it signs and sends is that call's result.
        expect(push).not.toContain('guardEgress(');
        const taskForCalls = push.split('taskFor(').length - 1;
        expect(taskForCalls).toBe(1);
        expect(push).toContain('await guardedTask(sys, await taskFor(sys, ');
    });

    it('the answer text reaches the response ONLY through that closure', () => {
        const inbound = read(A2A_INBOUND);
        // `taskFor` is what builds the text part, and every call of it is an
        // argument to `answer(...)` or `guardedResultBody(...)` (a stream's
        // event), or the host's `hostTask`, whose every use is one of those. A
        // `return taskFor(...)` that skipped them would skip the scan, and it is
        // a one-word edit away.
        const taskForCalls = inbound.split('taskFor(').length - 1;
        const scanned = inbound.split('answer(').length - 1 + inbound.split('guardedResultBody(sys, await').length - 1;
        expect(taskForCalls).toBeGreaterThan(0);
        expect(inbound).not.toMatch(/return\s+await\s+taskFor\(/);
        expect(scanned).toBeGreaterThanOrEqual(taskForCalls - 1);
        const hostTaskUses = inbound.split('hostTask(').length - 1;
        const hostTaskScanned =
            inbound.split('answer(await hostTask(').length - 1
            + inbound.split('guardedResultBody(sys, await hostTask(').length - 1;
        expect(hostTaskUses).toBe(hostTaskScanned);
    });

    it('the Teams and Outlook reply sends a run answer only through the scan (#6341)', () => {
        const replies = read(AGENT365_REPLY);
        // One call of the answer reader, and it is the scanner's argument.
        expect(replies.split('settledRunAnswerText(').length - 1).toBe(1);
        expect(replies).toContain('await scannedAnswer(sys, await settledRunAnswerText(sys, runId))');
        const scanner = functionBodyOf(replies, 'scannedAnswer');
        expect(scanner).toContain("await guardEgress(sys, text, { source: 'agent365-reply:answer' })");
        expect(scanner).toContain("if (outcome.blocked || outcome.reviewRequired) return { kind: 'WITHHELD' };");
    });

    it('a module is told a run answer only through the scan (Islestone module 6.3c)', () => {
        const results = read(MODULE_RUN_RESULTS);
        // One call of the answer reader, and it is the scanner's argument.
        expect(results.split('settledRunAnswerText(').length - 1).toBe(1);
        expect(results).toContain('await scannedAnswer(sys, elsewhere, await settledRunAnswerText(sys, runId))');
        const scanner = functionBodyOf(results, 'scannedAnswer');
        expect(scanner).toContain("await guardEgress(sys, text, { source: 'module-agent-run:answer' })");
        expect(scanner).toContain("if (outcome.blocked || outcome.reviewRequired) return { outcome: 'WITHHELD', text: null };");
        // And not at all when the run read a person's own data outside the module.
        expect(scanner.indexOf('if (readElsewhere)')).toBeGreaterThan(-1);
        expect(scanner.indexOf('if (readElsewhere)')).toBeLessThan(scanner.indexOf('guardEgress('));
    });

    it('the reader itself does not scan, and says so — the caller does', () => {
        // Guards against the OTHER failure: a future edit moving the scan into
        // the reader, leaving the response path believing it is covered twice
        // while a second caller gets none.
        const answerReader = read(A2A_ANSWER);
        expect(answerReader).not.toContain('guardEgress');
    });
});
