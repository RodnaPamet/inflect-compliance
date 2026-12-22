/**
 * The one writer of the PM module's bells (Islestone module A12b; Islestone's
 * `notifications/{assignment,watcher,intake}.ts`, same licensor, on
 * Platform's own notification table and bell).
 *
 * A row is Platform's `Notification`, tagged `sourceModule: PM`, so the bell
 * and the notifications page show it only while the workspace holds the
 * module. In the order every Platform bell is written:
 *
 *   1. each person's own choice is asked first, under the workspace's in-app
 *      mute list (`readDeliveries`, A12e): a type either switched off writes no
 *      row, so it reaches neither the list, nor the badge, nor the open tabs;
 *   2. `createMany({ skipDuplicates })` on the row's `dedupeKey`: a retry of
 *      the same event collapses with no exception;
 *   3. each inserted row is read back for its id and pushed to the person's
 *      open tabs over Platform's notification bus, after the commit; the
 *      person's open Inbox hears it as a change notice (A28b), which names
 *      them and nothing else.
 *
 * Who is rung is decided by the caller (`usecases/pm/bells.ts`), which reads
 * the recipients in the same transaction. Never import this elsewhere, and
 * never write a `PM_` type any other way
 * (`tests/guards/pm-notification-types-writers.test.ts`).
 */
import { insertedNotificationIds } from '@/app-layer/notifications/inserted-ids';
import type { PrismaTx } from '@/lib/db-context';
import { PM_BELLS, type PmBellKind } from '@/lib/modules/pm/notification-sentences';
import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { fillSentence } from '@/lib/notifications/sentence-template';
import { deferAfterCommit, notificationNotices, recordNotice } from '@/lib/pm/live/collector';

import { readDeliveries, type DeliveryOf } from './deliveries';

/** One bell for one person: the placeholders of its sentence, its page and its key. */
export interface PmBell {
    kind: PmBellKind;
    userId: string;
    params: Readonly<Record<string, string>>;
    linkUrl: string | null;
    dedupeKey: string;
}

/**
 * Write the bells of one transaction. Answers how many rows were new, and what
 * was read of each person's choices, for the emails that go with them.
 */
export async function writePmBells(db: PrismaTx, tenantId: string, bells: readonly PmBell[]): Promise<{ count: number; deliveryOf: DeliveryOf }> {
    const deliveryOf = await readDeliveries(db, tenantId, bells.map((b) => b.userId), bells.map((b) => PM_BELLS[b.kind].type));
    const rows = bells
        .filter((b) => deliveryOf(b.userId, PM_BELLS[b.kind].type).inApp)
        .map((b) => ({
            tenantId,
            userId: b.userId,
            type: PM_BELLS[b.kind].type,
            title: fillSentence(PM_BELLS[b.kind].title, b.params),
            message: fillSentence(PM_BELLS[b.kind].body, b.params),
            linkUrl: b.linkUrl,
            dedupeKey: b.dedupeKey,
            sourceModule: 'PM' as const,
        }));
    if (rows.length === 0) return { count: 0, deliveryOf };
    const { count } = await db.notification.createMany({ data: rows, skipDuplicates: true });
    if (count === 0) return { count, deliveryOf };
    const inserted = await insertedNotificationIds(db, tenantId, rows.map((r) => r.dedupeKey));
    recordNotice(db, tenantId, ...notificationNotices(rows.filter((r) => inserted.has(r.dedupeKey)).map((r) => r.userId)));
    deferAfterCommit(db, tenantId, () => {
        for (const row of rows) {
            const written = inserted.get(row.dedupeKey);
            if (!written) continue;
            publishNotificationEvent(tenantId, row.userId, {
                id: written.id,
                type: row.type,
                title: row.title,
                message: row.message,
                read: false,
                linkUrl: row.linkUrl,
                createdAt: written.createdAt.toISOString(),
            });
        }
    });
    return { count, deliveryOf };
}
