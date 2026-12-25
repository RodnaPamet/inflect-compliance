/** One door for every step a person reports about an attempt (Inflect Business P24). */
import type { RequestContext } from '@/app-layer/types';
import { changeAttemptOwner } from './attempts';
import {
    recordDecision, recordNotSent, recordReceipt, recordSigningRefusal, recordUncertain, withdrawReceipt, type DecisionAnswer, type DecisionInput, type ReceiptInput, type StepAnswer,
} from './outcomes';

interface Said {
    readonly expectedVersion: number;
    readonly commandId: string;
}
export type AttemptStepInput =
    | (Said & { readonly step: 'SIGNING_REFUSED' | 'NOT_SENT'; readonly code: string; readonly evidenceSha256?: string })
    | (Said & { readonly step: 'UNCERTAIN'; readonly code: string })
    | (ReceiptInput & { readonly step: 'RECEIPT' })
    | (Said & { readonly step: 'RECEIPT_WITHDRAWN'; readonly code: string; readonly acquisition: string; readonly evidenceSha256: string })
    | (Said & { readonly step: 'OWNER_CHANGED'; readonly ownerUserId: string })
    | (DecisionInput & { readonly step: 'DECISION' });

export async function recordAttemptStep(ctx: RequestContext, attemptId: string, input: AttemptStepInput, now = new Date()): Promise<StepAnswer | DecisionAnswer> {
    switch (input.step) {
        case 'SIGNING_REFUSED': return recordSigningRefusal(ctx, attemptId, input, now);
        case 'NOT_SENT': return recordNotSent(ctx, attemptId, input, now);
        case 'UNCERTAIN': return recordUncertain(ctx, attemptId, input, now);
        case 'RECEIPT': return recordReceipt(ctx, attemptId, input, now);
        case 'RECEIPT_WITHDRAWN': return withdrawReceipt(ctx, attemptId, input, now);
        case 'OWNER_CHANGED': return changeAttemptOwner(ctx, attemptId, input, now);
        case 'DECISION': return recordDecision(ctx, attemptId, input, now);
    }
}
