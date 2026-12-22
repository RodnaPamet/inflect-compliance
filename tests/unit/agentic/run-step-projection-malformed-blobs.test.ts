/**
 * The run timeline's readers of a step's stored JSON, on the shapes a row
 * this build did not write can carry: a span-derived flag without the basis
 * that goes with it, a compaction with no or a non-object output, a delegation
 * missing its agent or task, a model turn on a marker. Each costs the label or
 * the figure, never the row.
 */
import { compactionOf, delegationOf, modelTurnOf, spanDerivedDecisionOf } from '@/lib/agentic/run-step-projection';

const DIGEST = `sha256:${'a'.repeat(64)}`;

describe('spanDerivedDecisionOf', () => {
    it('needs the INFLECT_SENT basis beside spanDerived, not the flag alone', () => {
        const input = (extra: Record<string, unknown>) => JSON.stringify({ decisionDigest: DIGEST, spanDerived: true, ...extra });
        expect(spanDerivedDecisionOf('MODEL_CALL', input({ inputBasis: 'INFLECT_SENT' }))).toBe(true);
        expect(spanDerivedDecisionOf('MODEL_CALL', input({ inputBasis: 'PROVIDER_REPORTED' }))).toBe(false);
        expect(spanDerivedDecisionOf('MODEL_CALL', input({}))).toBe(false);
    });
});

describe('compactionOf', () => {
    const compaction = JSON.stringify({ purpose: 'compaction', estimatedTokensBefore: 120000 });

    it('keeps the before figure when no output was recorded', () => {
        expect(compactionOf('MODEL_CALL', compaction, null)).toEqual({ estimatedTokensBefore: 120000, estimatedTokensAfter: null });
    });

    it('costs only the after figure when the output is not a JSON object or does not parse', () => {
        for (const output of ['42', 'null', '{broken']) {
            expect(compactionOf('MODEL_CALL', compaction, output)).toEqual({ estimatedTokensBefore: 120000, estimatedTokensAfter: null });
        }
    });

    it('reads a non-finite or missing before figure as null', () => {
        expect(compactionOf('MODEL_CALL', JSON.stringify({ purpose: 'compaction', estimatedTokensBefore: 'many' }), '{"estimatedTokensAfter":9000}')).toEqual({
            estimatedTokensBefore: null,
            estimatedTokensAfter: 9000,
        });
    });

    it('is null for an input that is not a JSON object', () => {
        expect(compactionOf('MODEL_CALL', '"compaction"', null)).toBeNull();
    });
});

describe('delegationOf', () => {
    const delegation = (body: unknown) => delegationOf('TOOL_CALL', 'delegate', JSON.stringify(body));

    it('is null for an input that is JSON null', () => {
        expect(delegationOf('TOOL_CALL', 'task', 'null')).toBeNull();
    });

    it('needs both a named agent and a task id', () => {
        expect(delegation({ taskId: 't-1' })).toBeNull();
        expect(delegation({ agent: '', taskId: 't-1' })).toBeNull();
        expect(delegation({ agent: 'researcher' })).toBeNull();
        expect(delegation({ agent: 'researcher', taskId: '' })).toBeNull();
    });

    it('reads a fromSeq that is not a finite number as null', () => {
        expect(delegation({ agent: 'researcher', taskId: 't-1', fromSeq: '7' })).toEqual({ agent: 'researcher', taskId: 't-1', fromSeq: null });
        expect(delegation({ agent: 'researcher', taskId: 't-1', fromSeq: 7 })).toEqual({ agent: 'researcher', taskId: 't-1', fromSeq: 7 });
    });
});

describe('modelTurnOf', () => {
    it('strips a well-formed turn and keeps the rest of the output in order', () => {
        expect(modelTurnOf('TOOL_CALL', JSON.stringify({ result: 'ok', modelTurn: { segment: 0, call: 2 }, n: 1 }))).toEqual({
            modelTurn: { segment: 0, call: 2 },
            outputJson: '{"result":"ok","n":1}',
        });
    });
});
