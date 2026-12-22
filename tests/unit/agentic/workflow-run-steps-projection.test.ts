/**
 * #3472 — the step projection, now shared by three surfaces.
 *
 * It used to live inline in `/agents/runs/[runId]/page.tsx`, where the only
 * thing covering it was a rendered test that CONSTRUCTED `RunStepRow` objects
 * by hand — so the projection itself, the part that decides which column wins
 * and which proposals belong to which step, was never executed by a test. Now
 * that a route and an SSE tail read it too, that is the gap worth closing.
 *
 * Pure: no database, no context, no workflow registry lookup. Every case below
 * is a decision the function makes rather than a shape it passes through.
 */
import {
    projectRunSteps,
    decisionDigestOf,
    isLiveRunStatus,
    modelTurnOf,
    withholdStepText,
    type ProjectableStep,
    type ProjectableProposal,
} from '@/lib/agentic/run-step-projection';

const AT = new Date('2026-10-14T00:00:00.000Z');

function step(over: Partial<ProjectableStep> = {}): ProjectableStep {
    return {
        id: 's1', seq: 0, kind: 'READ', status: 'DONE',
        toolCalled: 'get_framework_status',
        inputJson: null, outputJson: null,
        guardVerdict: null, guardRuleIds: [], costTokens: null,
        at: AT, actorUserId: null,
        ...over,
    };
}

function proposal(over: Partial<ProjectableProposal> = {}): ProjectableProposal {
    return { id: 'p1', kind: 'EXTERNAL_WRITE', status: 'PENDING', guardVerdict: 'CLEAN', stepSeq: 0, ...over };
}

describe('projectRunSteps', () => {
    it('groups SEVERAL proposals onto the step that queued them', () => {
        // One `buildItems` can produce many, which is exactly why
        // `AgentProposal.stepSeq` carries no unique constraint. A lookup that
        // took the first match would pass any single-proposal fixture.
        const [row] = projectRunSteps(undefined, [step()], [
            proposal({ id: 'p1' }),
            proposal({ id: 'p2' }),
        ]);
        expect(row.proposals.map((p) => p.id)).toEqual(['p1', 'p2']);
    });

    it('puts each proposal on its OWN step, not on all of them', () => {
        const rows = projectRunSteps(undefined, [step({ seq: 0 }), step({ id: 's2', seq: 1 })], [
            proposal({ id: 'p0', stepSeq: 0 }),
            proposal({ id: 'p1', stepSeq: 1 }),
        ]);
        expect(rows[0].proposals.map((p) => p.id)).toEqual(['p0']);
        expect(rows[1].proposals.map((p) => p.id)).toEqual(['p1']);
    });

    it('drops a proposal that names NO step rather than attaching it to seq 0', () => {
        // `stepSeq: null` is a proposal nothing in the run claims. Grouping it
        // under `0` would hang somebody else's write on the first step.
        const [row] = projectRunSteps(undefined, [step()], [proposal({ stepSeq: null })]);
        expect(row.proposals).toEqual([]);
    });

    it('a step with no proposals gets an empty list, never undefined', () => {
        const [row] = projectRunSteps(undefined, [step()], []);
        expect(row.proposals).toEqual([]);
    });

    it('serialises `at` as an ISO string, because a Date does not survive the wire', () => {
        const [row] = projectRunSteps(undefined, [step()], []);
        expect(row.at).toBe('2026-10-14T00:00:00.000Z');
    });

    it('carries the recorded tool, and derives a scope from it', () => {
        const [row] = projectRunSteps(undefined, [step()], []);
        expect(row.tool).toBe('get_framework_status');
        expect(row.scope).not.toBeNull();
    });

    it('a step that names no tool has a NULL scope, not a "NONE" rung', () => {
        // A synthesis reaches no tenant data by construction. A chip reading
        // NONE there would imply a rung was evaluated when none was.
        const [row] = projectRunSteps(undefined, [step({ kind: 'SYNTHESIS', toolCalled: null })], []);
        expect(row.tool).toBeNull();
        expect(row.scope).toBeNull();
    });

    it('keeps NULL and CLEAN as different guard facts', () => {
        const [nullish] = projectRunSteps(undefined, [step({ guardVerdict: null })], []);
        const [clean] = projectRunSteps(undefined, [step({ guardVerdict: 'CLEAN' })], []);
        expect(nullish.guardVerdict).toBeNull();
        expect(clean.guardVerdict).toBe('CLEAN');
    });

    it('passes inputJson through VERBATIM, malformed or not', () => {
        // The client renders it as text inside a disclosure and never
        // interprets it; a parse here would move a malformed blob's failure
        // from a collapsed panel to the whole page.
        const raw = '{not valid json';
        const [row] = projectRunSteps(undefined, [step({ inputJson: raw })], []);
        expect(row.inputJson).toBe(raw);
        expect(row.decisionDigest).toBeNull();
    });
});

describe('withholdStepText — a step for a reader who may not see the run’s text', () => {
    const withheld = (over: Partial<ProjectableStep>) => projectRunSteps(undefined, [withholdStepText(step(over))], [])[0];

    it('keeps what ran and how it ended, and neither what was asked nor what came back', () => {
        const row = withheld({
            kind: 'TOOL_CALL', toolCalled: 'crm_list_deals', guardVerdict: 'CLEAN', costTokens: 12,
            inputJson: '{"search":"Osprey"}', outputJson: '{"result":"Osprey"}',
        });
        expect(row).toMatchObject({
            tool: 'crm_list_deals', status: 'DONE', guardVerdict: 'CLEAN', costTokens: 12,
            inputJson: null, outputJson: null, textWithheld: true,
        });
    });

    it('a step that recorded no text has none to withhold', () => {
        expect(withheld({ kind: 'TOOL_CALL' }).textWithheld).toBe(false);
        expect(projectRunSteps(undefined, [step({ inputJson: '{}' })], [])[0].textWithheld).toBe(false);
    });

    it('a delegation keeps the sub-agent’s name and its span, never the task', () => {
        const row = withheld({
            kind: 'TOOL_CALL', toolCalled: 'delegate',
            inputJson: JSON.stringify({ agent: 'reader', fromSeq: 4, taskId: 'tu_1', prompt: 'Read Osprey' }),
        });
        expect(row.inputJson).not.toContain('Osprey');
        expect(row.delegation).toMatchObject({ agent: 'reader' });
    });

    it('a kept member that holds prose is dropped with the rest', () => {
        const row = withheld({
            kind: 'TOOL_CALL', toolCalled: 'delegate',
            inputJson: JSON.stringify({ agent: 'the Osprey buyout deal', taskId: 'tu_1' }),
        });
        expect(row.inputJson).toBe('{"taskId":"tu_1"}');
    });

    it('a failed step keeps the model turn it belongs to, not its error', () => {
        const turn = { segment: 4, call: 2 };
        const row = withheld({
            kind: 'TOOL_CALL', status: 'FAILED',
            outputJson: JSON.stringify({ modelTurn: turn, error: 'Osprey not found' }),
        });
        expect(row).toMatchObject({ modelTurn: turn, outputJson: null, textWithheld: true });
    });

    it('a model call records counts and digests, so it stays whole', () => {
        const inputJson = JSON.stringify({ decisionDigest: `sha256:${'a'.repeat(64)}` });
        const row = withheld({ kind: 'MODEL_CALL', toolCalled: null, inputJson });
        expect(row).toMatchObject({ inputJson, textWithheld: false });
        expect(row.decisionDigest).toBe(`sha256:${'a'.repeat(64)}`);
    });
});

describe('decisionDigestOf', () => {
    const DIGEST = `sha256:${'a'.repeat(64)}`;

    it('reads a well-formed digest back', () => {
        expect(decisionDigestOf(JSON.stringify({ decisionDigest: DIGEST }))).toBe(DIGEST);
    });

    it('refuses anything that is not sha256:<64 hex>', () => {
        // SHAPE-checked, not merely present: this value goes into a query
        // string, and the decisions page can do nothing with another shape.
        for (const bad of [
            'sha256:short',
            `sha256:${'g'.repeat(64)}`,
            `md5:${'a'.repeat(64)}`,
            'a'.repeat(64),
            `sha256:${'a'.repeat(65)}`,
        ]) {
            expect(decisionDigestOf(JSON.stringify({ decisionDigest: bad }))).toBeNull();
        }
    });

    it('returns null for a non-string, a missing field, a non-object and null input', () => {
        expect(decisionDigestOf(JSON.stringify({ decisionDigest: 42 }))).toBeNull();
        expect(decisionDigestOf(JSON.stringify({}))).toBeNull();
        expect(decisionDigestOf(JSON.stringify('a string'))).toBeNull();
        expect(decisionDigestOf(null)).toBeNull();
    });

    it('swallows a parse failure rather than throwing into the page', () => {
        expect(decisionDigestOf('{')).toBeNull();
    });
});

describe('modelTurnOf — which model call issued a Flue tool call (task 9)', () => {
    const TURN = { segment: 4, call: 2 };

    it('lifts the turn out of a FAILED step and leaves the stored output byte for byte as it was', () => {
        const before = JSON.stringify({ error: 'ai_guard_flagged: a tool result was flagged' });
        const stored = JSON.stringify({ error: 'ai_guard_flagged: a tool result was flagged', modelTurn: TURN });
        expect(modelTurnOf('TOOL_CALL', stored)).toEqual({ modelTurn: TURN, outputJson: before });
    });

    it('a DONE step whose output was only the turn reads as no output, as before the turn was recorded', () => {
        expect(modelTurnOf('TOOL_CALL', JSON.stringify({ modelTurn: TURN }))).toEqual({ modelTurn: TURN, outputJson: null });
    });

    it('a delegation refused on re-entry keeps its refusal code', () => {
        const stored = JSON.stringify({ refused: 'ai_guard_blocked', modelTurn: TURN });
        expect(modelTurnOf('TOOL_CALL', stored)).toEqual({
            modelTurn: TURN,
            outputJson: JSON.stringify({ refused: 'ai_guard_blocked' }),
        });
    });

    it('reads NOTHING on any other kind, and passes its output through untouched', () => {
        const stored = JSON.stringify({ modelTurn: TURN });
        expect(modelTurnOf('MODEL_CALL', stored)).toEqual({ modelTurn: null, outputJson: stored });
        expect(modelTurnOf('READ', stored)).toEqual({ modelTurn: null, outputJson: stored });
    });

    it.each([
        ['no turn recorded (an older row, the Tool Runner)', JSON.stringify({ error: 'x' })],
        ['a call numbered from 0', JSON.stringify({ modelTurn: { segment: 0, call: 0 } })],
        ['a negative segment', JSON.stringify({ modelTurn: { segment: -1, call: 1 } })],
        ['a fractional call', JSON.stringify({ modelTurn: { segment: 0, call: 1.5 } })],
        ['a string', JSON.stringify({ modelTurn: '0.1' })],
        ['an extra member', JSON.stringify({ modelTurn: { segment: 0, call: 1, x: 1 } })],
        ['an array output', JSON.stringify([{ modelTurn: TURN }])],
        ['malformed JSON', '{"modelTurn":'],
    ])('%s: no turn, and the stored output untouched', (_label, stored) => {
        expect(modelTurnOf('TOOL_CALL', stored)).toEqual({ modelTurn: null, outputJson: stored });
    });

    it('projectRunSteps carries the turn on its own field and the output without it', () => {
        const [row] = projectRunSteps(undefined, [
            step({ kind: 'TOOL_CALL', toolCalled: 'list_controls', outputJson: JSON.stringify({ modelTurn: TURN }) }),
        ], []);
        expect(row.modelTurn).toEqual(TURN);
        expect(row.outputJson).toBeNull();
        const [plain] = projectRunSteps(undefined, [step({ kind: 'TOOL_CALL', toolCalled: 'list_controls' })], []);
        expect(plain.modelTurn).toBeNull();
    });
});

describe('isLiveRunStatus', () => {
    it('a run that can still produce steps is live', () => {
        // THE REAL ENUM, and this list used to carry `PENDING` as well — a
        // status `WorkflowRunStatus` does not have. It typechecked because the
        // set was plain strings, so the test asserted a fact about a state no
        // row can hold. #3484 found it when the same list had to be a Prisma
        // `in:` filter, which refuses a non-member. The authoritative list and
        // the test that pins it to the generated enum both live in
        // `run-concurrency.ts` now.
        for (const s of ['RUNNING', 'AWAITING_APPROVAL', 'PAUSED']) {
            expect(isLiveRunStatus(s)).toBe(true);
        }
    });

    it('a terminal run is not — the tail closes and replay takes over', () => {
        for (const s of ['COMPLETED', 'FAILED', 'ABORTED']) {
            expect(isLiveRunStatus(s)).toBe(false);
        }
    });

    it('an unrecognised status is NOT live — a tail must not hold a connection for a state it cannot read', () => {
        // Fails closed on purpose. The alternative, treating unknown as live,
        // holds a database poll open forever for a status somebody added
        // without telling this module.
        expect(isLiveRunStatus('SOMETHING_NEW')).toBe(false);
    });
});
