/**
 * CRM marketing audiences (Inflect Business P09.1): who a list, narrowed by a
 * segment, would reach, and why everybody else would not.
 *
 * An audience is read, never stored, in this phase: P09.2 freezes it. It is
 * decided by `decideAudience` (`src/lib/crm/marketing-audience.ts`) from the
 * list's ACTIVE subscriptions and two facts per address, each read once for
 * the whole audience: the deciding consent fact for the list's purpose (a
 * withdrawal outranks every grant) and the LATEST suppression. Anything not known is excluded. A reviewer gets counts
 * by reason and the eligible people a page at a time (a name and the first
 * letter and domain of the address); an excluded person is only counted, and
 * a private person is never named.
 *
 * The read is bounded: more than `CRM_AUDIENCE_MAX` subscriptions is refused
 * (409 `CRM_AUDIENCE_TOO_LARGE`) rather than decided over part of the list.
 */
import type { CrmContactChannel } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import type { ConsentFact } from '@/lib/crm/consent';
import { CRM_EVERY_PURPOSE } from '@/lib/crm/consent';
import {
    addressHintOf,
    countExclusions,
    CRM_AUDIENCE_MAX,
    CRM_AUDIENCE_PAGE_SIZE,
    decideAudience,
    parseSegmentRules,
    segmentKeeps,
    type CrmAudienceCandidate,
    type CrmAudienceDecision,
    type CrmAudienceExclusion,
    type CrmSegmentRules,
} from '@/lib/crm/marketing-audience';
import { assertCrmMarketer, isRecordId } from './policy';

// ─── Facts, one read per audience ───────────────────────────────────────

/**
 * The deciding consent fact for each address and a purpose: a withdrawal from
 * it or from every purpose, else a grant for it, the latest of its kind. One
 * row per address, ordered exactly as `readDecidingConsentFacts` orders one
 * address's (WITHDRAWN before GRANTED, then instant, then id), so no length of
 * history can push a withdrawal out of the read.
 */
export async function readDecidingConsentByHash(
    db: PrismaTx,
    tenantId: string,
    channel: CrmContactChannel,
    hashes: readonly string[],
    purposeKey: string,
): Promise<Map<string, ConsentFact & { contactHash: string }>> {
    const out = new Map<string, ConsentFact & { contactHash: string }>();
    if (hashes.length === 0) return out;
    const rows = await db.$queryRawUnsafe<
        Array<{ id: string; contactHash: string; purposeKey: string; kind: 'GRANTED' | 'WITHDRAWN'; occurredAt: Date; withdrawalCode: string | null }>
    >(
        `SELECT DISTINCT ON ("contactHash") "id", "contactHash", "purposeKey", "kind"::text AS "kind", "occurredAt", "withdrawalCode"
           FROM "CrmConsentEvent"
          WHERE "tenantId" = $1
            AND "channel" = $2::"CrmContactChannel"
            AND "contactHash" = ANY($3::text[])
            AND ("purposeKey" = $4 OR ("kind" = 'WITHDRAWN' AND "purposeKey" = $5))
          ORDER BY "contactHash", CASE WHEN "CrmConsentEvent"."kind" = 'WITHDRAWN' THEN 0 ELSE 1 END, "occurredAt" DESC, "id" DESC`,
        tenantId,
        channel,
        [...hashes],
        purposeKey,
        CRM_EVERY_PURPOSE,
    );
    for (const r of rows) out.set(r.contactHash, r);
    return out;
}

export interface CrmLatestSuppression {
    id: string;
    contactHash: string;
    kind: 'SUPPRESSED' | 'LIFTED';
    suppressionCode: string;
    occurredAt: Date;
}

/**
 * The latest suppression fact for each address. At the same instant a stop
 * outranks a lift, then the later id.
 */
export async function readLatestSuppressionByHash(
    db: PrismaTx,
    tenantId: string,
    channel: CrmContactChannel,
    hashes: readonly string[],
): Promise<Map<string, CrmLatestSuppression>> {
    const out = new Map<string, CrmLatestSuppression>();
    if (hashes.length === 0) return out;
    const rows = await db.$queryRawUnsafe<CrmLatestSuppression[]>(
        `SELECT DISTINCT ON ("contactHash") "id", "contactHash", "kind"::text AS "kind", "suppressionCode", "occurredAt"
           FROM "CrmSuppression"
          WHERE "tenantId" = $1
            AND "channel" = $2::"CrmContactChannel"
            AND "contactHash" = ANY($3::text[])
          ORDER BY "contactHash", "occurredAt" DESC, CASE WHEN "CrmSuppression"."kind" = 'SUPPRESSED' THEN 0 ELSE 1 END, "id" DESC`,
        tenantId,
        channel,
        [...hashes],
    );
    for (const r of rows) out.set(r.contactHash, r);
    return out;
}

// ─── The audience ───────────────────────────────────────────────────────

export interface CrmAudienceRow {
    personId: string;
    fullName: string;
    /** The address's first character and domain, never the rest. */
    addressHint: string | null;
    language: string;
    subscribedAt: string;
}

export interface CrmAudienceSummary {
    listId: string;
    segmentId: string | null;
    purposeKey: string;
    channel: CrmContactChannel;
    /** When the audience was decided. It is decided again on every read. */
    decidedAt: string;
    /** The list's active subscriptions. */
    subscriptions: number;
    /** Of those, the ones the segment leaves out. */
    outsideSegment: number;
    /** The ones decided: `eligible` plus every exclusion's count. */
    candidates: number;
    eligible: number;
    excluded: Array<{ reason: CrmAudienceExclusion; count: number }>;
    eligibleByLanguage: { bg: number; en: number };
    /** A page of the eligible people, in the order they were decided. */
    page: { rows: CrmAudienceRow[]; nextCursor: string | null };
}

export interface AudienceTarget {
    listId: string;
    segmentId: string | null;
    purposeKey: string;
    channel: CrmContactChannel;
    rules: CrmSegmentRules | null;
}

/** A segment whose stored rules no longer read is never applied as "everybody". */
function unreadableSegment(): ConflictError {
    return new ConflictError('This segment’s rules cannot be read. Save them again.', { reason: 'CRM_SEGMENT_RULES_UNREADABLE' });
}

function pageStart(cursor: string | undefined): number {
    if (cursor === undefined) return 0;
    if (!/^\d{1,5}$/.test(cursor)) throw badRequest('That page does not exist.', { reason: 'CRM_FIELD_INVALID', field: 'cursor' });
    return Number(cursor);
}

export interface CrmAudienceDecisions {
    /** The list's active subscriptions. */
    subscriptions: number;
    /** Every subscription the segment keeps, decided, in the order decided. */
    decisions: CrmAudienceDecision[];
    /** Each candidate person's name, for the eligible page only. */
    names: Map<string, string>;
}

/**
 * Decide every candidate of an audience in the caller's transaction: the
 * list's ACTIVE subscriptions the segment keeps, each with its reason. A
 * freeze (P09.2) keeps all of them; a read shows the eligible a page at a
 * time.
 */
export async function readAudienceDecisionsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    target: AudienceTarget,
): Promise<CrmAudienceDecisions> {
    const subscriptions = await db.crmListSubscription.findMany({
        where: { tenantId: ctx.tenantId, listId: target.listId, status: 'ACTIVE' },
        orderBy: [{ subscribedAt: 'asc' }, { id: 'asc' }],
        take: CRM_AUDIENCE_MAX + 1,
        select: {
            id: true,
            personId: true,
            language: true,
            subscribedAt: true,
            person: {
                select: {
                    visibility: true,
                    emailHash: true,
                    fullName: true,
                    accounts: {
                        where: { account: { visibility: 'TEAM' } },
                        take: 50,
                        select: { account: { select: { status: true } } },
                    },
                },
            },
        },
    });
    if (subscriptions.length > CRM_AUDIENCE_MAX) {
        throw new ConflictError(`An audience is decided over at most ${CRM_AUDIENCE_MAX} people. Narrow the list.`, {
            reason: 'CRM_AUDIENCE_TOO_LARGE',
            max: CRM_AUDIENCE_MAX,
        });
    }
    const names = new Map(subscriptions.map((s) => [s.personId, s.person.fullName]));
    const all: CrmAudienceCandidate[] = subscriptions.map((s) => ({
        subscriptionId: s.id,
        personId: s.personId,
        visibility: s.person.visibility,
        emailHash: s.person.emailHash,
        language: s.language,
        subscribedAt: s.subscribedAt,
        accountStatuses: s.person.accounts.map((a) => a.account.status),
    }));
    const candidates = all.filter((c) => segmentKeeps(target.rules, c));
    const hashes = [...new Set(candidates.filter((c) => c.visibility === 'TEAM' && c.emailHash).map((c) => c.emailHash as string))];
    const consentByHash = await readDecidingConsentByHash(db, ctx.tenantId, target.channel, hashes, target.purposeKey);
    const suppressions = await readLatestSuppressionByHash(db, ctx.tenantId, target.channel, hashes);
    const suppressedHashes = new Set([...suppressions.values()].filter((s) => s.kind === 'SUPPRESSED').map((s) => s.contactHash));
    const decisions = decideAudience(candidates, { consentByHash, suppressedHashes }, target.purposeKey);
    return { subscriptions: all.length, decisions, names };
}

/** Decide an audience in the caller's transaction. */
export async function decideAudienceInTx(
    db: PrismaTx,
    ctx: RequestContext,
    target: AudienceTarget,
    cursor?: string,
): Promise<CrmAudienceSummary> {
    const start = pageStart(cursor);
    const { subscriptions, decisions, names } = await readAudienceDecisionsInTx(db, ctx, target);

    const eligible = decisions.filter((d) => d.reason === 'ELIGIBLE').map((d) => d.candidate);
    const slice = eligible.slice(start, start + CRM_AUDIENCE_PAGE_SIZE);
    const addresses = slice.length
        ? await db.crmPerson.findMany({
              where: { tenantId: ctx.tenantId, id: { in: slice.map((c) => c.personId) }, visibility: 'TEAM' },
              take: slice.length,
              select: { id: true, emailAddress: true },
          })
        : [];
    const hintOf = new Map(addresses.map((p) => [p.id, addressHintOf(p.emailAddress)]));
    return {
        listId: target.listId,
        segmentId: target.segmentId,
        purposeKey: target.purposeKey,
        channel: target.channel,
        decidedAt: new Date().toISOString(),
        subscriptions,
        outsideSegment: subscriptions - decisions.length,
        candidates: decisions.length,
        eligible: eligible.length,
        excluded: countExclusions(decisions),
        eligibleByLanguage: {
            bg: eligible.filter((c) => c.language === 'bg').length,
            en: eligible.filter((c) => c.language === 'en').length,
        },
        page: {
            rows: slice.map((c) => ({
                personId: c.personId,
                fullName: names.get(c.personId) ?? '',
                addressHint: hintOf.get(c.personId) ?? null,
                language: c.language,
                subscribedAt: c.subscribedAt.toISOString(),
            })),
            nextCursor: start + CRM_AUDIENCE_PAGE_SIZE < eligible.length ? String(start + CRM_AUDIENCE_PAGE_SIZE) : null,
        },
    };
}

function listNotFound(): Error {
    return notFound('List not found.', { reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
}

/**
 * A list's audience, narrowed by one of its segments when one is named: what
 * a campaign for it would reach now.
 */
export async function readCrmListAudience(
    ctx: RequestContext,
    listId: string,
    query: { segmentId?: string; cursor?: string } = {},
): Promise<CrmAudienceSummary> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    if (!isRecordId(listId)) throw listNotFound();
    return runInTenantContext(ctx, async (db) => {
        const list = await db.crmMarketingList.findFirst({
            where: { tenantId: ctx.tenantId, id: listId },
            select: { id: true, purposeKey: true, channel: true },
        });
        if (!list) throw listNotFound();
        let rules: CrmSegmentRules | null = null;
        let segmentId: string | null = null;
        if (query.segmentId !== undefined) {
            const segment = isRecordId(query.segmentId)
                ? await db.crmSegment.findFirst({
                      where: { tenantId: ctx.tenantId, id: query.segmentId, listId: list.id },
                      select: { id: true, rulesJson: true },
                  })
                : null;
            if (!segment) throw notFound('Segment not found.', { reason: 'CRM_SEGMENT_NOT_FOUND' });
            rules = parseSegmentRules(segment.rulesJson);
            if (!rules) throw unreadableSegment();
            segmentId = segment.id;
        }
        return decideAudienceInTx(
            db,
            ctx,
            { listId: list.id, segmentId, purposeKey: list.purposeKey, channel: list.channel, rules },
            query.cursor,
        );
    });
}

/** A campaign's audience: its list, narrowed by its segment, decided now. */
export async function readCrmCampaignAudience(
    ctx: RequestContext,
    campaignId: string,
    query: { cursor?: string } = {},
): Promise<CrmAudienceSummary> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    const missing = () => notFound('Campaign not found.', { reason: 'CRM_CAMPAIGN_NOT_FOUND' });
    if (!isRecordId(campaignId)) throw missing();
    return runInTenantContext(ctx, async (db) => {
        const campaign = await db.crmCampaign.findFirst({
            where: { tenantId: ctx.tenantId, id: campaignId },
            select: { id: true, listId: true, segmentId: true, purposeKey: true, channel: true, segment: { select: { rulesJson: true } } },
        });
        if (!campaign) throw missing();
        let rules: CrmSegmentRules | null = null;
        if (campaign.segment) {
            rules = parseSegmentRules(campaign.segment.rulesJson);
            if (!rules) throw unreadableSegment();
        }
        return decideAudienceInTx(
            db,
            ctx,
            {
                listId: campaign.listId,
                segmentId: campaign.segmentId,
                purposeKey: campaign.purposeKey,
                channel: campaign.channel,
                rules,
            },
            query.cursor,
        );
    });
}
