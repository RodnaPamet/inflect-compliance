/**
 * WHAT A MANAGED AGENTS RUN SAW, FOR REMEMBER (agent memory, Step 7;
 * `docs/agent-memory-design.md`, owner decision D-MEM-9 of 2026-12-21).
 *
 * The Tool Runner holds its run's whole conversation in memory. This engine
 * does not: the conversation lives in the session at Anthropic, and a segment
 * that reconnected to its session never saw the turns an earlier attempt drove.
 * So remember reads the session's own history, once, after the session ended
 * cleanly and before it is settled, and this module turns those events into the
 * conversation `buildRememberMaterial` reads:
 *
 *   • the FIRST `user.message`: the run's opening, the task;
 *   • each `user.custom_tool_result` that is not an error: the result Inflect
 *     answered a call with, after the funnel and the guard let it through. What
 *     `recall_memory` returned is left out, as on the Tool Runner;
 *   • the run's answer: the text of every `agent.message` after the last
 *     `user.*` event, which is the final turn.
 *
 * Nothing else is read: no thinking, no tool input, no span. Pure, so every
 * branch is unit-tested without a network.
 */
import { RECALL_MEMORY_TOOL_NAME } from '@/lib/agentic/memory/recall-tool-shape';
import { textOfContent, type ConversationMessage } from '@/lib/agentic/memory/remember-rules';

/** As much of a session event as the material reads. */
export interface SessionHistoryEvent {
    readonly type: string;
    readonly id?: unknown;
    readonly name?: unknown;
    readonly custom_tool_use_id?: unknown;
    readonly content?: unknown;
    readonly is_error?: unknown;
}

/** The run's conversation and final answer, from its session's history. */
export function rememberConversationFromSession(events: readonly SessionHistoryEvent[]): {
    readonly messages: ConversationMessage[];
    readonly finalText: string;
} {
    const messages: ConversationMessage[] = [];
    const recalls = new Set<unknown>();
    let opening: string | null = null;
    let finalTurn: string[] = [];
    for (const ev of events) {
        if (ev.type === 'user.message') {
            if (opening === null) opening = textOfContent(ev.content);
            finalTurn = [];
            continue;
        }
        if (ev.type === 'agent.custom_tool_use') {
            if (ev.name === RECALL_MEMORY_TOOL_NAME && typeof ev.id === 'string') recalls.add(ev.id);
            continue;
        }
        if (ev.type === 'user.custom_tool_result') {
            finalTurn = [];
            if (ev.is_error === true || recalls.has(ev.custom_tool_use_id)) continue;
            messages.push({
                role: 'user',
                content: [{ type: 'tool_result', is_error: false, content: textOfContent(ev.content) }],
            });
            continue;
        }
        if (ev.type === 'agent.message') {
            const text = textOfContent(ev.content);
            if (text.length > 0) finalTurn.push(text);
        }
    }
    return {
        messages: [{ role: 'user', content: opening ?? '' }, ...messages],
        finalText: finalTurn.join('\n'),
    };
}
