/**
 * Which `IntegrationExecution` rows hold a check's result.
 *
 * A provider's delivery (webhook) says that something changed, never what the
 * check would answer. A check it starts is run by the automation runner and
 * carries that run's `jobRunId`. Rows written before that rule recorded the
 * delivery itself as PASSED, with no run behind them; they are kept as history
 * of the table, and no reader takes one for a result.
 *
 * Used as `NOT: DELIVERY_ONLY_EXECUTION`, which is safe over a null: the
 * trigger is never null and `jobRunId: null` compiles to `IS NULL`.
 *
 * @module integrations/execution-rows
 */
import type { Prisma } from '@prisma/client';

export const DELIVERY_ONLY_EXECUTION = {
    triggeredBy: 'webhook',
    jobRunId: null,
} as const satisfies Prisma.IntegrationExecutionWhereInput;

/** The run id of the checks one stored delivery started. */
export function deliveryRunId(eventId: string): string {
    return `webhook-${eventId}`;
}

/** The queue job id of those checks: colon-free, and the delivery's own. */
export function deliveryCheckJobId(eventId: string): string {
    return `automation-delivery-${eventId}`;
}
