/**
 * A MODEL CALL WHOSE STREAM IS DROPPED STILL ENDS ITS SPAN (6.6d).
 *
 * A span that never ends is never sent, so the one call an operator is looking
 * for would be the one missing. The runtime reads a call to its settled reply, on
 * an abort and on a shutdown too (`telemetry-spans.test.ts`). It does not where
 * something between two pieces of the answer throws, for example the write of a
 * piece to the runtime's own store: then the stream is given back unread, and no
 * operation of that call is ever intercepted again. No script of a model gets
 * there, so the runtime is left out here and the interceptor is called by hand,
 * with the operations in the order the runtime sends them.
 */
import { jest } from '@jest/globals';
import type { FlueExecutionContext, FlueExecutionInterceptor, FlueExecutionOperation } from '@flue/runtime';
import { SpanStatusCode } from '@opentelemetry/api';

import { SpansInMemory } from '../helpers/spans-in-memory';

const spans = new SpansInMemory();
let interceptor: FlueExecutionInterceptor;

beforeAll(async () => {
    spans.start();
    jest.unstable_mockModule('@flue/runtime', () => ({
        instrument: (it: { interceptor: FlueExecutionInterceptor }) => {
            interceptor = it.interceptor;
            return async () => {};
        },
    }));
    const { installFlueTelemetry } = await import('@/lib/agentic/flue/telemetry');
    installFlueTelemetry();
});
afterAll(() => spans.stop());

const ctx = { instanceId: 'dropped', operationId: 'op_1' } as FlueExecutionContext;
const agent = { type: 'agent', operationId: 'op_1', operationKind: 'prompt' } as FlueExecutionOperation;

it('the agent operation around it ends the call as stopped, before it ends itself', async () => {
    const call = { type: 'model', turnId: 'turn_1' } as FlueExecutionOperation;
    const lost = new RangeError('the store is full');
    const run = interceptor(agent, ctx, async () => {
        // The stream is opened, one piece of it is read, and it is given back.
        await interceptor(call, ctx, async () => ({}));
        await interceptor(call, ctx, async () => ({ value: { type: 'text_delta' }, done: false }));
        await interceptor(call, ctx, async () => undefined);
        expect(spans.leftOpen()).toEqual(['invoke_agent', 'chat']);
        throw lost;
    });
    await expect(run).rejects.toBe(lost);

    expect(spans.leftOpen()).toEqual([]);
    expect(spans.all().map((s) => [s.name, s.status, s.attributes['error.type']])).toEqual([
        ['chat', { code: SpanStatusCode.UNSET }, undefined],
        ['invoke_agent', { code: SpanStatusCode.ERROR }, 'RangeError'],
    ]);
});
