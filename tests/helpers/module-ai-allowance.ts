/**
 * Run `act` as a later release would, with an amount of AI for each of the module's
 * seats (`AI_TOKENS_A_SEAT`, where none has one today). The amounts are one object
 * that every reader asks, so the real readers and doors answer as they would on the
 * day a number is written there. It is as it was afterwards, also when `act` throws.
 * The amount is a stand-in: which one a seat includes is the owner's to say.
 */
import { AI_TOKENS_A_SEAT } from '@/lib/billing/module-ai-allowance';
import type { GrantedModuleId } from '@/lib/modules/gate';

export async function withAiAllowance<T>(moduleId: GrantedModuleId, tokensASeat: number, act: () => T | Promise<T>): Promise<T> {
    const amounts = AI_TOKENS_A_SEAT as Record<GrantedModuleId, number | null>;
    const was = amounts[moduleId];
    amounts[moduleId] = tokensASeat;
    try {
        return await act();
    } finally {
        amounts[moduleId] = was;
    }
}
