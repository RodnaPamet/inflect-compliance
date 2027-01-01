/**
 * Read every reminder due on a day and send them all, as a person who ticks
 * each one does (P31). One reading and one send: where the send withdraws one
 * because its amount changed, the new one waits for the next reading.
 */
import type { RequestContext } from '@/app-layer/types';
import { previewErpDueReminders, sendErpDueReminders } from '@/app-layer/usecases/erp/due-reminders';

export async function readAndSendReminders(ctx: RequestContext, bookId: string, input: { asOfDay: string; withLateCharges?: boolean }) {
    const read = await previewErpDueReminders(ctx, bookId, input);
    return sendErpDueReminders(ctx, bookId, {
        ...input, reminders: read.reminders.map((r) => ({ openItemId: r.openItemId, stage: r.stage, reviewHash: r.reviewHash })),
    });
}
