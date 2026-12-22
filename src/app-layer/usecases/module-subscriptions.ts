/**
 * The one writer of module subscriptions and of the module billing event log
 * (Inflect Business P12.1a; evidence E31, decision U26).
 *
 * ═══ WHAT IT DECIDES, AND WHAT IT DOES NOT ═══
 *
 * An organization's commercial right to each module offer (CRM, ERP, or both
 * as Inflect Business) is recorded here, from billing events. It decides
 * eligibility and nothing else: it never grants a module to an organization
 * (the platform operator's grant, `org-module-grants.ts`), never switches one
 * on for a workspace, and never gives a person a key. The reader intersects
 * the three (`module-grants.server.ts`, from P12.1b). Platform billing stays
 * apart from ERP's invoices: nothing here posts to a ledger.
 *
 * ═══ ONE EVENT, ONCE, IN ITS OWN ORDER ═══
 *
 *   - Every event names its provider and the provider's own event id, unique
 *     together (`ModuleBillingEvent_provider_providerEventId_key`). A second
 *     delivery with the same content is a DUPLICATE: it returns the first
 *     delivery's outcome and writes nothing. The same id with other content
 *     (another organization, offer, kind, time or terms) is refused, 409
 *     `MODULE_BILLING_EVENT_ID_REUSED`, and writes nothing.
 *   - An event no later than the subscription's last event is STALE and
 *     changes nothing (`planModuleBillingEvent`), so an upgrade replayed after
 *     a downgrade never brings the downgraded right back.
 *   - Events for one organization are written one at a time, under its
 *     advisory lock (`org-module-subscription:<organizationId>`), taken first
 *     in the transaction, so two events at once are judged in turn against
 *     what the other wrote.
 *   - Every event that is not a duplicate is logged with its outcome, in the
 *     same transaction as the subscription it moved: the log and the
 *     subscriptions never disagree, and a refused or stale event stays on
 *     record beside the ones that applied.
 *
 * ═══ A PAYMENT NOBODY CAN CONFIRM (P12.2b) ═══
 *
 * A `PAYMENT_UNCERTAIN` event holds the subscription (`paymentHeldSince`)
 * until the operator reconciles it with an `OPERATOR` payment result. While
 * held, an event that would give more is refused `PAYMENT_HELD` and logged,
 * and nothing anybody holds now changes (`planModuleBillingEvent`). The
 * doubt reaches the hold's modules: while one offer's payment is held, an
 * offer sharing a module with it gives no more either (a Business trial does
 * not reopen a held ERP), and an offer sharing none (CRM beside ERP) is not
 * touched.
 *
 * ═══ WHO MAY SEND ONE ═══
 *
 * The platform operator, on the platform key, with a `SANDBOX` or `OPERATOR`
 * event (the route). Paid checkout is not built (U07 open, its safe default:
 * sandbox plans, checkout off), so no `STRIPE` event has a caller yet. An
 * audit-edition organization is refused (409 `MODULE_NOT_OFFERED_TO_EDITION`),
 * as a module grant is.
 *
 * The platform's own schedule sends one kind (P12.2c): `ENDED`, from the
 * `LIFECYCLE` provider, for a subscription left read-only
 * `MODULE_LIFECYCLE.readOnlyDaysBeforeEnd` after its grace, through
 * `offboardLapsedModuleSubscription` and the same command, so the event log,
 * the lock, the stale rule and the brake apply to it as to any other event.
 * Nothing else here is called by the schedule but the lifecycle read.
 *
 * ═══ AUDITED ═══
 *
 * An event that changed a subscription writes one
 * `ORG_MODULE_SUBSCRIPTION_CHANGED` row on the organization's trail, actor
 * SYSTEM, after the write commits (`appendOrgAuditEntry` takes its own lock);
 * a failure there is logged at ERROR and does not undo the change, as the
 * grant writer behaves. An event that changed nothing is on the event log,
 * not the trail.
 *
 * `tests/guards/module-subscription-single-seam.test.ts` holds this file as
 * the only writer of both tables.
 */
import { createHash } from 'node:crypto';
import {
    Prisma,
    type ModuleBillingEventKind,
    type ModuleBillingEventOutcome,
    type ModuleBillingProvider,
    type ModuleOffer,
} from '@prisma/client';
import prisma from '@/lib/prisma';
import { ConflictError, notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { getBillingMode } from '@/lib/billing/billing-mode';
import { MODULE_PLAN_CHANGES_ACTIVE } from '@/lib/billing/module-plan-brake';
import {
    MODULE_OFFERS,
    OFFER_MODULES,
    commercialTermsOf,
    type ModuleCommercialTerm,
    type ModuleOfferId,
    type ModuleSubscriptionStatusId,
} from '@/lib/billing/module-plans';
import {
    planModuleBillingEvent,
    type ModuleBillingEventKindId,
    type ModuleBillingPlan,
} from '@/lib/billing/module-subscription-transitions';
import {
    offboardingEventId,
    offboardingEventTime,
    offboardingOf,
    type LifecycleSubscriptionFacts,
} from '@/lib/billing/module-lifecycle';
import { GRANTED_MODULES } from '@/lib/modules/gate';
import { MODULE_NOT_OFFERED_TO_EDITION } from './org-module-grants';

/** The refusal code for a provider event id already used for another event. */
export const MODULE_BILLING_EVENT_ID_REUSED = 'MODULE_BILLING_EVENT_ID_REUSED' as const;

/** The refusal code while the plan-change brake is on. */
export const MODULE_PLAN_CHANGES_PAUSED = 'MODULE_PLAN_CHANGES_PAUSED' as const;

/** The providers the operator's route may name. `STRIPE` waits for checkout (U07). */
export const OPERATOR_BILLING_PROVIDERS = ['SANDBOX', 'OPERATOR'] as const;

/** The most events the operator's read returns, newest first. */
const EVENT_READ_CAP = 100;

export interface ModuleBillingEventInput {
    readonly organizationSlug: string;
    readonly provider: ModuleBillingProvider;
    readonly providerEventId: string;
    readonly offer: ModuleOfferId;
    readonly kind: ModuleBillingEventKindId;
    readonly occurredAt: Date;
    readonly seats?: number | null;
    readonly trialDays?: number | null;
    readonly graceDays?: number | null;
    readonly exitWindowDays?: number | null;
    readonly requestId?: string | null;
}

export interface ModuleSubscriptionView {
    readonly offer: ModuleOfferId;
    readonly status: ModuleSubscriptionStatusId;
    readonly provider: ModuleBillingProvider;
    readonly seats: number | null;
    readonly trialEndsAt: string | null;
    readonly graceEndsAt: string | null;
    readonly endedAt: string | null;
    readonly exportUntil: string | null;
    /** When a payment whose result is not known was reported; `null` when none is held. */
    readonly paymentHeldSince: string | null;
    readonly lastEventAt: string;
    readonly version: number;
}

export interface ModuleBillingEventResult {
    readonly organizationSlug: string;
    readonly offer: ModuleOfferId;
    readonly kind: ModuleBillingEventKindId;
    readonly outcome: ModuleBillingEventOutcome;
    readonly code: string | null;
    /** True when this delivery repeated an event already recorded; nothing was written. */
    readonly duplicate: boolean;
    /** The subscription after the event, or `null` when the organization holds none for the offer. */
    readonly subscription: ModuleSubscriptionView | null;
}

/**
 * The event's content, as a digest: what a second delivery under the same id
 * must repeat exactly. Keys in a fixed order; absent terms are `null`.
 */
export function moduleBillingEventFingerprint(organizationId: string, e: ModuleBillingEventInput): string {
    const content = [
        organizationId,
        e.offer,
        e.kind,
        e.occurredAt.toISOString(),
        e.seats === undefined ? 'unset' : e.seats,
        e.trialDays ?? null,
        e.graceDays ?? null,
        e.exitWindowDays ?? null,
    ];
    return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

const SUBSCRIPTION_SELECT = {
    id: true,
    offer: true,
    status: true,
    provider: true,
    seats: true,
    trialEndsAt: true,
    graceEndsAt: true,
    endedAt: true,
    exportUntil: true,
    paymentHeldSince: true,
    lastEventAt: true,
    version: true,
} as const;

type SubscriptionRow = Prisma.OrganizationModuleSubscriptionGetPayload<{ select: typeof SUBSCRIPTION_SELECT }>;

function viewOf(row: SubscriptionRow | null): ModuleSubscriptionView | null {
    if (!row) return null;
    return {
        offer: row.offer as ModuleOfferId,
        status: row.status as ModuleSubscriptionStatusId,
        provider: row.provider,
        seats: row.seats,
        trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
        graceEndsAt: row.graceEndsAt?.toISOString() ?? null,
        endedAt: row.endedAt?.toISOString() ?? null,
        exportUntil: row.exportUntil?.toISOString() ?? null,
        paymentHeldSince: row.paymentHeldSince?.toISOString() ?? null,
        lastEventAt: row.lastEventAt.toISOString(),
        version: row.version,
    };
}

function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

async function readOrganization(slug: string): Promise<{ id: string; slug: string }> {
    const org = await prisma.organization.findUnique({ where: { slug }, select: { id: true, slug: true } });
    if (!org) throw notFound(`Organization not found: ${slug}`);
    return org;
}

/**
 * The answer to a delivery whose provider and event id are already recorded:
 * the first delivery's outcome when the content is the same, a refusal when
 * it is not.
 */
async function answerRecorded(
    org: { id: string; slug: string },
    input: ModuleBillingEventInput,
    fingerprint: string,
): Promise<ModuleBillingEventResult | null> {
    const recorded = await prisma.moduleBillingEvent.findUnique({
        where: { provider_providerEventId: { provider: input.provider, providerEventId: input.providerEventId } },
        select: { organizationId: true, fingerprint: true, outcome: true, outcomeCode: true },
    });
    if (!recorded) return null;
    if (recorded.organizationId !== org.id || recorded.fingerprint !== fingerprint) {
        throw new ConflictError('This billing event id was already used for another event.', {
            reason: MODULE_BILLING_EVENT_ID_REUSED,
        });
    }
    const subscription = await prisma.organizationModuleSubscription.findUnique({
        where: { organizationId_offer: { organizationId: org.id, offer: input.offer as ModuleOffer } },
        select: SUBSCRIPTION_SELECT,
    });
    return {
        organizationSlug: org.slug,
        offer: input.offer,
        kind: input.kind,
        outcome: recorded.outcome,
        code: recorded.outcomeCode,
        duplicate: true,
        subscription: viewOf(subscription),
    };
}

function codeOf(plan: ModuleBillingPlan): string | null {
    return plan.outcome === 'APPLIED' ? null : plan.code;
}

/**
 * Record one module billing event and apply it to the organization's
 * subscription for the offer. Platform key only: the route verifies the key
 * before it calls this, and no other caller exists yet.
 */
export async function recordModuleBillingEvent(input: ModuleBillingEventInput): Promise<ModuleBillingEventResult> {
    if (!MODULE_PLAN_CHANGES_ACTIVE) {
        throw new ConflictError('Module plan changes are paused. Send the event again later.', {
            reason: MODULE_PLAN_CHANGES_PAUSED,
        });
    }
    const org = await readOrganization(input.organizationSlug);
    const fingerprint = moduleBillingEventFingerprint(org.id, input);

    const repeated = await answerRecorded(org, input, fingerprint);
    if (repeated) return repeated;

    if ((await readTenantEdition({ organizationId: org.id })) === 'AUDIT') {
        throw new ConflictError('An audit-edition organization is not offered a module.', {
            reason: MODULE_NOT_OFFERED_TO_EDITION,
        });
    }

    const offer = input.offer as ModuleOffer;
    let written: { plan: ModuleBillingPlan; before: SubscriptionRow | null; after: SubscriptionRow | null } | 'DUPLICATE';
    try {
        written = await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`org-module-subscription:${org.id}`}))`;
            // A delivery of the same event that committed while this one waited.
            const raced = await tx.moduleBillingEvent.count({
                where: { provider: input.provider, providerEventId: input.providerEventId },
            });
            if (raced > 0) return 'DUPLICATE' as const;

            const before = await tx.organizationModuleSubscription.findUnique({
                where: { organizationId_offer: { organizationId: org.id, offer } },
                select: SUBSCRIPTION_SELECT,
            });
            const sharing = MODULE_OFFERS.filter(
                (o) => o !== input.offer && OFFER_MODULES[o].some((m) => OFFER_MODULES[input.offer].includes(m)),
            );
            const heldOnSharedModule =
                (await tx.organizationModuleSubscription.count({
                    where: { organizationId: org.id, offer: { in: sharing as ModuleOffer[] }, paymentHeldSince: { not: null } },
                })) > 0;
            const now = new Date();
            const plan = planModuleBillingEvent(before, input, now, { heldOnSharedModule });

            let after: SubscriptionRow | null = before;
            if (plan.outcome === 'APPLIED' || plan.outcome === 'IGNORED') {
                const state = {
                    status: plan.next.status,
                    seats: plan.next.seats,
                    trialEndsAt: plan.next.trialEndsAt,
                    graceEndsAt: plan.next.graceEndsAt,
                    endedAt: plan.next.endedAt,
                    exportUntil: plan.next.exportUntil,
                    paymentHeldSince: plan.next.paymentHeldSince,
                    lastEventAt: input.occurredAt,
                };
                if (before === null) {
                    after = await tx.organizationModuleSubscription.create({
                        data: { organizationId: org.id, offer, provider: input.provider, ...state },
                        select: SUBSCRIPTION_SELECT,
                    });
                } else {
                    const moved = await tx.organizationModuleSubscription.updateMany({
                        where: { id: before.id, version: before.version },
                        data: { ...state, provider: input.provider, version: before.version + 1 },
                    });
                    if (moved.count !== 1) {
                        // The lock makes this unreachable; never write the event over a lost race.
                        throw new ConflictError('The module subscription changed meanwhile.', {
                            reason: 'MODULE_SUBSCRIPTION_CHANGED_MEANWHILE',
                        });
                    }
                    after = await tx.organizationModuleSubscription.findUnique({
                        where: { id: before.id },
                        select: SUBSCRIPTION_SELECT,
                    });
                }
            }

            await tx.moduleBillingEvent.create({
                data: {
                    organizationId: org.id,
                    provider: input.provider,
                    providerEventId: input.providerEventId,
                    offer,
                    kind: input.kind as ModuleBillingEventKind,
                    occurredAt: input.occurredAt,
                    seats: input.seats ?? null,
                    seatsStated: input.seats !== undefined,
                    trialDays: input.trialDays ?? null,
                    graceDays: input.graceDays ?? null,
                    exitWindowDays: input.exitWindowDays ?? null,
                    fingerprint,
                    outcome: plan.outcome,
                    outcomeCode: codeOf(plan),
                    subscriptionVersion:
                        plan.outcome === 'APPLIED' || plan.outcome === 'IGNORED' ? (after?.version ?? null) : null,
                },
            });
            return { plan, before, after };
        });
    } catch (err) {
        // The same provider and id committed by another organization's
        // delivery at the same moment (each organization has its own lock).
        if (isUniqueViolation(err)) written = 'DUPLICATE';
        else throw err;
    }

    if (written === 'DUPLICATE') {
        const answer = await answerRecorded(org, input, fingerprint);
        if (answer) return answer;
        throw new ConflictError('This billing event could not be recorded. Send it again.', {
            reason: 'MODULE_BILLING_EVENT_UNSETTLED',
        });
    }

    const { plan, before, after } = written;
    if (plan.outcome === 'APPLIED') {
        try {
            await appendOrgAuditEntry({
                organizationId: org.id,
                actorUserId: null,
                actorType: 'SYSTEM',
                targetUserId: null,
                action: 'ORG_MODULE_SUBSCRIPTION_CHANGED',
                detailsJson: {
                    by: input.provider === 'LIFECYCLE' ? 'lifecycle' : 'platform-operator',
                    provider: input.provider,
                    providerEventId: input.providerEventId,
                    offer: input.offer,
                    kind: input.kind,
                    from: before?.status ?? null,
                    to: after?.status ?? null,
                    seats: after?.seats ?? null,
                    paymentHeld: (after?.paymentHeldSince ?? null) !== null,
                    paymentHeldBefore: (before?.paymentHeldSince ?? null) !== null,
                    version: after?.version ?? null,
                },
                requestId: input.requestId ?? null,
            });
        } catch (err) {
            logger.error('module-subscriptions.audit_emit_failed', {
                component: 'module-subscriptions',
                organizationId: org.id,
                offer: input.offer,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    logger.info('module billing event recorded', {
        component: 'module-subscriptions',
        organizationId: org.id,
        provider: input.provider,
        offer: input.offer,
        kind: input.kind,
        outcome: plan.outcome,
        code: codeOf(plan),
    });
    return {
        organizationSlug: org.slug,
        offer: input.offer,
        kind: input.kind,
        outcome: plan.outcome,
        code: codeOf(plan),
        duplicate: false,
        subscription: viewOf(after),
    };
}

export interface ModuleBillingEventView {
    readonly provider: ModuleBillingProvider;
    readonly providerEventId: string;
    readonly offer: ModuleOfferId;
    readonly kind: ModuleBillingEventKindId;
    readonly occurredAt: string;
    readonly receivedAt: string;
    readonly outcome: ModuleBillingEventOutcome;
    readonly code: string | null;
    readonly subscriptionVersion: number | null;
}

export interface OrganizationModuleSubscriptionsView {
    readonly organizationSlug: string;
    readonly billingMode: 'SAAS' | 'SELFHOSTED';
    readonly subscriptions: ModuleSubscriptionView[];
    /** Each module's commercial term now. Eligibility only: a grant and the workspace's own switch still decide. */
    readonly terms: ModuleCommercialTerm[];
    /** The newest events first, at most 100. */
    readonly events: ModuleBillingEventView[];
}

/** The organization's subscriptions, the terms they give now and the event log. Platform key only. */
export async function getOrganizationModuleSubscriptionsAsPlatform(input: {
    organizationSlug: string;
}): Promise<OrganizationModuleSubscriptionsView> {
    const org = await readOrganization(input.organizationSlug);
    const [rows, events] = await Promise.all([
        prisma.organizationModuleSubscription.findMany({
            where: { organizationId: org.id },
            select: SUBSCRIPTION_SELECT,
            take: MODULE_OFFERS.length,
        }),
        prisma.moduleBillingEvent.findMany({
            where: { organizationId: org.id },
            select: {
                provider: true,
                providerEventId: true,
                offer: true,
                kind: true,
                occurredAt: true,
                receivedAt: true,
                outcome: true,
                outcomeCode: true,
                subscriptionVersion: true,
            },
            orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
            take: EVENT_READ_CAP,
        }),
    ]);
    const mode = getBillingMode();
    const subscriptions = MODULE_OFFERS.flatMap((o) => {
        const view = viewOf(rows.find((r) => r.offer === o) ?? null);
        return view ? [view] : [];
    });
    return {
        organizationSlug: org.slug,
        billingMode: mode,
        subscriptions,
        terms: commercialTermsOf(rows, new Date(), mode, GRANTED_MODULES),
        events: events.map((e) => ({
            provider: e.provider,
            providerEventId: e.providerEventId,
            offer: e.offer as ModuleOfferId,
            kind: e.kind as ModuleBillingEventKindId,
            occurredAt: e.occurredAt.toISOString(),
            receivedAt: e.receivedAt.toISOString(),
            outcome: e.outcome,
            code: e.outcomeCode,
            subscriptionVersion: e.subscriptionVersion,
        })),
    };
}

// ─── The lifecycle schedule (P12.2c) ────────────────────────────────

/** A subscription as the lifecycle job reads it: its facts, its organization and its version. */
export interface LifecycleSubscriptionRow extends LifecycleSubscriptionFacts {
    readonly id: string;
    readonly organizationId: string;
    readonly organizationSlug: string;
    readonly lastEventAt: Date;
    readonly version: number;
}

/**
 * One page of every organization's subscriptions, by id, for the lifecycle
 * job (`module-subscription-lifecycle`). A suspended subscription carries the
 * time of its latest applied suspension, read from the event log in one
 * grouped read for the page, which names its suspension notice.
 */
export async function readModuleSubscriptionsForLifecycle(
    afterId: string | null,
    take: number,
): Promise<LifecycleSubscriptionRow[]> {
    const rows = await prisma.organizationModuleSubscription.findMany({
        where: afterId === null ? {} : { id: { gt: afterId } },
        select: { ...SUBSCRIPTION_SELECT, organizationId: true, organization: { select: { slug: true } } },
        orderBy: { id: 'asc' },
        take,
    });
    const suspended = rows.filter((r) => r.status === 'SUSPENDED');
    const suspensions =
        suspended.length === 0
            ? []
            : await prisma.moduleBillingEvent.groupBy({
                  by: ['organizationId', 'offer'],
                  where: {
                      organizationId: { in: [...new Set(suspended.map((r) => r.organizationId))] },
                      kind: 'SUSPENDED',
                      outcome: 'APPLIED',
                  },
                  _max: { occurredAt: true },
              });
    const suspendedAt = (organizationId: string, offer: string): Date | null =>
        suspensions.find((g) => g.organizationId === organizationId && g.offer === offer)?._max.occurredAt ?? null;
    return rows.map((r) => ({
        id: r.id,
        organizationId: r.organizationId,
        organizationSlug: r.organization.slug,
        offer: r.offer,
        status: r.status,
        seats: r.seats,
        trialEndsAt: r.trialEndsAt,
        graceEndsAt: r.graceEndsAt,
        endedAt: r.endedAt,
        exportUntil: r.exportUntil,
        paymentHeldSince: r.paymentHeldSince,
        suspendedAt: r.status === 'SUSPENDED' ? suspendedAt(r.organizationId, r.offer) : null,
        lastEventAt: r.lastEventAt,
        version: r.version,
    }));
}

/** What the schedule did with one subscription due to be ended. */
export type ModuleOffboardingOutcome =
    /** Not due: in use, not lapsed long enough, held, or suspended. */
    | 'NOT_DUE'
    /** Due, and ended now. */
    | 'ENDED'
    /** Due, and the writer did not end it (a later event, the event already sent today). */
    | 'NOT_ENDED';

/**
 * End a subscription left read-only too long (`offboardingOf`), as an `ENDED`
 * event from the `LIFECYCLE` provider with the default exit window. The
 * caller asks the plan-change brake first; with it on, the writer refuses.
 */
export async function offboardLapsedModuleSubscription(
    row: LifecycleSubscriptionRow,
    now: Date,
): Promise<{ readonly outcome: ModuleOffboardingOutcome; readonly result: ModuleBillingEventResult | null }> {
    const due = offboardingOf(row, now);
    if (due === null) return { outcome: 'NOT_DUE', result: null };
    const result = await recordModuleBillingEvent({
        organizationSlug: row.organizationSlug,
        provider: 'LIFECYCLE',
        providerEventId: offboardingEventId(row.id, row.version),
        offer: row.offer as ModuleOfferId,
        kind: 'ENDED',
        occurredAt: offboardingEventTime(due.dueAt, now, row.lastEventAt),
        requestId: 'job:module-subscription-lifecycle',
    });
    const ended = !result.duplicate && result.outcome === 'APPLIED' && result.subscription?.status === 'ENDED';
    return { outcome: ended ? 'ENDED' : 'NOT_ENDED', result };
}
