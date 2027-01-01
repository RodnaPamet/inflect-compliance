/**
 * Payment reminders a person reads before they go (Inflect Business P16.3b;
 * reviewed since P31).
 *
 * `previewErpDueReminders` shows each reminder due for a book's receivables,
 * its exact text in Bulgarian and English, and a hash of what is on the
 * screen. `sendErpDueReminders` takes the ones the person ticked, each with
 * its hash, works every one out again under the book's lock, and queues only
 * those that still say the same. Anything else is `CHANGED` and nothing goes
 * out for it: there is no way to send a reminder nobody read.
 *
 * - An item gets each stage once. Where the amount changed after a reminder
 *   was queued and before it was delivered, the old one is withdrawn and the
 *   same stage is due again with the new amount (owner decision,
 *   2026-12-22), which a person reads like any other.
 * - An item with an open dispute, nothing owed or no due day gets none.
 * - The law's late interest and collection cost go in only when the person
 *   chose so, never before the payment is late, and only where they can be
 *   worked out. They are asked for in the letter and posted nowhere.
 * - Everything is delivered to the in-process test sink: real delivery is
 *   off (`lib/erp/reminder-sink.ts`).
 *
 * @module usecases/erp/due-reminders
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_REMINDER_STAGES, reminderStageFor, reminderWithdrawalReason, type ErpReminderStage } from '@/lib/erp/open-items';
import { reminderText, type ReminderCharges, type ReminderText } from '@/lib/erp/reminder-text';
import { deliverToTestSink, ERP_REMINDER_DELIVERY_ACTIVE } from '@/lib/erp/reminder-sink';
import { lockErpBook } from './book-lock';
import { cleanCollectionDay, collectionCustomersInTx, documentAmountsInTx, lateChargesInTx, type ErpLateCharge, type ErpLateChargeOutcome } from './collection';
import { assertErpEffectsOpenInTx } from './cutover/authority';
import { lateInterestRatesInTx } from './late-interest-rates';
import { keptItems, type KeptItem } from './open-items';
import { assertErp, assertErpPerson, erpFingerprint, holdsErpKey, isErpPerson, isErpRecordId } from './policy';
import { readTaxBook, sofiaDay } from './tax-support';

/** The most reminders one preview shows and one act sends. */
export const ERP_REMINDERS_PER_RUN = 200;

/** Why a reminder carries no interest although the person asked for it. */
export type ErpChargesLeftOut = Exclude<ErpLateChargeOutcome, 'CALCULATED'> | 'QUEUED_EARLIER' | 'BEFORE_2026';

interface DueReminder {
    item: KeptItem;
    stage: ErpReminderStage;
    customer: { id: string; number: number; name: string };
    charges: ReminderCharges | null;
    chargesLeftOut: ErpChargesLeftOut | null;
    text: { bg: ReminderText; en: ReminderText };
    reviewHash: string;
    /** Queued by an earlier build and never delivered: it goes out as it stands, once somebody has read it. */
    waitingId: string | null;
}

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function chargesOf(charge: ErpLateCharge | undefined): ReminderCharges | null {
    const i = charge?.interest;
    if (!i || i.outcome !== 'CALCULATED' || i.totalMinor === null || charge.costMinor === null || i.segments.length === 0) return null;
    return {
        interestMinor: i.totalMinor, costMinor: charge.costMinor, days: i.daysLate - i.daysNotCalculated,
        fromDay: i.segments[0].fromDay, toDay: i.segments[i.segments.length - 1].toDay, daysLeftOut: i.daysNotCalculated,
    };
}

/**
 * The reminders due for a book on a day that were not sent yet, as a person
 * would read them. `waiting` counts the ones somebody already read whose
 * delivery did not finish.
 */
async function dueRemindersInTx(db: PrismaTx, ctx: RequestContext, bookId: string, asOfDay: string, withLateCharges: boolean, today: string) {
    const book = await readTaxBook(db, ctx, bookId);
    const staged = (await keptItems(db, ctx, bookId, 'CUSTOMER', asOfDay)).flatMap((item) => {
        const stage = item.dueDay && item.owedMinor > 0 && !item.openDisputeId ? reminderStageFor(item.dueDay, asOfDay) : null;
        return stage ? [{ item, stage }] : [];
    });
    // Read for an earlier day: one paid, part-paid or disputed since then is not asked for.
    const now = asOfDay === today || staged.length === 0 ? null
        : new Map((await keptItems(db, ctx, bookId, 'CUSTOMER', today, { ids: staged.map((c) => c.item.id) })).map((i) => [i.id, i]));
    const candidates = now === null ? staged : staged.filter(({ item }) => now.get(item.id)?.owedMinor === item.owedMinor && !now.get(item.id)?.openDisputeId);
    const earlier = candidates.length === 0 ? [] : await db.erpDueReminder.findMany({
        where: { tenantId: ctx.tenantId, openItemId: { in: candidates.map((c) => c.item.id) }, OR: [{ withdrawnReason: null }, { withdrawnReason: { not: 'AMOUNT_CHANGED' } }] },
        // One per item and stage at most: the index ErpDueReminder_one_per_item_and_stage.
        take: candidates.length * ERP_REMINDER_STAGES.length,
        select: { id: true, openItemId: true, reminderStage: true, deliveryStatus: true, reviewHash: true, outstandingMinor: true },
    });
    const earlierOf = new Map(earlier.map((r) => [`${r.openItemId}|${r.reminderStage}`, r]));
    const open = candidates.flatMap((c): Array<(typeof candidates)[number] & { before: (typeof earlier)[number] | null }> => {
        const before = earlierOf.get(`${c.item.id}|${c.stage}`);
        if (!before) return [{ ...c, before: null }];
        return before.deliveryStatus === 'QUEUED' && before.reviewHash === null ? [{ ...c, before }] : [];
    });
    const shown = open.slice(0, ERP_REMINDERS_PER_RUN);
    const customers = await collectionCustomersInTx(db, ctx, shown.map((s) => s.item.counterpartyId));
    const originals = await documentAmountsInTx(db, ctx, shown.map((s) => s.item));
    const late = withLateCharges ? shown.filter((s) => s.stage !== 'DUE_SOON').map((s) => s.item) : [];
    const charged = late.length === 0 ? new Map<string, ErpLateCharge>()
        : await lateChargesInTx(db, ctx, bookId, late, customers, await lateInterestRatesInTx(db, ctx), asOfDay);

    const reminders = shown.map(({ item, stage, before }): DueReminder => {
        const c = customers.get(item.counterpartyId);
        const customer = { id: item.counterpartyId, number: c?.number ?? 0, name: c?.name ?? '' };
        // A row's charges are written once, with it: one already queued takes none.
        const asItStands = before !== null && before.outstandingMinor === item.owedMinor;
        const charge = charged.get(item.id);
        const charges = asItStands ? null : chargesOf(charge);
        const text = reminderText({
            stage, documentRef: item.documentRef, customerName: customer.name, issuerName: book.entityLabel, dueDay: item.dueDay as string, asOfDay,
            owedMinor: item.owedMinor, currency: item.currency, original: originals.get(item.journalId) ?? null, charges,
        });
        return {
            item, stage, customer, charges, text,
            chargesLeftOut: !charge || charges ? null : asItStands ? 'QUEUED_EARLIER' : charge.outcome === 'CALCULATED' ? 'BEFORE_2026' : charge.outcome,
            waitingId: asItStands ? before.id : null,
            reviewHash: erpFingerprint({
                bookId, openItemId: item.id, stage, asOfDay, dueDay: item.dueDay, owedMinor: item.owedMinor, currency: item.currency, documentRef: item.documentRef,
                customerId: item.counterpartyId, interestMinor: charges?.interestMinor ?? null, costMinor: charges?.costMinor ?? null, text,
            }),
        };
    });
    return { reminders, truncated: open.length > shown.length, changedSince: staged.length - candidates.length, earlierOf, staleIds: shown.flatMap((s) => (s.before && s.before.outstandingMinor !== s.item.owedMinor ? [s.before.id] : [])) };
}

const reviewedWaiting = (ctx: RequestContext, bookId: string) => ({ tenantId: ctx.tenantId, bookId, deliveryStatus: 'QUEUED', reviewHash: { not: null } });

/** Each reminder due on a day, exactly as it would be sent. Writes nothing. */
export async function previewErpDueReminders(ctx: RequestContext, bookId: string, input: { asOfDay?: string; withLateCharges?: boolean }, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const asOfDay = cleanCollectionDay(input.asOfDay, now);
    const withLateCharges = input.withLateCharges === true;
    return runInTenantContext(ctx, async (db) => {
        const due = await dueRemindersInTx(db, ctx, bookId, asOfDay, withLateCharges, sofiaDay(now));
        return {
            bookId, asOfDay, withLateCharges, truncated: due.truncated,
            reminders: due.reminders.map((r) => ({
                openItemId: r.item.id, stage: r.stage, documentRef: r.item.documentRef, customer: r.customer, dueDay: r.item.dueDay as string,
                owed: minorAsText(r.item.owedMinor), currency: r.item.currency,
                interest: r.charges ? minorAsText(r.charges.interestMinor) : null, cost: r.charges ? minorAsText(r.charges.costMinor) : null,
                chargesLeftOut: r.chargesLeftOut, text: r.text, reviewHash: r.reviewHash,
            })),
            /** Due on that day, and paid, part-paid or disputed since: read today's reminders for them. */
            changedSince: due.changedSince,
            /** Read by somebody already and not delivered: the next act finishes them. */
            waiting: await db.erpDueReminder.count({ where: reviewedWaiting(ctx, bookId) }),
            /** False: nothing leaves Inflect, only its own test sink takes the reminder. */
            deliveryActive: ERP_REMINDER_DELIVERY_ACTIVE as boolean,
            can: { send: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}

/**
 * Deliver a book's read and queued reminders under the book lock, re-reading
 * each item first: an allocation or a dispute recorded since one was queued
 * withdraws it, so a customer is never told an amount they no longer owe. An
 * act that dies before its commit leaves every row QUEUED; the next one hands
 * each on under the same id, the channel's idempotency key. A row queued
 * before reminders were read goes only when its id is in `readNow`.
 */
async function deliverQueuedReminders(ctx: RequestContext, bookId: string, asOfDay: string, today: string, readNow: readonly string[]) {
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, bookId);
        const queued = await db.erpDueReminder.findMany({
            where: { tenantId: ctx.tenantId, bookId, deliveryStatus: 'QUEUED', OR: [{ reviewHash: { not: null } }, { id: { in: [...readNow] } }] },
            select: {
                id: true, openItemId: true, reminderStage: true, dueDay: true, outstandingMinor: true, currency: true, customerId: true, asOfDay: true,
                reviewHash: true, lateInterestMinor: true, collectionCostMinor: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ERP_REMINDERS_PER_RUN * 2,
        });
        if (queued.length === 0) return { sent: [] as string[], withdrawn: 0, changed: 0 };
        await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'SALES', act: 'SEND' });
        // As each item stands today, or on the latest day one was queued for.
        const checkDay = queued.map((q) => dateAsDay(q.asOfDay)).reduce((a, b) => (b > a ? b : a), today);
        const current = await keptItems(db, ctx, bookId, 'CUSTOMER', checkDay, { ids: [...new Set(queued.map((q) => q.openItemId))] });
        const itemOf = new Map(current.map((i) => [i.id, i]));
        const sent: string[] = [];
        let withdrawn = 0;
        let changed = 0;
        for (const q of queued) {
            const item = itemOf.get(q.openItemId);
            const reason = reminderWithdrawalReason(q.outstandingMinor, item ? { owedMinor: item.owedMinor, disputed: item.openDisputeId !== null } : null);
            if (reason) {
                const moved = await db.erpDueReminder.updateMany({
                    where: { id: q.id, tenantId: ctx.tenantId, deliveryStatus: 'QUEUED' },
                    data: { deliveryStatus: 'WITHDRAWN', withdrawnReason: reason, withdrawnAt: new Date() },
                });
                withdrawn += moved.count;
                if (reason === 'AMOUNT_CHANGED') changed += moved.count;
                continue;
            }
            const deliveryRef = deliverToTestSink({
                reminderId: q.id, tenantId: ctx.tenantId, customerId: q.customerId, stage: q.reminderStage, dueDay: dateAsDay(q.dueDay),
                outstandingMinor: q.outstandingMinor, currency: q.currency, documentRef: item?.documentRef ?? null,
                lateInterestMinor: q.lateInterestMinor, collectionCostMinor: q.collectionCostMinor, reviewHash: q.reviewHash,
            });
            const moved = await db.erpDueReminder.updateMany({
                where: { id: q.id, tenantId: ctx.tenantId, deliveryStatus: 'QUEUED' },
                data: { deliveryStatus: 'SENT', deliveryRef, deliveredAt: new Date() },
            });
            if (moved.count === 1) sent.push(`${q.openItemId}|${q.reminderStage}`);
        }
        if (withdrawn > 0) {
            await logEvent(db, ctx, {
                action: 'ERP_DUE_REMINDERS_WITHDRAWN', entityType: 'ErpBook', entityId: bookId,
                detailsJson: audit('erp_due_reminders_withdrawn', { bookId, asOfDay, count: withdrawn, changed }),
            });
        }
        return { sent, withdrawn, changed };
    });
}

export interface ErpReminderTick {
    openItemId: string;
    stage: string;
    reviewHash: string;
}

/** What became of a ticked reminder. `CHANGED`: it no longer says what was read, and nothing was sent. */
export type ErpReminderOutcome = 'SENT' | 'CHANGED' | 'ALREADY_SENT';

function cleanTicks(raw: readonly ErpReminderTick[]): ErpReminderTick[] {
    const bad = (message: string) => badRequest(message, { reason: 'ERP_FIELD_INVALID', field: 'reminders' });
    if (!Array.isArray(raw) || raw.length > ERP_REMINDERS_PER_RUN) throw bad('At most 200 reminders are sent at once.');
    const seen = new Set<string>();
    for (const t of raw) {
        if (!isErpRecordId(t.openItemId) || !(ERP_REMINDER_STAGES as readonly string[]).includes(t.stage) || !/^[0-9a-f]{64}$/.test(t.reviewHash)) {
            throw bad('A reminder is named by its item, its stage and what was read.');
        }
        if (seen.has(`${t.openItemId}|${t.stage}`)) throw bad('A reminder is named once.');
        seen.add(`${t.openItemId}|${t.stage}`);
    }
    return [...raw];
}

/**
 * Send the reminders a person read and ticked. Each is worked out again and
 * goes only when it still says exactly what was read; sending the same one
 * twice is one reminder. With none ticked, the act only finishes reminders
 * read before whose delivery did not finish.
 */
export async function sendErpDueReminders(
    ctx: RequestContext, bookId: string, input: { asOfDay: string; withLateCharges?: boolean; reminders: readonly ErpReminderTick[] }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const asOfDay = cleanCollectionDay(input.asOfDay, now);
    const ticks = cleanTicks(input.reminders);
    const withLateCharges = input.withLateCharges === true;
    const queued = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockErpBook(db, bookId);
        const outcomes = new Map<string, ErpReminderOutcome | 'QUEUED'>();
        const readNow: string[] = [];
        if (ticks.length === 0) return { outcomes, readNow, written: 0 };
        const due = await dueRemindersInTx(db, ctx, bookId, asOfDay, withLateCharges, sofiaDay(now));
        const dueOf = new Map(due.reminders.map((r) => [`${r.item.id}|${r.stage}`, r]));
        const accepted: DueReminder[] = [];
        for (const t of ticks) {
            const key = `${t.openItemId}|${t.stage}`;
            const read = dueOf.get(key);
            const before = due.earlierOf.get(key);
            if (read && read.reviewHash === t.reviewHash) {
                accepted.push(read);
                outcomes.set(key, 'QUEUED');
            } else if (!read && before && before.reviewHash === t.reviewHash && before.deliveryStatus !== 'WITHDRAWN') {
                // The same act sent again: delivered already, or finished below.
                outcomes.set(key, before.deliveryStatus === 'SENT' ? 'ALREADY_SENT' : 'QUEUED');
            } else {
                outcomes.set(key, 'CHANGED');
            }
        }
        if (accepted.length === 0) return { outcomes, readNow, written: 0 };
        await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'SALES', act: 'SEND' });
        readNow.push(...accepted.flatMap((r) => (r.waitingId ? [r.waitingId] : [])));
        const fresh = accepted.filter((r) => r.waitingId === null);
        // One queued before this was read, for an amount no longer owed: it makes way for the one that was read.
        const stale = due.staleIds.filter((id) => fresh.some((r) => due.earlierOf.get(`${r.item.id}|${r.stage}`)?.id === id));
        if (stale.length > 0) {
            await db.erpDueReminder.updateMany({
                where: { id: { in: stale }, tenantId: ctx.tenantId, deliveryStatus: 'QUEUED' },
                data: { deliveryStatus: 'WITHDRAWN', withdrawnReason: 'AMOUNT_CHANGED', withdrawnAt: now },
            });
        }
        const made = fresh.length === 0 ? { count: 0 } : await db.erpDueReminder.createMany({
            data: fresh.map((r) => ({
                tenantId: ctx.tenantId, bookId, openItemId: r.item.id, reminderStage: r.stage, dueDay: dayAsDate(r.item.dueDay as string),
                outstandingMinor: r.item.owedMinor, currency: r.item.currency, customerId: r.item.counterpartyId, channel: 'TEST_SINK',
                asOfDay: dayAsDate(asOfDay), createdByUserId: ctx.userId, reviewedByUserId: ctx.userId, reviewHash: r.reviewHash,
                lateInterestMinor: r.charges?.interestMinor ?? null, collectionCostMinor: r.charges?.costMinor ?? null,
            })),
        });
        await logEvent(db, ctx, {
            action: 'ERP_DUE_REMINDERS_QUEUED', entityType: 'ErpBook', entityId: bookId,
            detailsJson: audit('erp_due_reminders_queued', {
                bookId, asOfDay, count: made.count, withLateCharges: fresh.filter((r) => r.charges !== null).length,
                // Rows from before reminders were read hold no reviewer, so the trail does.
                ...(readNow.length > 0 ? { readBeforeDelivery: accepted.filter((r) => r.waitingId).map((r) => ({ reminderId: r.waitingId, reviewHash: r.reviewHash })) } : {}),
            }),
        });
        return { outcomes, readNow, written: made.count };
    });

    const done = await deliverQueuedReminders(ctx, bookId, asOfDay, sofiaDay(now), queued.readNow);
    const delivered = new Set(done.sent);
    const keyOf = (t: { openItemId: string; stage: string }) => `${t.openItemId}|${t.stage}`;
    // Queued here and not delivered here: another act took it, or it was settled, disputed or changed in between.
    const unsure = ticks.filter((t) => queued.outcomes.get(keyOf(t)) === 'QUEUED' && !delivered.has(keyOf(t)));
    const byAnother = unsure.length === 0 ? [] : await runInTenantContext(ctx, (db) => db.erpDueReminder.findMany({
        where: { tenantId: ctx.tenantId, bookId, deliveryStatus: 'SENT', openItemId: { in: unsure.map((t) => t.openItemId) } },
        take: unsure.length * ERP_REMINDER_STAGES.length, select: { openItemId: true, reminderStage: true },
    }));
    const sentByAnother = new Set(byAnother.map((r) => `${r.openItemId}|${r.reminderStage}`));
    const results = ticks.map((t) => {
        const outcome = queued.outcomes.get(keyOf(t)) ?? 'CHANGED';
        const became: ErpReminderOutcome = outcome !== 'QUEUED' ? outcome
            : delivered.has(keyOf(t)) ? 'SENT' : sentByAnother.has(keyOf(t)) ? 'ALREADY_SENT' : 'CHANGED';
        return { openItemId: t.openItemId, stage: t.stage as ErpReminderStage, outcome: became };
    });
    return { bookId, asOfDay, written: queued.written, sent: done.sent.length, withdrawn: done.withdrawn, changed: done.changed, results, channel: 'TEST_SINK' as const };
}
