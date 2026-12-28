'use client';

/**
 * A question to a registered agent, from the browser: what its run answers, how
 * long to wait for it, and what a refusal says. Shared by the Ask page and the
 * assistant, so the two wait alike and word a refusal alike.
 */
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';

/** What one call the model made looks like on the wire. */
export interface AskToolCall {
    readonly seq: number;
    readonly tool: string | null;
    readonly outcome: string;
    readonly refusal: string | null;
    readonly guardVerdict: string | null;
}

export interface AskResult {
    readonly runId: string;
    readonly status: string;
    readonly answer: string | null;
    readonly model: string | null;
    readonly costTokens: number;
    readonly catalogueWasEmpty: boolean;
    readonly toolCalls: readonly AskToolCall[];
}

/** Worth waiting on. Anything else, known or not, settles the view. */
export const LIVE_QUESTION_STATUSES: ReadonlySet<string> = new Set(['RUNNING', 'AWAITING_APPROVAL', 'PAUSED']);

export const QUESTION_POLL_MS = 1_500;

/**
 * An agent writes Markdown, and an answer is shown as text: the marks for bold
 * and for a heading would stand in it as asterisks and hashes.
 */
export function answerAsText(answer: string): string {
    return answer.replace(/\*\*(?=\S)([^*\n]+)\*\*/g, '$1').replace(/^#{1,6} +/gm, '');
}

/** `CODE: detail`, the shape every refusal on this path takes. */
const REFUSAL_SHAPE = /^([A-Za-z][A-Za-z0-9_]*):\s*([\s\S]*)$/;

/**
 * What a refusal says to the asker. The server's refusals are `CODE: detail`,
 * written for an operator: one names an environment variable, another an agent
 * id. A code this build knows is said in words (#4629); for any other, the
 * detail is shown without its code.
 */
export function useQuestionRefusalText(): (message: string) => string {
    const t = useTranslations('agents.ask');
    return useCallback(
        (message: string): string => {
            const m = REFUSAL_SHAPE.exec(message);
            if (!m) return message.trim() || t('refusedUnknown');
            const key = `refusal.${m[1]}`;
            if (t.has(key as Parameters<typeof t.has>[0])) return t(key as Parameters<typeof t>[0]);
            return m[2].trim() || t('refusedUnknown');
        },
        [t],
    );
}
