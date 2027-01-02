/**
 * What the assistant tells the person about a turn that was refused or threw.
 *
 * Moved out of `usecases/assistant.ts`, whose stream calls `refusalOf` in its
 * catch. The sentences are exported because the Ragas answer stage and the
 * tests read them.
 */
import { ForbiddenError, RateLimitedError } from '@/lib/errors/types';
import { ASSISTANT_HISTORY_REFUSED } from '@/app-layer/ai/assistant/history';
import { ASSISTANT_INSTRUCTIONS_REFUSED, ASSISTANT_MEMORY_REFUSED } from '@/app-layer/usecases/assistant-profile';
import type { SaidSentence } from '@/app-layer/ai/assistant/sentences';

/**
 * The named reason on the refusal a turn gets when it would send a
 * business-system connection's rows to an external model with no
 * acknowledgement on record (#3872; owner decision 2026-11-16). The stream
 * reads it to say what happened; the `/ask` route returns it in the 403.
 */
export const ASSISTANT_EXTERNAL_AI_TRANSFER_REFUSED = 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED';

/** What the person is told about a turn that threw: see `streamAssistant`'s catch for which sentence may claim what. */
export function refusalOf(err: unknown): SaidSentence {
    if (isInstructionsRefusal(err)) return { text: INSTRUCTIONS_REFUSAL_SENTENCE, sentence: { code: 'INSTRUCTIONS' } };
    if (isMemoryRefusal(err)) return { text: MEMORY_REFUSAL_SENTENCE, sentence: { code: 'MEMORY' } };
    if (isHistoryRefusal(err)) return { text: HISTORY_REFUSAL_SENTENCE, sentence: { code: 'HISTORY' } };
    if (isTransferRefusal(err)) {
        return {
            text: transferRefusalSentence(err),
            sentence: { code: 'EXTERNAL_TRANSFER', values: { connections: transferConnections(err).join(', ') } },
        };
    }
    if (isGuardRefusal(err)) return { text: GUARD_REFUSAL_SENTENCE, sentence: { code: 'GUARD' } };
    // The limiter runs before `produce`, so it too may say that nothing
    // happened, and when to come back. It read as "could not complete this"
    // here, and sent the person to the review queue for nothing.
    if (err instanceof RateLimitedError) {
        const d = err.details as { reason?: unknown; limit?: unknown; resetInMinutes?: unknown } | undefined;
        if (d?.reason === 'AI_DAILY_LIMIT_REACHED' && typeof d.limit === 'number' && typeof d.resetInMinutes === 'number') {
            return {
                text:
                    `This workspace has used its ${d.limit} assistant and AI requests for the day. ` +
                    `The limit resets in about ${d.resetInMinutes} minutes. This question was not sent.`,
                sentence: { code: 'DAILY_LIMIT', values: { limit: d.limit, minutes: d.resetInMinutes } },
            };
        }
        return {
            text: 'You have asked several questions within a minute. This one was not sent; wait a moment and ask it again.',
            sentence: { code: 'MINUTE_LIMIT' },
        };
    }
    return {
        text: 'The assistant could not complete this. If you asked me to raise something, check the agent-proposals review queue before asking again — it may already be there.',
        sentence: { code: 'NOT_COMPLETED' },
    };
}

/**
 * Is this the guard saying no, as opposed to anything else failing?
 *
 * Matched on the message prefix `ai/guard` writes, which is the only signal it
 * gives: both `assertGuardAllowed` and `assertNoReviewRequired` throw the same
 * `forbidden(...)` shape, so the HTTP status cannot tell them apart from a
 * permission refusal.
 *
 * Deliberately narrow, and the consequence of a miss is the safe direction: an
 * unrecognised throw becomes the generic refusal, which still says nothing was
 * created. A rename upstream therefore degrades the WORDING, not the honesty —
 * and `tests/unit/ai/assistant-stream-transport.test.ts` pins the prefix so the
 * rename is visible rather than silent.
 */
export const GUARD_REFUSAL_PREFIXES = ['ai_guard_blocked:', 'ai_guard_review_required:'] as const;

/**
 * The stream's sentence for a turn the content guard withheld. Exported so the
 * Ragas answer stage records what the person would have been shown, not the
 * guard's internal message (which carries rule ids).
 */
export const GUARD_REFUSAL_SENTENCE =
    'That request was withheld by the content guard, which refuses material that reads as an instruction rather than as a record. If you asked me to raise something, check the agent-proposals review queue before asking again.';

/** The stream's sentence for a request whose earlier turns the guard withheld (#5054). */
export const HISTORY_REFUSAL_SENTENCE =
    'Something earlier in this conversation was withheld by the content guard, which refuses material ' +
    'that reads as an instruction rather than as a record. This question was not sent to the assistant, ' +
    'and nothing was read or created. Start a new conversation to continue.';

function isHistoryRefusal(err: unknown): boolean {
    return (
        err instanceof ForbiddenError &&
        (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_HISTORY_REFUSED
    );
}

/** The stream's sentence for a question refused over what the person wrote for every question. */
export const INSTRUCTIONS_REFUSAL_SENTENCE =
    'Your own instructions for the assistant were withheld by the content guard, which refuses material ' +
    'that reads as a command to the system rather than as a preference. This question was not sent, and ' +
    'nothing was read or created. Change or remove them on the My assistant page, then ask again.';

function isInstructionsRefusal(err: unknown): boolean {
    return (
        err instanceof ForbiddenError &&
        (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_INSTRUCTIONS_REFUSED
    );
}

/** The stream's sentence for a question refused over what is remembered about the person. */
export const MEMORY_REFUSAL_SENTENCE =
    'Something the assistant remembers about you was withheld by the content guard, which refuses material ' +
    'that reads as a command to the system rather than as a fact. This question was not sent, and nothing was ' +
    'read or created. Delete what it may be on the My assistant page, under Memory, then ask again.';

function isMemoryRefusal(err: unknown): boolean {
    return err instanceof ForbiddenError && (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_MEMORY_REFUSED;
}

function isTransferRefusal(err: unknown): err is ForbiddenError {
    return (
        err instanceof ForbiddenError &&
        (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_EXTERNAL_AI_TRANSFER_REFUSED
    );
}

/** The connections a transfer refusal names. */
function transferConnections(err: ForbiddenError): string[] {
    const names = (err.details as { connectionNames?: unknown } | undefined)?.connectionNames;
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
}

/** The stream's sentence for a turn the external-AI transfer gate refused. */
export function transferRefusalSentence(err: ForbiddenError): string {
    const list = transferConnections(err);
    return (
        'This question was not sent to the assistant: answering it would send data from ' +
        (list.length === 0 ? 'a connection' : list.join(', ')) +
        ', marked as carrying third-party business or personal data, to an external model provider, ' +
        'and nobody has acknowledged that transfer for this workspace. No model was called, no tool ran ' +
        'and nothing was created. An administrator can record the acknowledgement on Admin → Security settings.'
    );
}

export function isGuardRefusal(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err);
    return GUARD_REFUSAL_PREFIXES.some((p) => message.includes(p));
}
