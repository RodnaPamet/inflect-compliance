/**
 * The simulated marketing sink (Inflect Business P09.2). Under U06's
 * fallback CRM has no mail provider: every campaign message, a test send
 * included, is handed to this sink, which keeps what it accepted (a delivery
 * key, the address's keyed hash or the member a test went to, and a hash of
 * the rendered message) and sends nothing to anybody. Never a body, a
 * subject or an address.
 *
 * A delivery key is accepted once per workspace: handing the sink the same
 * key again answers the first acceptance and keeps nothing new, which is
 * what makes a retried or restored dispatch (P09.2a2) unable to send twice.
 *
 * The sink reports what happened to a message it accepted (P09.3a,
 * `CrmMarketingSinkEvent`), as a provider does by webhook: delivered,
 * delayed, bounced for good, a complaint, an unsubscribe, possibly late and
 * out of order. CRM reads the reports it has not recorded
 * (`campaign-outcomes.ts`). Nothing about an open or a click is kept.
 *
 * The sink also keeps its own record of opt-outs (P09.2a2,
 * `CrmMarketingSinkEntry`), as a provider does: CRM tells it of every e-mail
 * suppression, lift, consent withdrawal and grant, and it refuses a campaign
 * message to an address whose latest entry is a stop. It stands for the
 * provider's systems: a restore of CRM never touches these tables, which is
 * why CRM reads them back before it sends (`reconcileMarketingSink`).
 */
import { createHash } from 'node:crypto';
import type { CrmMarketingEventKind, CrmMarketingSinkEntryKind } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import type { CrmCampaignLanguage } from '@/lib/crm/campaign-template';
import { CRM_EVERY_PURPOSE } from '@/lib/crm/consent';
import type { CrmCampaignDeliveryRefusalCode } from '@/lib/crm/campaign-delivery';

/** The SHA-256 of a value's canonical JSON, hex. */
export function campaignHashOf(value: unknown): string {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** A test send's delivery key: one per workspace, revision, language and command. */
export function testSendDeliveryKey(tenantId: string, revisionId: string, language: CrmCampaignLanguage, commandId: string): string {
    return campaignHashOf({ key: 'crm-campaign-test-send/1', tenantId, revisionId, language, commandId });
}

export interface CrmSinkSubmission {
    deliveryKey: string;
    campaignId: string;
    revisionId: string;
    purposeKey: string;
    language: CrmCampaignLanguage;
    /** Exactly one: the recipient's address hash, or the member a test send goes to. */
    contactHash: string | null;
    testUserId: string | null;
    renderedHash: string;
}

export interface CrmSinkReceipt {
    sinkMessageId: string;
    /** False when the sink had already accepted this delivery key. */
    accepted: boolean;
    acceptedAt: Date;
}

/**
 * Hand one message to the sink, in the caller's transaction. The same
 * delivery key again keeps nothing new and answers the first acceptance.
 */
export async function submitToMarketingSinkInTx(db: PrismaTx, tenantId: string, message: CrmSinkSubmission): Promise<CrmSinkReceipt> {
    const created = await db.crmMarketingSinkMessage.createMany({
        data: [
            {
                tenantId,
                deliveryKey: message.deliveryKey,
                campaignId: message.campaignId,
                revisionId: message.revisionId,
                purposeKey: message.purposeKey,
                language: message.language,
                contactHash: message.contactHash,
                testUserId: message.testUserId,
                renderedHash: message.renderedHash,
            },
        ],
        skipDuplicates: true,
    });
    const existing = await db.crmMarketingSinkMessage.findFirst({
        where: { tenantId, deliveryKey: message.deliveryKey },
        select: { id: true, acceptedAt: true },
    });
    if (!existing) throw internal('The sink neither accepted nor holds this delivery key.');
    return { sinkMessageId: existing.id, accepted: created.count === 1, acceptedAt: existing.acceptedAt };
}

/** A sink message, as CRM reads it back. */
export interface CrmSinkMessageRow {
    id: string;
    deliveryKey: string;
    campaignId: string;
    revisionId: string;
    language: string;
    contactHash: string | null;
    acceptedAt: Date;
}

/** The message the sink accepted under a delivery key, or null. */
export async function findSinkMessageByKeyInTx(db: PrismaTx, tenantId: string, deliveryKey: string): Promise<CrmSinkMessageRow | null> {
    return db.crmMarketingSinkMessage.findFirst({
        where: { tenantId, deliveryKey },
        select: { id: true, deliveryKey: true, campaignId: true, revisionId: true, language: true, contactHash: true, acceptedAt: true },
    });
}

// ─── The sink's record of opt-outs ──────────────────────────────────────

/** One fact CRM tells the sink about. */
export interface CrmSinkEntryInput {
    kind: CrmMarketingSinkEntryKind;
    originKind: 'CrmSuppression' | 'CrmConsentEvent';
    originFactId: string;
    contactHash: string;
    /** A consent fact's purpose; null for a suppression fact. */
    purposeKey: string | null;
    /** A stop's code; null for a lift or a grant. */
    originCode: string | null;
    /** A suppression stop's address hint; null otherwise. */
    addressHint: string | null;
    originOccurredAt: Date;
}

export interface CrmSinkAccount {
    headSequence: number;
    ackedSequence: number;
}

/**
 * Lock the workspace's sink account for the rest of the transaction, making
 * it first. Every entry the sink numbers, and every campaign message it
 * judges, waits for the one before.
 */
export async function lockSinkAccountInTx(db: PrismaTx, tenantId: string): Promise<CrmSinkAccount> {
    await db.crmMarketingSinkAccount.createMany({ data: [{ tenantId }], skipDuplicates: true });
    const rows = await db.$queryRawUnsafe<CrmSinkAccount[]>(
        'SELECT "headSequence", "ackedSequence" FROM "CrmMarketingSinkAccount" WHERE "tenantId" = $1 FOR UPDATE',
        tenantId,
    );
    if (rows.length !== 1) throw internal('The sink has no account for this workspace.');
    return rows[0];
}

/** The workspace's sink account as it stands, unlocked; zeros before the sink knows anything. */
export async function readSinkAccountInTx(db: PrismaTx, tenantId: string): Promise<CrmSinkAccount> {
    const row = await db.crmMarketingSinkAccount.findFirst({ where: { tenantId }, select: { headSequence: true, ackedSequence: true } });
    return row ?? { headSequence: 0, ackedSequence: 0 };
}

/**
 * Tell the sink about facts, in the caller's transaction. A fact it already
 * holds (by its kind of origin and id) is kept as it was; every new one is
 * numbered after the last. Answers how many were new.
 */
export async function recordSinkEntriesInTx(db: PrismaTx, tenantId: string, entries: readonly CrmSinkEntryInput[]): Promise<number> {
    if (entries.length === 0) return 0;
    const account = await lockSinkAccountInTx(db, tenantId);
    const known = await db.crmMarketingSinkEntry.findMany({
        where: {
            tenantId,
            originKind: { in: [...new Set(entries.map((e) => e.originKind))] },
            originFactId: { in: entries.map((e) => e.originFactId) },
        },
        take: entries.length,
        select: { originKind: true, originFactId: true },
    });
    const seen = new Set(known.map((k) => `${k.originKind}:${k.originFactId}`));
    let head = account.headSequence;
    const fresh: Array<CrmSinkEntryInput & { tenantId: string; sequence: number }> = [];
    for (const entry of entries) {
        const key = `${entry.originKind}:${entry.originFactId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        head += 1;
        fresh.push({ ...entry, tenantId, sequence: head });
    }
    if (fresh.length === 0) return 0;
    await db.crmMarketingSinkEntry.createMany({ data: fresh });
    await db.crmMarketingSinkAccount.updateMany({ where: { tenantId }, data: { headSequence: head } });
    return fresh.length;
}

/** The sink's entries after a sequence number, in order, at most `take`. */
export async function readSinkEntriesAfterInTx(
    db: PrismaTx,
    tenantId: string,
    after: number,
    take: number,
): Promise<Array<CrmSinkEntryInput & { sequence: number }>> {
    return db.crmMarketingSinkEntry.findMany({
        where: { tenantId, sequence: { gt: after } },
        orderBy: { sequence: 'asc' },
        take,
        select: {
            sequence: true,
            kind: true,
            originKind: true,
            originFactId: true,
            contactHash: true,
            purposeKey: true,
            originCode: true,
            addressHint: true,
            originOccurredAt: true,
        },
    }) as Promise<Array<CrmSinkEntryInput & { sequence: number }>>;
}

/** CRM acknowledges having read the sink's record up to a sequence number; never backwards. */
export async function acknowledgeSinkInTx(db: PrismaTx, tenantId: string, upTo: number): Promise<CrmSinkAccount> {
    const account = await lockSinkAccountInTx(db, tenantId);
    const acked = Math.min(Math.max(account.ackedSequence, upTo), account.headSequence);
    if (acked !== account.ackedSequence) {
        await db.crmMarketingSinkAccount.updateMany({ where: { tenantId }, data: { ackedSequence: acked } });
    }
    return { headSequence: account.headSequence, ackedSequence: acked };
}

/**
 * Whether an entry is the one in force for its address at the sink: no
 * later entry of the same origin says otherwise (a later lift for a stop, a
 * later grant of the same purpose for a withdrawal). A withdrawal from every
 * purpose is in force whatever was granted after it, because no grant names
 * every purpose.
 */
export async function isSinkStopInForceInTx(db: PrismaTx, tenantId: string, entry: CrmSinkEntryInput & { sequence: number }): Promise<boolean> {
    const later = { tenantId, contactHash: entry.contactHash, originKind: entry.originKind, sequence: { not: entry.sequence } };
    const after = { OR: [{ originOccurredAt: { gt: entry.originOccurredAt } }, { originOccurredAt: entry.originOccurredAt, sequence: { gt: entry.sequence } }] };
    if (entry.originKind === 'CrmSuppression') {
        const lift = await db.crmMarketingSinkEntry.findFirst({ where: { ...later, ...after, kind: 'UNSUPPRESSED' }, select: { id: true } });
        return lift === null;
    }
    if (entry.purposeKey === CRM_EVERY_PURPOSE) return true;
    const grant = await db.crmMarketingSinkEntry.findFirst({
        where: { ...later, ...after, kind: 'GRANTED', purposeKey: entry.purposeKey },
        select: { id: true },
    });
    return grant === null;
}

/**
 * Why the sink's own record stops a message to an address for a purpose, or
 * null. The latest suppression entry decides first (a stop outranks a lift
 * at the same instant), then the latest consent entry for the purpose or
 * every purpose (a withdrawal outranks a grant at the same instant), as CRM
 * orders its own facts.
 */
async function sinkStopForInTx(db: PrismaTx, tenantId: string, contactHash: string, purposeKey: string): Promise<CrmCampaignDeliveryRefusalCode | null> {
    const suppression = await db.crmMarketingSinkEntry.findFirst({
        where: { tenantId, contactHash, originKind: 'CrmSuppression' },
        orderBy: [{ originOccurredAt: 'desc' }, { kind: 'asc' }, { sequence: 'desc' }],
        select: { kind: true },
    });
    if (suppression?.kind === 'SUPPRESSED') return 'SUPPRESSED_AT_PROVIDER';
    const consent = await db.crmMarketingSinkEntry.findFirst({
        where: {
            tenantId,
            contactHash,
            originKind: 'CrmConsentEvent',
            OR: [{ purposeKey }, { kind: 'WITHDRAWN', purposeKey: CRM_EVERY_PURPOSE }],
        },
        orderBy: [{ originOccurredAt: 'desc' }, { kind: 'asc' }, { sequence: 'desc' }],
        select: { kind: true },
    });
    if (consent?.kind === 'WITHDRAWN') return 'WITHDRAWN_AT_PROVIDER';
    return null;
}

export type CrmCampaignSinkAnswer =
    | { kind: 'ACCEPTED'; receipt: CrmSinkReceipt }
    | { kind: 'REFUSED'; code: CrmCampaignDeliveryRefusalCode };

/**
 * Hand one campaign message to the sink, in the caller's transaction (which
 * stands for the provider's own). A delivery key the sink already accepted
 * answers that acceptance, whatever has changed since; otherwise the sink's
 * own record of the address is asked, and a stop refuses the message.
 */
export async function submitCampaignMessageToSinkInTx(
    db: PrismaTx,
    tenantId: string,
    message: CrmSinkSubmission & { contactHash: string },
): Promise<CrmCampaignSinkAnswer> {
    await lockSinkAccountInTx(db, tenantId);
    const prior = await findSinkMessageByKeyInTx(db, tenantId, message.deliveryKey);
    if (prior) return { kind: 'ACCEPTED', receipt: { sinkMessageId: prior.id, accepted: false, acceptedAt: prior.acceptedAt } };
    const stop = await sinkStopForInTx(db, tenantId, message.contactHash, message.purposeKey);
    if (stop) return { kind: 'REFUSED', code: stop };
    return { kind: 'ACCEPTED', receipt: await submitToMarketingSinkInTx(db, tenantId, message) };
}

/**
 * Campaign messages the sink holds that CRM has no delivery for, oldest
 * first, at most `take`: after a restore, the messages CRM forgot it sent.
 */
export async function readUnmatchedSinkMessagesInTx(db: PrismaTx, tenantId: string, take: number): Promise<CrmSinkMessageRow[]> {
    return db.$queryRawUnsafe<CrmSinkMessageRow[]>(
        `SELECT m."id", m."deliveryKey", m."campaignId", m."revisionId", m."language", m."contactHash", m."acceptedAt"
           FROM "CrmMarketingSinkMessage" m
          WHERE m."tenantId" = $1
            AND m."contactHash" IS NOT NULL
            AND NOT EXISTS (
                SELECT 1 FROM "CrmCampaignDelivery" d
                 WHERE d."tenantId" = m."tenantId" AND d."deliveryKey" = m."deliveryKey"
            )
          ORDER BY m."acceptedAt", m."id"
          LIMIT $2`,
        tenantId,
        take,
    );
}

// ─── The sink's reports about what happened to a message (P09.3a) ───────

/** An event the sink reports about a message it accepted. */
export interface CrmSinkEventInput {
    sinkMessageId: string;
    kind: CrmMarketingEventKind;
    /** When it happened, as the provider says: possibly before an event reported earlier. */
    occurredAt: Date;
}

/**
 * The sink reports events about messages it accepted, in the caller's
 * transaction (the provider's own): its log keeps each once, stamped with
 * the sink's clock as reported, and answers their ids. Refused for a message
 * the sink never accepted.
 */
export async function emitMarketingSinkEventsInTx(db: PrismaTx, tenantId: string, events: readonly CrmSinkEventInput[]): Promise<string[]> {
    if (events.length === 0) return [];
    const messageIds = [...new Set(events.map((e) => e.sinkMessageId))];
    const known = await db.crmMarketingSinkMessage.findMany({
        where: { tenantId, id: { in: messageIds } },
        take: messageIds.length,
        select: { id: true },
    });
    if (known.length !== messageIds.length) throw internal('The sink reports only about messages it accepted.');
    const ids: string[] = [];
    // One insert per event, in the order given: the sink stamps each with its clock as it goes.
    for (const event of events) {
        const row = await db.crmMarketingSinkEvent.create({
            data: { tenantId, sinkMessageId: event.sinkMessageId, kind: event.kind, occurredAt: event.occurredAt },
            select: { id: true },
        });
        ids.push(row.id);
    }
    return ids;
}

/** A sink event, with the message it is about, as CRM reads it. */
export interface CrmSinkEventRow {
    id: string;
    sinkMessageId: string;
    kind: CrmMarketingEventKind;
    occurredAt: Date;
    emittedAt: Date;
    campaignId: string;
    purposeKey: string;
    contactHash: string | null;
    testUserId: string | null;
}

/**
 * The sink's events CRM has not recorded, in the order the sink reported
 * them, at most `take`. Read against CRM's own record, so after a restore
 * every event CRM forgot is read again.
 */
export async function readUnrecordedSinkEventsInTx(db: PrismaTx, tenantId: string, take: number): Promise<CrmSinkEventRow[]> {
    return db.$queryRawUnsafe<CrmSinkEventRow[]>(
        `SELECT e."id", e."sinkMessageId", e."kind"::text AS "kind", e."occurredAt", e."emittedAt",
                m."campaignId", m."purposeKey", m."contactHash", m."testUserId"
           FROM "CrmMarketingSinkEvent" e
           JOIN "CrmMarketingSinkMessage" m ON m."tenantId" = e."tenantId" AND m."id" = e."sinkMessageId"
          WHERE e."tenantId" = $1
            AND NOT EXISTS (
                SELECT 1 FROM "CrmCampaignDeliveryEvent" r
                 WHERE r."tenantId" = e."tenantId" AND r."providerEventId" = e."id"
            )
          ORDER BY e."emittedAt", e."id"
          LIMIT $2`,
        tenantId,
        take,
    );
}

/** How many of a campaign's sink events CRM has not recorded, counting at most `cap`. */
export async function countUnrecordedSinkEventsInTx(db: PrismaTx, tenantId: string, campaignId: string, cap: number): Promise<number> {
    const rows = await db.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS "n" FROM (
            SELECT 1 FROM "CrmMarketingSinkEvent" e
              JOIN "CrmMarketingSinkMessage" m ON m."tenantId" = e."tenantId" AND m."id" = e."sinkMessageId"
             WHERE e."tenantId" = $1 AND m."campaignId" = $2
               AND NOT EXISTS (
                   SELECT 1 FROM "CrmCampaignDeliveryEvent" r
                    WHERE r."tenantId" = e."tenantId" AND r."providerEventId" = e."id"
               )
             LIMIT $3
         ) pending`,
        tenantId,
        campaignId,
        cap,
    );
    return rows[0]?.n ?? 0;
}
