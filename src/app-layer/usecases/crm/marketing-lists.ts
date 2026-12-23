/**
 * CRM marketing lists and subscriptions (Inflect Business P09.1).
 *
 * A list sends one consent purpose's messages on one channel (e-mail only in
 * this release). A marketer (`crm.campaigns_manage`, a person) makes lists
 * and puts people on them. Being on a list is NOT consent: a subscription
 * records the contact basis on record when it was made (the deciding grant,
 * its form version and the words agreed to), and who may be sent to is
 * decided whenever an audience is read (`marketing-audience.ts`), from the
 * facts as they stand then.
 *
 * A private person is never put on a list (EXCLUDED `RESTRICTED`, never
 * named): a private record is its owner's alone. Adding is serialised per
 * list (the list's row lock), so two requests at once add each person once;
 * the database holds one ACTIVE subscription per list and person (partial
 * unique) behind it. Removing stamps the subscription; adding again is a new
 * row, so the history of who was on a list, and on what basis, is kept.
 */
import type { CrmContactChannel, CrmMarketingRecordStatus, CrmSubscriptionSource, CrmSubscriptionStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { nameKey } from '@/lib/crm/normalize';
import { CRM_PURPOSE_KEY } from '@/lib/crm/intake-definition';
import { CRM_EVERY_PURPOSE, consentEligibility, type ConsentEligibilityReason } from '@/lib/crm/consent';
import { CRM_AUDIENCE_MAX, CRM_MARKETING_LANGUAGES, type CrmMarketingLanguage } from '@/lib/crm/marketing-audience';
import { assertCrmMarketer, isRecordId, visiblePersonWhere } from './policy';
import { staleVersion } from './records';
import { readDecidingConsentByHash } from './marketing-audience';

export const CRM_MARKETING_LIST_PAGE_MAX = 100;
export const CRM_LIST_SUBSCRIPTION_PAGE_MAX = 100;
/** The most people one request puts on a list by name. */
export const CRM_LIST_SUBSCRIPTION_ADD_MAX = 100;

export interface CrmMarketingListView {
    id: string;
    label: string;
    purposeKey: string;
    channel: CrmContactChannel;
    defaultLanguage: string;
    status: CrmMarketingRecordStatus;
    version: number;
    activeSubscriptions: number;
    createdAt: string;
    updatedAt: string;
}

const listSelect = {
    id: true,
    listLabel: true,
    purposeKey: true,
    channel: true,
    defaultLanguage: true,
    status: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmMarketingListSelect;

type ListRow = Prisma.CrmMarketingListGetPayload<{ select: typeof listSelect }>;

function viewOf(row: ListRow, activeSubscriptions: number): CrmMarketingListView {
    return {
        id: row.id,
        label: row.listLabel,
        purposeKey: row.purposeKey,
        channel: row.channel,
        defaultLanguage: row.defaultLanguage,
        status: row.status,
        version: row.version,
        activeSubscriptions,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function listNotFound(): Error {
    return notFound('List not found.', { reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
}

/** A label of 1 to 120 characters on one line. */
export function marketingLabelOf(value: unknown, field: string): string {
    const label = typeof value === 'string' ? singleLineText(value) : null;
    if (!label || label.length > 120) {
        throw badRequest('Name it in 1 to 120 characters.', { reason: 'CRM_MARKETING_LABEL_INVALID', field });
    }
    return label;
}

function languageOf(value: unknown, field: string): CrmMarketingLanguage {
    if (typeof value !== 'string' || !(CRM_MARKETING_LANGUAGES as readonly string[]).includes(value)) {
        throw badRequest('Choose Bulgarian or English.', { reason: 'CRM_MARKETING_LANGUAGE_INVALID', field });
    }
    return value as CrmMarketingLanguage;
}

async function activeCountsOf(db: PrismaTx, tenantId: string, listIds: string[]): Promise<Map<string, number>> {
    if (listIds.length === 0) return new Map();
    const groups = await db.crmListSubscription.groupBy({
        by: ['listId'],
        where: { tenantId, listId: { in: listIds }, status: 'ACTIVE' },
        _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.listId, g._count._all]));
}

async function readListInTx(db: PrismaTx, ctx: RequestContext, listId: string): Promise<ListRow | null> {
    if (!isRecordId(listId)) return null;
    return db.crmMarketingList.findFirst({ where: { tenantId: ctx.tenantId, id: listId }, select: listSelect });
}

/** Lock a list's row for the rest of the transaction; null when there is none. */
export async function lockListInTx(db: PrismaTx, ctx: RequestContext, listId: string): Promise<ListRow | null> {
    if (!isRecordId(listId)) return null;
    await db.$queryRawUnsafe('SELECT "id" FROM "CrmMarketingList" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, listId);
    return readListInTx(db, ctx, listId);
}

// ─── Lists ──────────────────────────────────────────────────────────────

export interface CrmMarketingListCreateInput {
    label: string;
    purposeKey: string;
    channel?: CrmContactChannel;
    defaultLanguage: string;
}

/** A marketer makes a list for one purpose on e-mail. */
export async function createCrmMarketingList(ctx: RequestContext, input: CrmMarketingListCreateInput): Promise<CrmMarketingListView> {
    await assertCrmMarketer(ctx);
    const label = marketingLabelOf(input.label, 'label');
    if (typeof input.purposeKey !== 'string' || input.purposeKey === CRM_EVERY_PURPOSE || !CRM_PURPOSE_KEY.test(input.purposeKey)) {
        throw badRequest('That is not a purpose code.', { reason: 'CRM_PURPOSE_KEY', field: 'purposeKey' });
    }
    const channel = input.channel ?? 'EMAIL';
    if (channel !== 'EMAIL') {
        throw badRequest('Campaigns are sent by e-mail only.', { reason: 'CRM_CAMPAIGN_CHANNEL', field: 'channel' });
    }
    const defaultLanguage = languageOf(input.defaultLanguage, 'defaultLanguage');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.crmMarketingList.create({
            data: {
                tenantId: ctx.tenantId,
                listLabel: label,
                listLabelKey: nameKey(label).slice(0, 120),
                purposeKey: input.purposeKey,
                channel,
                defaultLanguage,
                createdByUserId: ctx.userId as string,
            },
            select: listSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_MARKETING_LIST_CREATED',
            entityType: 'CrmMarketingList',
            entityId: row.id,
            details: 'Marketing list created',
            detailsJson: { category: 'custom', event: 'crm_marketing_list_created', purposeKey: row.purposeKey, channel },
        });
        return viewOf(row, 0);
    });
}

export interface CrmMarketingListUpdateInput {
    expectedVersion: number;
    label?: string;
    defaultLanguage?: string;
    /** Archive the list: final. Refused while a draft campaign uses it. */
    archive?: true;
}

/** A marketer renames a list, changes its default language or archives it, naming the version read. */
export async function updateCrmMarketingList(
    ctx: RequestContext,
    listId: string,
    input: CrmMarketingListUpdateInput,
): Promise<CrmMarketingListView> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    const data: Prisma.CrmMarketingListUpdateManyMutationInput = {};
    const changed: string[] = [];
    if (input.label !== undefined) {
        const label = marketingLabelOf(input.label, 'label');
        data.listLabel = label;
        data.listLabelKey = nameKey(label).slice(0, 120);
        changed.push('label');
    }
    if (input.defaultLanguage !== undefined) {
        data.defaultLanguage = languageOf(input.defaultLanguage, 'defaultLanguage');
        changed.push('defaultLanguage');
    }
    if (input.archive === true) {
        data.status = 'ARCHIVED';
        changed.push('status');
    }
    return runInTenantContext(ctx, async (db) => {
        const before = await lockListInTx(db, ctx, listId);
        if (!before) throw listNotFound();
        if (before.status === 'ARCHIVED') {
            throw new ConflictError('An archived list cannot be changed.', { reason: 'CRM_MARKETING_LIST_ARCHIVED' });
        }
        if (before.version !== input.expectedVersion) throw staleVersion('CrmMarketingList', before.version);
        const effective = changed.filter((f) =>
            f === 'label' ? data.listLabel !== before.listLabel : f === 'defaultLanguage' ? data.defaultLanguage !== before.defaultLanguage : true,
        );
        const counts = await activeCountsOf(db, ctx.tenantId, [before.id]);
        if (effective.length === 0) return viewOf(before, counts.get(before.id) ?? 0);
        if (data.status === 'ARCHIVED') {
            const inUse = await db.crmCampaign.count({ where: { tenantId: ctx.tenantId, listId: before.id, status: { not: 'ARCHIVED' } } });
            if (inUse > 0) {
                throw new ConflictError('A campaign still uses this list. Archive the campaign first.', { reason: 'CRM_MARKETING_LIST_IN_USE' });
            }
        }
        const moved = await db.crmMarketingList.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count !== 1) throw staleVersion('CrmMarketingList', before.version);
        const after = (await readListInTx(db, ctx, before.id))!;
        await logEvent(db, ctx, {
            action: 'CRM_MARKETING_LIST_UPDATED',
            entityType: 'CrmMarketingList',
            entityId: after.id,
            details: 'Marketing list changed',
            detailsJson: {
                category: 'custom',
                event: 'crm_marketing_list_updated',
                changedFields: effective,
                fromStatus: before.status,
                toStatus: after.status,
            },
        });
        return viewOf(after, counts.get(after.id) ?? 0);
    });
}

/** The workspace's lists, newest change first, archived ones only when asked. */
export async function listCrmMarketingLists(
    ctx: RequestContext,
    query: { status?: CrmMarketingRecordStatus; cursor?: string; limit?: number } = {},
): Promise<{ items: CrmMarketingListView[]; nextCursor: string | null }> {
    await assertCrmMarketer(ctx);
    if (query.status !== undefined && query.status !== 'ACTIVE' && query.status !== 'ARCHIVED') {
        throw badRequest('Choose a status.', { reason: 'CRM_FIELD_INVALID', field: 'status' });
    }
    const take = Math.max(1, Math.min(CRM_MARKETING_LIST_PAGE_MAX, Math.trunc(query.limit ?? 50)));
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmMarketingList.findMany({
            where: { tenantId: ctx.tenantId, status: query.status ?? 'ACTIVE' },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: listSelect,
        });
        const page = rows.slice(0, take);
        const counts = await activeCountsOf(db, ctx.tenantId, page.map((r) => r.id));
        const items = page.map((r) => viewOf(r, counts.get(r.id) ?? 0));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** One list. */
export async function getCrmMarketingList(ctx: RequestContext, listId: string): Promise<CrmMarketingListView> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    return runInTenantContext(ctx, async (db) => {
        const row = await readListInTx(db, ctx, listId);
        if (!row) throw listNotFound();
        const counts = await activeCountsOf(db, ctx.tenantId, [row.id]);
        return viewOf(row, counts.get(row.id) ?? 0);
    });
}

// ─── Subscriptions ──────────────────────────────────────────────────────

export interface CrmListSubscriptionView {
    id: string;
    listId: string;
    /** Null for a person who has since been made private: never named. */
    personId: string | null;
    personName: string | null;
    restricted: boolean;
    language: string;
    status: CrmSubscriptionStatus;
    source: CrmSubscriptionSource;
    /** The contact basis on record when the person was added, or null. */
    basis: { consentAt: string; policyVersion: string } | null;
    subscribedAt: string;
    removedAt: string | null;
}

const subscriptionSelect = {
    id: true,
    listId: true,
    personId: true,
    language: true,
    status: true,
    source: true,
    consentAt: true,
    policyVersion: true,
    subscribedAt: true,
    removedAt: true,
    person: { select: { fullName: true, visibility: true } },
} satisfies Prisma.CrmListSubscriptionSelect;

type SubscriptionRow = Prisma.CrmListSubscriptionGetPayload<{ select: typeof subscriptionSelect }>;

function subscriptionViewOf(row: SubscriptionRow): CrmListSubscriptionView {
    const restricted = row.person.visibility !== 'TEAM';
    return {
        id: row.id,
        listId: row.listId,
        personId: restricted ? null : row.personId,
        personName: restricted ? null : row.person.fullName,
        restricted,
        language: row.language,
        status: row.status,
        source: row.source,
        basis: row.consentAt && row.policyVersion ? { consentAt: row.consentAt.toISOString(), policyVersion: row.policyVersion } : null,
        subscribedAt: row.subscribedAt.toISOString(),
        removedAt: row.removedAt ? row.removedAt.toISOString() : null,
    };
}

/** A list's subscriptions, newest first; removed ones only when asked. */
export async function listCrmListSubscriptions(
    ctx: RequestContext,
    listId: string,
    query: { status?: CrmSubscriptionStatus; cursor?: string; limit?: number } = {},
): Promise<{ items: CrmListSubscriptionView[]; nextCursor: string | null }> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    if (query.status !== undefined && query.status !== 'ACTIVE' && query.status !== 'REMOVED') {
        throw badRequest('Choose a status.', { reason: 'CRM_FIELD_INVALID', field: 'status' });
    }
    const take = Math.max(1, Math.min(CRM_LIST_SUBSCRIPTION_PAGE_MAX, Math.trunc(query.limit ?? 50)));
    return runInTenantContext(ctx, async (db) => {
        const list = await readListInTx(db, ctx, listId);
        if (!list) throw listNotFound();
        const rows = await db.crmListSubscription.findMany({
            where: { tenantId: ctx.tenantId, listId: list.id, status: query.status ?? 'ACTIVE' },
            orderBy: [{ subscribedAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: subscriptionSelect,
        });
        const page = rows.slice(0, take);
        return {
            items: page.map(subscriptionViewOf),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

/** The contact basis of a grant: when it was given, under which form version, and the words' hash. */
interface ContactBasis {
    consentEventId: string;
    consentAt: Date;
    policyVersion: string;
    labelHash: string;
}

async function basisOf(db: PrismaTx, tenantId: string, grantIds: string[]): Promise<Map<string, ContactBasis>> {
    if (grantIds.length === 0) return new Map();
    const rows = await db.crmConsentEvent.findMany({
        where: { tenantId, id: { in: grantIds }, kind: 'GRANTED' },
        take: grantIds.length,
        select: { id: true, occurredAt: true, labelHash: true, formVersion: { select: { number: true, form: { select: { publicId: true } } } } },
    });
    const out = new Map<string, ContactBasis>();
    for (const r of rows) {
        if (!r.labelHash || !r.formVersion) continue;
        out.set(r.id, {
            consentEventId: r.id,
            consentAt: r.occurredAt,
            policyVersion: `${r.formVersion.form.publicId}@v${r.formVersion.number}`,
            labelHash: r.labelHash,
        });
    }
    return out;
}

export type CrmSubscriptionAddOutcome = 'ADDED' | 'EXISTING' | 'EXCLUDED';
export type CrmSubscriptionAddExclusion = 'NOT_FOUND' | 'RESTRICTED' | 'NO_ADDRESS';

export interface CrmSubscriptionAddRow {
    personId: string;
    outcome: CrmSubscriptionAddOutcome;
    reason?: CrmSubscriptionAddExclusion;
    subscriptionId?: string;
    /** Consent for the list's purpose now: an added person who is not GRANTED is excluded from every audience until they are. */
    consent?: ConsentEligibilityReason;
}

/**
 * A marketer puts named people on a list, each answered: ADDED, EXISTING or
 * EXCLUDED with a code. A private or unknown person is EXCLUDED as
 * `RESTRICTED` / `NOT_FOUND` and never named; a person with no address is
 * `NO_ADDRESS`. Each answer says the person's consent for the list's purpose
 * now, because being on a list sends nothing by itself.
 */
export async function addCrmListSubscriptions(
    ctx: RequestContext,
    listId: string,
    input: { personIds: string[]; language?: string },
): Promise<{ list: CrmMarketingListView; rows: CrmSubscriptionAddRow[] }> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    const ids = Array.isArray(input.personIds) ? input.personIds : [];
    if (ids.length === 0 || ids.length > CRM_LIST_SUBSCRIPTION_ADD_MAX || new Set(ids).size !== ids.length) {
        throw badRequest(`Name 1 to ${CRM_LIST_SUBSCRIPTION_ADD_MAX} different people.`, { reason: 'CRM_FIELD_INVALID', field: 'personIds' });
    }
    const language = input.language === undefined ? null : languageOf(input.language, 'language');
    return runInTenantContext(ctx, async (db) => {
        const list = await lockListInTx(db, ctx, listId);
        if (!list) throw listNotFound();
        if (list.status === 'ARCHIVED') {
            throw new ConflictError('Nobody is added to an archived list.', { reason: 'CRM_MARKETING_LIST_ARCHIVED' });
        }
        const known = ids.filter(isRecordId);
        // A private person the caller does not own is not found, never named;
        // their own private person is RESTRICTED: no audience holds it.
        const people = await db.crmPerson.findMany({
            where: { tenantId: ctx.tenantId, id: { in: known }, ...visiblePersonWhere(ctx) },
            take: known.length,
            select: { id: true, visibility: true, emailHash: true },
        });
        const byId = new Map(people.map((p) => [p.id, p]));
        const existing = await db.crmListSubscription.findMany({
            where: { tenantId: ctx.tenantId, listId: list.id, status: 'ACTIVE', personId: { in: known } },
            take: known.length,
            select: { id: true, personId: true },
        });
        const existingOf = new Map(existing.map((s) => [s.personId, s.id]));
        const hashes = [...new Set(people.filter((p) => p.visibility === 'TEAM' && p.emailHash).map((p) => p.emailHash as string))];
        const deciding = await readDecidingConsentByHash(db, ctx.tenantId, list.channel, hashes, list.purposeKey);
        const grantIds = [...deciding.values()].filter((f) => f.kind === 'GRANTED').map((f) => f.id);
        const bases = await basisOf(db, ctx.tenantId, grantIds);

        const rows: CrmSubscriptionAddRow[] = [];
        let added = 0;
        for (const personId of ids) {
            const person = byId.get(personId);
            if (!person) {
                rows.push({ personId, outcome: 'EXCLUDED', reason: 'NOT_FOUND' });
                continue;
            }
            if (person.visibility !== 'TEAM') {
                rows.push({ personId, outcome: 'EXCLUDED', reason: 'RESTRICTED' });
                continue;
            }
            if (!person.emailHash) {
                rows.push({ personId, outcome: 'EXCLUDED', reason: 'NO_ADDRESS' });
                continue;
            }
            const fact = deciding.get(person.emailHash);
            const consent = consentEligibility(fact ? [fact] : [], list.purposeKey).reason;
            const already = existingOf.get(personId);
            if (already) {
                rows.push({ personId, outcome: 'EXISTING', subscriptionId: already, consent });
                continue;
            }
            const basis = fact && fact.kind === 'GRANTED' ? bases.get(fact.id) ?? null : null;
            const created = await db.crmListSubscription.create({
                data: {
                    tenantId: ctx.tenantId,
                    listId: list.id,
                    personId,
                    contactHash: person.emailHash,
                    language: language ?? list.defaultLanguage,
                    source: 'MANUAL',
                    subscribedByUserId: ctx.userId as string,
                    ...(basis ?? {}),
                },
                select: { id: true },
            });
            added += 1;
            rows.push({ personId, outcome: 'ADDED', subscriptionId: created.id, consent });
        }
        if (added > 0) {
            await logEvent(db, ctx, {
                action: 'CRM_LIST_SUBSCRIPTIONS_ADDED',
                entityType: 'CrmMarketingList',
                entityId: list.id,
                details: 'People added to a marketing list',
                detailsJson: { category: 'custom', event: 'crm_list_subscriptions_added', source: 'MANUAL', added, asked: ids.length },
            });
        }
        const counts = await activeCountsOf(db, ctx.tenantId, [list.id]);
        return { list: viewOf(list, counts.get(list.id) ?? 0), rows };
    });
}

export type CrmConsentedAddSkip = 'EXISTING' | 'NO_PERSON' | 'SHARED_ADDRESS' | 'RESTRICTED';

/**
 * A marketer puts on a list everybody who consented to the list's purpose and
 * has not withdrawn, each with their latest grant as their basis. An address
 * that names no person, more than one person, or a private one is skipped and
 * counted, never named. More than `CRM_AUDIENCE_MAX` addresses is refused.
 */
export async function addConsentedCrmListSubscriptions(
    ctx: RequestContext,
    listId: string,
    input: { language?: string } = {},
): Promise<{ list: CrmMarketingListView; added: number; skipped: Array<{ reason: CrmConsentedAddSkip; count: number }> }> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    const language = input.language === undefined ? null : languageOf(input.language, 'language');
    return runInTenantContext(ctx, async (db) => {
        const list = await lockListInTx(db, ctx, listId);
        if (!list) throw listNotFound();
        if (list.status === 'ARCHIVED') {
            throw new ConflictError('Nobody is added to an archived list.', { reason: 'CRM_MARKETING_LIST_ARCHIVED' });
        }
        // The deciding fact for every address that ever had one for this
        // purpose; the grants among them are the consented addresses.
        const deciding = await db.$queryRawUnsafe<Array<{ id: string; contactHash: string; kind: 'GRANTED' | 'WITHDRAWN' }>>(
            `SELECT "id", "contactHash", "kind" FROM (
                 SELECT DISTINCT ON ("contactHash") "id", "contactHash", "kind"::text AS "kind"
                   FROM "CrmConsentEvent"
                  WHERE "tenantId" = $1
                    AND "channel" = $2::"CrmContactChannel"
                    AND "contactHash" IN (
                        SELECT "contactHash" FROM "CrmConsentEvent"
                         WHERE "tenantId" = $1 AND "channel" = $2::"CrmContactChannel" AND "purposeKey" = $3 AND "kind" = 'GRANTED'
                    )
                    AND ("purposeKey" = $3 OR ("kind" = 'WITHDRAWN' AND "purposeKey" = $4))
                  ORDER BY "contactHash", CASE WHEN "CrmConsentEvent"."kind" = 'WITHDRAWN' THEN 0 ELSE 1 END, "occurredAt" DESC, "id" DESC
             ) d
             WHERE "kind" = 'GRANTED'
             ORDER BY "contactHash"
             LIMIT $5`,
            ctx.tenantId,
            list.channel,
            list.purposeKey,
            CRM_EVERY_PURPOSE,
            CRM_AUDIENCE_MAX + 1,
        );
        if (deciding.length > CRM_AUDIENCE_MAX) {
            throw new ConflictError(`At most ${CRM_AUDIENCE_MAX} consented addresses are added at once.`, {
                reason: 'CRM_AUDIENCE_TOO_LARGE',
                max: CRM_AUDIENCE_MAX,
            });
        }
        const hashes = deciding.map((d) => d.contactHash);
        const people = hashes.length
            ? await db.crmPerson.findMany({
                  where: { tenantId: ctx.tenantId, emailHash: { in: hashes } },
                  take: CRM_AUDIENCE_MAX * 4,
                  select: { id: true, visibility: true, emailHash: true },
              })
            : [];
        const byHash = new Map<string, typeof people>();
        for (const p of people) {
            const list_ = byHash.get(p.emailHash as string) ?? [];
            list_.push(p);
            byHash.set(p.emailHash as string, list_);
        }
        const skipped = new Map<CrmConsentedAddSkip, number>([
            ['EXISTING', 0],
            ['NO_PERSON', 0],
            ['SHARED_ADDRESS', 0],
            ['RESTRICTED', 0],
        ]);
        const chosen: Array<{ personId: string; hash: string; grantId: string }> = [];
        for (const d of deciding) {
            const matched = byHash.get(d.contactHash) ?? [];
            if (matched.length === 0) skipped.set('NO_PERSON', (skipped.get('NO_PERSON') ?? 0) + 1);
            else if (matched.length > 1) skipped.set('SHARED_ADDRESS', (skipped.get('SHARED_ADDRESS') ?? 0) + 1);
            else if (matched[0].visibility !== 'TEAM') skipped.set('RESTRICTED', (skipped.get('RESTRICTED') ?? 0) + 1);
            else chosen.push({ personId: matched[0].id, hash: d.contactHash, grantId: d.id });
        }
        const existing = chosen.length
            ? await db.crmListSubscription.findMany({
                  where: { tenantId: ctx.tenantId, listId: list.id, status: 'ACTIVE', personId: { in: chosen.map((c) => c.personId) } },
                  take: chosen.length,
                  select: { personId: true },
              })
            : [];
        const on = new Set(existing.map((e) => e.personId));
        const fresh = chosen.filter((c) => !on.has(c.personId));
        skipped.set('EXISTING', chosen.length - fresh.length);
        const bases = await basisOf(db, ctx.tenantId, fresh.map((c) => c.grantId));
        const data = fresh.flatMap((c) => {
            const basis = bases.get(c.grantId);
            if (!basis) return [];
            return [
                {
                    tenantId: ctx.tenantId,
                    listId: list.id,
                    personId: c.personId,
                    contactHash: c.hash,
                    language: language ?? list.defaultLanguage,
                    source: 'CONSENT' as const,
                    subscribedByUserId: ctx.userId as string,
                    ...basis,
                },
            ];
        });
        if (data.length > 0) await db.crmListSubscription.createMany({ data });
        if (data.length > 0) {
            await logEvent(db, ctx, {
                action: 'CRM_LIST_SUBSCRIPTIONS_ADDED',
                entityType: 'CrmMarketingList',
                entityId: list.id,
                details: 'Consented people added to a marketing list',
                detailsJson: { category: 'custom', event: 'crm_list_subscriptions_added', source: 'CONSENT', added: data.length },
            });
        }
        const counts = await activeCountsOf(db, ctx.tenantId, [list.id]);
        return {
            list: viewOf(list, counts.get(list.id) ?? 0),
            added: data.length,
            skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count })),
        };
    });
}

/** A marketer takes a person off a list. The subscription is stamped, never deleted. */
export async function removeCrmListSubscription(ctx: RequestContext, subscriptionId: string): Promise<CrmListSubscriptionView> {
    await assertCrmMarketer(ctx, 'CrmListSubscription', isRecordId(subscriptionId) ? subscriptionId : '-');
    const missing = () => notFound('Subscription not found.', { reason: 'CRM_LIST_SUBSCRIPTION_NOT_FOUND' });
    if (!isRecordId(subscriptionId)) throw missing();
    return runInTenantContext(ctx, async (db) => {
        const before = await db.crmListSubscription.findFirst({
            where: { tenantId: ctx.tenantId, id: subscriptionId },
            select: subscriptionSelect,
        });
        if (!before) throw missing();
        if (before.status === 'REMOVED') return subscriptionViewOf(before);
        const moved = await db.crmListSubscription.updateMany({
            where: { tenantId: ctx.tenantId, id: before.id, status: 'ACTIVE' },
            data: { status: 'REMOVED', removedAt: new Date(), removedByUserId: ctx.userId as string },
        });
        const after = (await db.crmListSubscription.findFirst({ where: { tenantId: ctx.tenantId, id: before.id }, select: subscriptionSelect }))!;
        if (moved.count === 1) {
            await logEvent(db, ctx, {
                action: 'CRM_LIST_SUBSCRIPTION_REMOVED',
                entityType: 'CrmListSubscription',
                entityId: after.id,
                details: 'Person taken off a marketing list',
                detailsJson: { category: 'custom', event: 'crm_list_subscription_removed', listId: after.listId },
            });
        }
        return subscriptionViewOf(after);
    });
}
