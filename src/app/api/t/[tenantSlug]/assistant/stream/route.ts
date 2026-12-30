/**
 * The assistant's streaming surface (#3809).
 *
 * BESIDE `/assistant/ask`, not instead of it. That route returns a finished
 * answer and has callers depending on that contract, so it is untouched.
 *
 * ═══ NODE RUNTIME, NOT EDGE ═══
 *
 * `notifications/stream/route.ts` solved this once and states why: "Edge
 * Functions terminate after ~15s of idle connection time on most providers."
 * An assistant turn routinely exceeds that while a tool call is in flight, so
 * Edge would cut the connection mid-answer.
 *
 * The transport shape below is that route's, deliberately: the `closed` flag
 * and `safeEnqueue` (a client disconnecting MID-FLUSH throws on `enqueue`), the
 * initial comment because "EventSource doesn't fire `onopen` for some browsers
 * until at least one byte has been received", the heartbeat, the idempotent
 * cleanup, and `X-Accel-Buffering: no` — without which "nginx / Cloud Run
 * buffer SSE bytes and the client doesn't see them until the buffer fills".
 *
 * ═══ WHAT IS DELIBERATELY *NOT* COPIED FROM IT ═══
 *
 * That route authenticates with `getLegacyCtx` and leans on middleware for the
 * 401 surface. This one uses `requirePermission`, which ENFORCES and writes the
 * `AUTHZ_DENIED` audit row on denial — its own contract says so. The two
 * concerns live in the same 128 lines there, and only the transport half is the
 * reference.
 *
 * Gated on the same keys as `/assistant/ask` exactly, and then on the one
 * function that says who has the assistant (`requireAssistantAccess`, Islestone
 * module 6.4d). Match or tighten, never loosen: a streaming surface easier to
 * reach than the POST it mirrors would be a privilege escalation introduced by
 * a transport change. That function is asked HERE as well as in the turn, so
 * that a person without the assistant is refused as a request, before a slot
 * is taken, and not by a sentence in a stream.
 *
 * A turn outlives the check that admitted it, so `guardStream` asks again
 * before an event is sent once the last answer is a few seconds old. Access
 * withdrawn mid-turn cuts the turn with a reason, and aborts the model call.
 * What is asked is whether the person still has ALL the turn began with, since
 * an Editor made a Viewer may still have an assistant of a narrower kind.
 */
import { NextRequest } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { streamAuthority } from '@/app-layer/stream-authority';
import { AskAssistantSchema, streamAssistant } from '@/app-layer/usecases/assistant';
import { parseJsonBody } from '@/lib/validation/route';
import { sseComment, sseData, type AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import type { SaidSentence } from '@/app-layer/ai/assistant/sentences';
import { acquireStreamSlot } from '@/app-layer/ai/assistant/stream-capacity';
import { guardStream } from '@/lib/http/stream-guard';
import { coversAccess } from '@/lib/modules/assistant-access';
import { assistantAccessOf, requireAssistantAccess } from '@/lib/server/assistant-access.server';

// Same two declarations the notifications stream carries, for the same reasons.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Matches the notifications stream, which is tuned against the same proxies. */
const HEARTBEAT_INTERVAL_MS = 25_000;

const ACCESS_CHANGED: SaidSentence = {
    text: 'Your access to this workspace has changed, so the assistant stopped this turn.',
    sentence: { code: 'ACCESS_CHANGED' },
};
const ACCESS_UNCONFIRMED: SaidSentence = {
    text: 'Your access could not be confirmed just now, so the assistant stopped this turn. Try again shortly.',
    sentence: { code: 'ACCESS_UNCONFIRMED' },
};

const encoder = new TextEncoder();

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>({ keys: ['controls.view', 'crm.view', 'erp.bank_view', 'pm.view'], mode: 'any' }, async (req, _a, ctx) => {
        const opened = await requireAssistantAccess(ctx);
        const body = await parseJsonBody(req as NextRequest, AskAssistantSchema);
        const stillAllowed = await streamAuthority(ctx, req, async (current) => coversAccess(await assistantAccessOf(current), opened));

        // CAPACITY BEFORE ANY WORK. A refusal must not first spend a model call,
        // and it must name the binding term — one tenant being noisy and the
        // process being full need different operator actions.
        // The cut callback is registered WITH the lease, so the set of open
        // streams and the set of cuttable streams are one population — see
        // `stream-capacity.ts`. It is filled in once the stream exists, because
        // the slot has to be taken before any work (including building the
        // stream) so a refusal costs nothing.
        const cut: { fire?: (said: SaidSentence) => void } = {};
        // The one cutter is the process going down (`observability/shutdown.ts`).
        const lease = acquireStreamSlot(ctx.tenantId, (reason) =>
            cut.fire?.({ text: reason, sentence: { code: 'SHUTDOWN' } }),
        );
        if (lease === 'TENANT_AT_CAPACITY' || lease === 'PROCESS_AT_CAPACITY') {
            const reason =
                lease === 'TENANT_AT_CAPACITY'
                    ? 'Too many assistant conversations are open for your organisation right now. Close one and try again.'
                    : 'The assistant is at capacity on this server right now. Try again shortly.';
            // 429 with a BODY the client can render, rather than an empty
            // stream: the whole point of #3826 is that a refusal must never
            // look like a hang, and that applies to being refused the stream
            // itself just as much as to a guard verdict inside one.
            //
            // The STANDARD error envelope (#5170): the client reads
            // `error.message`, as it does for every other refusal, and a bare
            // string under `error` fell through to "The assistant is
            // unavailable (429)" — the reason never reached the person.
            return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: reason }, reason: lease }), {
                status: 429,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        // Hoisted out of `start` so `cancel`, its sibling, can reach it.
        let abandon: (() => void) | undefined;

        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                // Two flags: `closed` is "do not write", `torn` is "the timers
                // and the lease are gone". A failed write is only the first,
                // and must not read as the second.
                let closed = false;
                let torn = false;

                const safeEnqueue = (chunk: string): void => {
                    if (closed) return;
                    try {
                        controller.enqueue(encoder.encode(chunk));
                    } catch {
                        // Torn down mid-flush — the client went away between the
                        // check and the write. Drop the chunk and stop the turn.
                        abandon?.();
                    }
                };

                const send = (event: AssistantStreamEvent): void => safeEnqueue(sseData(event));

                const guard = guardStream({
                    stream: 'assistant',
                    stillAllowed,
                    onEnd: (reason) => cut.fire?.(reason === 'refused' ? ACCESS_CHANGED : ACCESS_UNCONFIRMED),
                });
                const emit = (event: AssistantStreamEvent): void => guard.deliver(() => send(event));

                // One byte up front so the client's `onopen` fires.
                safeEnqueue(sseComment('connected'));

                const heartbeat = setInterval(() => safeEnqueue(sseComment('hb')), HEARTBEAT_INTERVAL_MS);
                // UNREF'd, and this is not test hygiene — it is the same
                // concern as shutdown stage 3b. A heartbeat exists to keep a
                // CONNECTION warm; it must never be the reason the PROCESS
                // stays alive. Without this, an open stream holds the event
                // loop for up to HEARTBEAT_INTERVAL_MS past the point where
                // everything else has finished, which is exactly the delay
                // that stage's "cut the streams" step is there to avoid.
                //
                // Found the hard way: CI shard 4/6 passed all 5305 tests and
                // then sat for 21 minutes until the job timed out, with
                // "Jest did not exit one second after the test run has
                // completed" as the only clue.
                heartbeat.unref?.();

                // ONE abort controller for the turn, so a client disconnect
                // reaches the provider's `fetch` (#3825). Without this an
                // abandoned tab keeps generating tokens the tenant pays for.
                const abort = new AbortController();

                const cleanup = (): void => {
                    if (torn) return;
                    torn = true;
                    closed = true;
                    clearInterval(heartbeat);
                    guard.stop();
                    lease.release();
                    try {
                        controller.close();
                    } catch {
                        // Already closed upstream — fine.
                    }
                };

                // Nobody is reading any more. Abort the upstream call FIRST,
                // then tear down.
                abandon = () => {
                    abort.abort();
                    cleanup();
                };

                // SIGTERM reaches here (#3827), and so does access withdrawn
                // mid-turn. The user gets a reason rather than a dead socket,
                // and the upstream call is aborted so the tenant stops paying
                // for tokens nobody will read. Sent directly: these are words
                // about the stream, never workspace data.
                cut.fire = ({ text, sentence }) => {
                    send({ type: 'refusal', reason: text, sentence });
                    send({ type: 'done', truncatedAny: false });
                    abandon?.();
                };

                // The browser's TCP FIN surfaces here as `abort` on the request
                // signal.
                req.signal.addEventListener('abort', abandon);

                void streamAssistant(ctx, body, { emit, signal: abort.signal })
                    .catch(() => {
                        // `streamAssistant` already emits a refusal or halt for
                        // every outcome a user should see. Reaching here means
                        // something unexpected threw, and the honest end is a
                        // refusal rather than a silent close — an empty stream
                        // is indistinguishable from a crash.
                        //
                        // It does NOT claim "nothing was created" (#3882). Since
                        // the loop may propose, a turn can have queued a row and
                        // then fallen over on its way to saying so. Telling the
                        // user nothing happened is the one error that cannot be
                        // walked back: they ask again and it queues twice.
                        emit({
                            type: 'refusal',
                            reason:
                                'The assistant could not complete this turn. If you asked it to ' +
                                'raise something, check the agent-proposals review queue before ' +
                                'asking again — it may already be there.',
                            sentence: { code: 'NOT_COMPLETED' },
                        });
                        // `done` AFTER the refusal, so there is exactly ONE
                        // terminal signal whichever path ends the turn. Without
                        // it a client cannot tell "finished" from "connection
                        // still open, nothing more coming yet" — which is the
                        // reason `done` exists at all, and `streamAssistant`
                        // already emits it on its own refusal path. A test
                        // caught this route's catch being the one exception.
                        emit({ type: 'done', truncatedAny: false });
                    })
                    // What the turn emitted last may still be waiting for the
                    // guard's answer; closing first would drop it.
                    .then(() => guard.settled())
                    .finally(cleanup);
            },
            cancel() {
                // The consumer let go without an abort on the request signal.
                // The model call has to stop and the lease has to come back, or
                // capacity leaks upward.
                abandon?.();
                lease.release();
            },
        });

        return new Response(stream, {
            status: 200,
            headers: {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                // Without this, nginx / Cloud Run buffer SSE bytes until the
                // buffer fills and the client sees nothing meanwhile.
                'X-Accel-Buffering': 'no',
                Connection: 'keep-alive',
            },
        });
    }),
);
