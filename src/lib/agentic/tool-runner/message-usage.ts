/**
 * What one model reply cost, as every call of a run counts it: the loop's own
 * calls, a compaction and the two memory calls (`execute.ts`, `remember.ts`).
 */
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';

/** Every token a call spent, cache reads and writes included. A missing or non-positive count is 0. */
export function tokensOf(message: Pick<BetaMessage, 'usage'>): { total: number; tokensIn: number; tokensOut: number } {
    const u = message.usage as BetaMessage['usage'] | undefined;
    const n = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
    const tokensIn = n(u?.input_tokens) + n(u?.cache_creation_input_tokens) + n(u?.cache_read_input_tokens);
    const tokensOut = n(u?.output_tokens);
    return { total: tokensIn + tokensOut, tokensIn, tokensOut };
}
