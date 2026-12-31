'use client';

/**
 * The client half of the SSE turn (#3848, #3849, #3850).
 *
 * ═══ WHY `fetch` + A READER, NOT `EventSource` ═══
 *
 * `EventSource` can only issue a GET and cannot set headers, and this turn is
 * a POST with a JSON body (the question plus the page context). It also
 * reconnects automatically, which is wrong for a metered turn: a dropped
 * connection would silently start a SECOND billed turn, and the user would
 * see the answer restart with no indication they had paid twice.
 */

import { useCallback, useRef, useState } from 'react';

import type { AnswerAttachment } from '@/app-layer/ai/assistant/attachment-types';
import type { AnswerRecords } from '@/app-layer/ai/assistant/records';
import { knownSentence, type AssistantSentence } from '@/app-layer/ai/assistant/sentences';
import type { AnswerProposal, AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import type { AssistantHistoryTurn } from '@/app-layer/ai/assistant/limits';
import { LIVE_QUESTION_STATUSES, QUESTION_POLL_MS, type AskResult } from '@/components/agentic/question-run';
import { apiErrorMessage } from '@/lib/api-error';

/** What the UI needs to render, accumulated from the event stream. */
export interface AssistantTurnState {
    /** The phase, for the "what is it doing" line. A silent pause reads as a hang. */
    phase: 'idle' | 'thinking' | 'calling' | 'answering' | 'done';
    /** The tool currently being called, named — #3848 asks for the NAME, not a spinner. */
    callingTool: string | null;
    /** Tools called this turn, in order, with how each ended. */
    calls: ReadonlyArray<{ name: string; ok: boolean; truncated: boolean }>;
    answer: string | null;
    /**
     * The server's seal on `answer` (#5054), kept so the answer can go back as
     * history without being re-scanned as the person's own text. Never shown.
     */
    answerSeal: string | null;
    /** What the sheet words `answer` from, when the server composed it (Islestone module 6.4a). `null` shows the text. */
    answerSentence: AssistantSentence | null;
    /** The held modules' pages `answer` names, as the server said them. */
    pages: readonly string[];
    /** The held modules' records `answer` names: what may be linked in it, and drawn below it. */
    records: readonly AnswerRecords[];
    /** The keys, dates and figures in `answer` that stand in nothing the assistant read for it (gate H7). */
    notRead: readonly string[];
    /** The charts and files the answer came with. */
    attachments: readonly AnswerAttachment[];
    /** Of a saved turn: charts and files that were too large to keep with it. */
    attachmentsLeftOut: number;
    /** What became of saving this turn: the days it is kept, or that it could not be saved. `null` where nothing is saved. */
    saved: { readonly keepDays: number } | 'failed' | null;
    /** What the person said in this question that is now remembered. Never of a saved chat. */
    remembered: ReadonlyArray<{ readonly id: string; readonly text: string; readonly undone?: boolean }>;
    /** A refusal and its reason (#3849). Distinct from an error. */
    refusal: string | null;
    /** The same for `refusal`, or for `error` where the server refused before a stream began. */
    refusalSentence: AssistantSentence | null;
    /** A bound was hit and the turn stopped early. */
    halt: string | null;
    /** Which bound, the number `halt` names, and the records the content guard flagged, by their keys. */
    haltedBy: { outcome: string; limit: number | null; flagged: readonly string[] } | null;
    /**
     * Any tool result was truncated (#3850). Surfaced separately from the
     * per-call flag so the answer can be labelled even when the user has not
     * expanded the call list.
     */
    truncatedAny: boolean;
    /** A transport failure. NOT a refusal — the distinction is the point. */
    error: string | null;
    /**
     * The stream ended before any event arrived (#5054). A flag rather than a
     * sentence in `error`, so the sheet says it in the person's language.
     */
    connectionClosed: boolean;
    /**
     * The proposals this turn queued or quarantined (#3847; every one of them
     * since 6.4c of the PM module).
     *
     * `status` is kept verbatim from the server rather than reduced to a
     * boolean here. The UI's one hard rule is that a quarantined proposal is
     * never called queued, and collapsing the status at the edge of the
     * client is where that rule would get lost.
     */
    proposals: readonly AnswerProposal[];
    /**
     * The person pressed Stop, or closed the sheet, before the turn finished.
     *
     * A turn of its own phase, `done`, so the input is usable again: before
     * #5054 an abort left the phase where it was, and Stop kept showing over a
     * disabled input with nothing left to stop.
     */
    stopped: boolean;
    /**
     * Why a turn put to an agent ended without a whole answer and without a
     * refusal. `unfinished` may stand beside text: a run that failed or was
     * stopped leaves what the model had said by then, which is not its answer.
     * `gone` and `unread` are of a saved chat alone: the run is no longer there
     * to read, or could not be read just now.
     * Never set for the assistant's own.
     */
    agentEnd: 'withoutTools' | 'withoutAnswer' | 'unfinished' | 'timedOut' | 'unreachable' | 'gone' | 'unread' | null;
}

/** An agent the person may ask in place of the assistant. */
export interface AskableAgent {
    readonly id: string;
    readonly name: string;
}

/** One question in the conversation, and what came back for it. */
export interface AssistantTurn {
    readonly id: number;
    /** Exactly as sent. Rendered as React text, line breaks kept. */
    readonly question: string;
    /** The agent it was put to, or `null` for the assistant. */
    readonly agent: AskableAgent | null;
    readonly state: AssistantTurnState;
    /** It was brought back from a saved chat, so it is in it. */
    readonly resumed?: boolean;
}

/** Whether something was answered here that is in no saved chat: saving failed, or was off. */
export const hasUnsavedAnswer = (turns: readonly AssistantTurn[]): boolean =>
    turns.some((turn) => isHistoryEligible(turn) && !turn.resumed && (turn.state.saved === null || turn.state.saved === 'failed'));

/** A saved chat as the server sends it (`OpenedChat`), with its times as text. */
export interface OpenedChatWire {
    readonly id: string;
    readonly lastTurnAt: string;
    readonly earlier: number;
    readonly turns: ReadonlyArray<{
        readonly question: string;
        readonly events: readonly AssistantStreamEvent[];
        readonly agent: { readonly id: string; readonly name: string | null; readonly runId: string } | null;
    }>;
}

const IDLE: AssistantTurnState = {
    phase: 'idle',
    callingTool: null,
    calls: [],
    answer: null,
    answerSeal: null,
    answerSentence: null,
    pages: [],
    records: [],
    notRead: [],
    attachments: [],
    attachmentsLeftOut: 0,
    saved: null,
    remembered: [],
    refusal: null,
    refusalSentence: null,
    halt: null,
    haltedBy: null,
    truncatedAny: false,
    error: null,
    connectionClosed: false,
    proposals: [],
    stopped: false,
    agentEnd: null,
};

/**
 * May this turn go to the server as history (#5054)?
 *
 * Only a turn that finished with an answer the person saw. A refused, failed
 * or stopped turn never does, so a guard refusal cannot carry over into later
 * requests, and a turn the person abandoned is not presented to the model as
 * something it said. A proposal turn qualifies, but only its sentence is ever
 * sent: the proposal's id and status stay in the browser.
 *
 * An agent's answer never does. It carries no seal, so the assistant would read
 * it as the person's own words, and refuse them for what the agent wrote.
 */
export function isHistoryEligible(turn: AssistantTurn): boolean {
    const s = turn.state;
    return (
        turn.agent === null &&
        s.phase === 'done' &&
        !s.stopped &&
        s.refusal === null &&
        s.error === null &&
        !s.connectionClosed &&
        s.answer !== null &&
        /\S/.test(s.answer)
    );
}

/** The question and answer of an eligible turn, the answer's seal when it has one, and nothing else. */
export function historyTurnOf(turn: AssistantTurn): AssistantHistoryTurn {
    const seal = turn.state.answerSeal;
    return {
        question: turn.question,
        answer: turn.state.answer ?? '',
        ...(seal === null ? {} : { answerSeal: seal }),
    };
}

const savedOf = (saved: { chatId: string | null; keepDays: number }): AssistantTurnState['saved'] =>
    saved.chatId === null ? 'failed' : { keepDays: saved.keepDays };

/**
 * Apply one event.
 *
 * A pure reducer, exported so the rendered tests can drive every event type
 * without a server, a stream, or a fake `fetch`. The alternative — asserting
 * on the hook through a mocked transport — tests the mock's framing as much as
 * the reducer, and the framing is the part least likely to be wrong.
 */
export function applyAssistantEvent(
    state: AssistantTurnState,
    event: AssistantStreamEvent,
): AssistantTurnState {
    switch (event.type) {
        case 'thinking':
            return { ...state, phase: 'thinking' };
        case 'tool_call':
            return { ...state, phase: 'calling', callingTool: event.name };
        case 'tool_result':
            return {
                ...state,
                // The call is finished, so nothing is "currently" being called.
                // Leaving the name set would keep "Reading controls…" on screen
                // while the model is composing.
                callingTool: null,
                phase: 'thinking',
                calls: [
                    ...state.calls,
                    { name: event.name, ok: event.ok, truncated: event.truncated },
                ],
                truncatedAny: state.truncatedAny || event.truncated,
            };
        case 'answer':
            return {
                ...state,
                phase: 'answering',
                answer: event.text,
                answerSeal: typeof event.seal === 'string' ? event.seal : null,
                answerSentence: knownSentence(event.sentence),
                pages: event.pages ?? [],
                callingTool: null,
                // A server of the release before names the first alone, and no module: the queue decides that one.
                proposals: event.proposals ?? (event.proposal ? [event.proposal] : []),
            };
        case 'records':
            return { ...state, records: event.records };
        case 'notRead':
            return { ...state, notRead: event.said };
        case 'attachments':
            return { ...state, attachments: event.attachments, attachmentsLeftOut: event.leftOut ?? 0 };
        case 'remembered':
            return { ...state, remembered: [...state.remembered, { id: event.id, text: event.text }] };
        case 'saved':
            return { ...state, saved: savedOf(event) };
        case 'refusal':
            return {
                ...state,
                phase: 'answering',
                refusal: event.reason,
                refusalSentence: knownSentence(event.sentence),
                callingTool: null,
            };
        case 'halt':
            return { ...state, halt: event.notice, haltedBy: { outcome: event.outcome, limit: event.limit ?? null, flagged: event.flagged ?? [] } };
        case 'done':
            return {
                ...state,
                phase: 'done',
                callingTool: null,
                // The terminal event is authoritative about truncation: a
                // result can be truncated by the loop's byte cap after the
                // per-call flag was already sent.
                truncatedAny: state.truncatedAny || event.truncatedAny,
            };
        default:
            // An event type this client does not know about. Ignored rather
            // than treated as an error, which is what lets the server add one
            // without breaking older clients.
            return state;
    }
}

/** An agent's run, once it has settled, as a turn. */
export function agentTurnState(state: AssistantTurnState, run: AskResult): AssistantTurnState {
    const answer = run.catalogueWasEmpty ? null : run.answer;
    return {
        ...state,
        phase: 'done',
        answer,
        calls: run.toolCalls.flatMap((c) => (c.tool === null ? [] : [{ name: c.tool, ok: c.outcome === 'DONE', truncated: false }])),
        agentEnd: run.catalogueWasEmpty
            ? 'withoutTools'
            : run.status !== 'COMPLETED'
              ? 'unfinished'
              : answer === null
                ? 'withoutAnswer'
                : null,
    };
}

/**
 * How often an agent's run is asked for, and for how long: quickly for the
 * first minute, then every five seconds, about ten minutes in all. A count and
 * not a deadline, so no clock is read (`hydration-clock-in-render`).
 */
const QUICK_POLLS = Math.ceil(60_000 / QUESTION_POLL_MS);
const SLOW_POLL_MS = 5_000;
/** How often the answer of an agent in a saved chat is asked for where it does not arrive. */
const SAVED_ANSWER_READS = 4;
const AGENT_POLLS_MAX = QUICK_POLLS + Math.ceil(540_000 / SLOW_POLL_MS);

/** Parse one SSE `data:` payload. Returns null for anything unreadable. */
export function parseSseData(block: string): AssistantStreamEvent | null {
    const dataLines = block
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim());
    if (dataLines.length === 0) return null;
    try {
        const parsed: unknown = JSON.parse(dataLines.join('\n'));
        if (typeof parsed !== 'object' || parsed === null) return null;
        if (typeof (parsed as { type?: unknown }).type !== 'string') return null;
        return parsed as AssistantStreamEvent;
    } catch {
        // A half-delivered frame. Dropping it loses one event; throwing would
        // lose the rest of the turn.
        return null;
    }
}

export interface AskOptions {
    question: string;
    pageContext?: Record<string, unknown>;
    /** Earlier turns to send, already windowed. Omitted from the body when empty. */
    history?: readonly AssistantHistoryTurn[];
    /** The conversation has an answer that is in no saved chat (`hasUnsavedAnswer`). */
    hasUnsaved?: boolean;
}

/**
 * The conversation, held in memory only (#5054).
 *
 * Never written to browser storage: that would leave tenant data at rest in
 * the browser, and the server trusts none of it anyway. It survives closing
 * and reopening the sheet, which stays mounted, and is gone on reload. Where
 * this person's chats are saved, the server has it too, and `resume` brings a
 * saved one back.
 */
export function useAssistantStream(streamUrl: string, questionsUrl: string) {
    const [turns, setTurns] = useState<readonly AssistantTurn[]>([]);
    const abortRef = useRef<AbortController | null>(null);
    const liveIdRef = useRef<number | null>(null);
    const nextIdRef = useRef(1);
    /** The saved chat this conversation is in. */
    const chatRef = useRef<string | null>(null);
    /** Stops reading the answers of a saved chat's agents once it is no longer what is shown. */
    const resumedRef = useRef<AbortController | null>(null);

    /** Apply `fn` to one turn's state. A stopped turn takes no more events. */
    const update = useCallback(
        (id: number, fn: (s: AssistantTurnState) => AssistantTurnState) => {
            setTurns((ts) =>
                ts.map((t) => (t.id === id && !t.state.stopped ? { ...t, state: fn(t.state) } : t)),
            );
        },
        [],
    );

    const cancel = useCallback(() => {
        abortRef.current?.abort();
        abortRef.current = null;
        const live = liveIdRef.current;
        liveIdRef.current = null;
        if (live === null) return;
        // Settled HERE, not by the reader: an aborted fetch returns early and
        // an aborted read is not an error, so nothing else would end the turn.
        update(live, (s) =>
            s.phase === 'done' ? s : { ...s, phase: 'done', callingTool: null, stopped: true },
        );
    }, [update]);

    /** Open a turn. One at a time: a second beside a live one would interleave two answers and bill for both. */
    const begin = useCallback(
        (question: string, agent: AskableAgent | null) => {
            cancel();
            const abort = new AbortController();
            abortRef.current = abort;
            const id = nextIdRef.current;
            nextIdRef.current += 1;
            liveIdRef.current = id;
            setTurns((ts) => [...ts, { id, question, agent, state: { ...IDLE, phase: 'thinking' } }]);
            return {
                abort,
                setState: (fn: (s: AssistantTurnState) => AssistantTurnState) => update(id, fn),
                /** Nothing is live any more, unless a newer turn is. */
                end: () => {
                    if (abortRef.current === abort) abortRef.current = null;
                    if (liveIdRef.current === id) liveIdRef.current = null;
                },
            };
        },
        [cancel, update],
    );

    /**
     * Put the question to an agent: start its run, then ask for the run until
     * it settles. Stopping stops the waiting, not the run, which is the
     * server's by then.
     */
    const askAgent = useCallback(
        async (question: string, agent: AskableAgent) => {
            const { abort, setState, end } = begin(question, agent);
            const { signal } = abort;
            const settle = (over: Partial<AssistantTurnState>) => {
                end();
                setState((s) => ({ ...s, phase: 'done', ...over }));
            };
            // No sentence of its own is an empty one, which the sheet words.
            const refused = async (res: Response) => settle({ error: apiErrorMessage(await res.json().catch(() => null), '') });
            try {
                const started = await fetch(questionsUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ question, agentId: agent.id, chat: { id: chatRef.current } }),
                    signal,
                });
                if (!started.ok) return await refused(started);
                const { runId, saved } = (await started.json()) as { runId: string; saved?: { chatId: string | null; keepDays: number } };
                if (saved) {
                    chatRef.current = saved.chatId ?? chatRef.current;
                    setState((s) => ({ ...s, saved: savedOf(saved) }));
                }
                for (let polls = 0; polls < AGENT_POLLS_MAX; polls += 1) {
                    await new Promise((resolve) => setTimeout(resolve, polls < QUICK_POLLS ? QUESTION_POLL_MS : SLOW_POLL_MS));
                    if (signal.aborted) return;
                    // A request that did not arrive is the network's, not the
                    // run's: the next one asks again.
                    const res = await fetch(`${questionsUrl}/${runId}`, { signal }).catch(() => null);
                    if (signal.aborted) return;
                    if (res === null || res.status === 429 || res.status >= 500) continue;
                    if (!res.ok) return await refused(res);
                    const run = (await res.json()) as AskResult;
                    if (LIVE_QUESTION_STATUSES.has(run.status)) continue;
                    end();
                    setState((s) => agentTurnState(s, run));
                    return;
                }
                settle({ agentEnd: 'timedOut' });
            } catch {
                // The question never arrived, or its answer could not be read.
                if (!signal.aborted) settle({ agentEnd: 'unreachable' });
            }
        },
        [questionsUrl, begin],
    );

    const ask = useCallback(
        async ({ question, pageContext, history = [], hasUnsaved = false }: AskOptions) => {
            const { abort, setState, end } = begin(question, null);

            let res: Response;
            try {
                res = await fetch(streamUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        question,
                        ...(pageContext === undefined ? {} : { pageContext }),
                        // Omitted when empty, like the page context's own
                        // collections: an old server reads the body unchanged.
                        ...(history.length === 0 ? {} : { history }),
                        chat: { id: chatRef.current, ...(hasUnsaved ? { hasUnsaved } : {}) },
                        showsRemembered: true,
                    }),
                    signal: abort.signal,
                });
            } catch (err) {
                if (abort.signal.aborted) return;
                setState((s) => ({ ...s, phase: 'done', error: String(err) }));
                return;
            }

            if (!res.ok || res.body === null) {
                // The capacity refusal (429) arrives as JSON, not as a stream,
                // and it has a reason worth showing rather than a generic
                // failure — being told to try again shortly is actionable.
                let reason: string | null = null;
                let sentence: AssistantSentence | null = null;
                try {
                    const body: unknown = await res.json();
                    const maybe = (body as { error?: { message?: unknown } } | null)?.error?.message;
                    if (typeof maybe === 'string') reason = maybe;
                    sentence = knownSentence({ code: (body as { reason?: unknown } | null)?.reason });
                } catch {
                    reason = null;
                }
                setState((s) => ({
                    ...s,
                    phase: 'done',
                    refusalSentence: sentence,
                    error: reason ?? `The assistant is unavailable (${res.status}).`,
                }));
                return;
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    // SSE frames are separated by a blank line. The tail is
                    // kept, because a frame can arrive split across reads.
                    const frames = buffer.split('\n\n');
                    buffer = frames.pop() ?? '';
                    for (const frame of frames) {
                        const event = parseSseData(frame);
                        if (event === null) continue;
                        if (event.type === 'saved' && !abort.signal.aborted) chatRef.current = event.chatId ?? chatRef.current;
                        setState((s) => applyAssistantEvent(s, event));
                    }
                }
            } catch (err) {
                if (!abort.signal.aborted) {
                    setState((s) => ({ ...s, phase: 'done', error: String(err) }));
                }
            } finally {
                end();
                // A stream that ended without `done` still ends the turn, so
                // the input comes back. Said, when nothing at all arrived, so a
                // dropped connection is not an empty answer; the sheet words it.
                // A stopped turn is left alone (`update` skips it).
                setState((s) =>
                    s.phase === 'done'
                        ? s
                        : {
                              ...s,
                              phase: 'done',
                              callingTool: null,
                              connectionClosed: s.answer === null && s.refusal === null && s.error === null,
                          },
                );
            }
        },
        [streamUrl, begin],
    );

    /** New conversation: stop anything live and forget every turn. */
    const reset = useCallback(() => {
        cancel();
        resumedRef.current?.abort();
        chatRef.current = null;
        setTurns([]);
    }, [cancel]);

    /**
     * Put a saved chat in the window, in place of what is there. Each turn is
     * drawn from the events it was first drawn from. An agent's answer is its
     * run's, so it is read from there, a few times where it does not arrive.
     */
    const resume = useCallback(
        (chat: OpenedChatWire, agentGone: string) => {
            reset();
            const reading = new AbortController();
            resumedRef.current = reading;
            chatRef.current = chat.id;
            const opened = chat.turns.map((turn): AssistantTurn & { runId: string | null } => {
                const id = nextIdRef.current;
                nextIdRef.current += 1;
                return {
                    id,
                    question: turn.question,
                    agent: turn.agent === null ? null : { id: turn.agent.id, name: turn.agent.name ?? agentGone },
                    state: { ...turn.events.reduce(applyAssistantEvent, IDLE), phase: 'done' },
                    resumed: true,
                    runId: turn.agent?.runId ?? null,
                };
            });
            setTurns(opened);
            for (const { id, runId } of opened) {
                if (runId === null) continue;
                void (async () => {
                    for (let reads = 0; reads < SAVED_ANSWER_READS; reads += 1) {
                        if (reads > 0) await new Promise((resolve) => setTimeout(resolve, SLOW_POLL_MS));
                        if (reading.signal.aborted) return;
                        const res = await fetch(`${questionsUrl}/${runId}`, { signal: reading.signal }).catch(() => null);
                        if (reading.signal.aborted) return;
                        // The network's, or too many asked at once: the answer is still there.
                        if (res === null || res.status === 429 || res.status >= 500) continue;
                        const run = res.ok ? ((await res.json().catch(() => null)) as AskResult | null) : null;
                        if (reading.signal.aborted) return;
                        update(id, (s) =>
                            run === null ? { ...s, agentEnd: 'gone' } : LIVE_QUESTION_STATUSES.has(run.status) ? { ...s, agentEnd: 'timedOut' } : agentTurnState(s, run),
                        );
                        return;
                    }
                    update(id, (s) => ({ ...s, agentEnd: 'unread' }));
                })();
            }
        },
        [questionsUrl, reset, update],
    );

    const last = turns.length === 0 ? null : turns[turns.length - 1];
    const busy = last !== null && last.state.phase !== 'idle' && last.state.phase !== 'done';

    /** The person took back something remembered in this conversation. */
    const forget = useCallback((factId: string) => {
        setTurns((ts) =>
            ts.map((turn) =>
                turn.state.remembered.some((fact) => fact.id === factId)
                    ? { ...turn, state: { ...turn.state, remembered: turn.state.remembered.map((fact) => (fact.id === factId ? { ...fact, undone: true } : fact)) } }
                    : turn,
            ),
        );
    }, []);

    return { turns, busy, ask, askAgent, cancel, reset, resume, forget };
}
