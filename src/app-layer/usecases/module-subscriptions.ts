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
 *     a downgrade never brings the downgraded right back. An event that would
 *     create a subscription is also judged against the organization's other
 *     subscriptions sharing a module with it (`billingContextOf`, P12.H): a
 *     second trial of a module is refused, and an event no later than what
 *     they have seen is STALE, so a late ERP activation cannot reopen ERP
 *     after Business was downgraded to CRM.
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
 * event (the route). An organization OWNER, for one kind only: a trial of an
 * offer, as a `SANDBOX` event (`startModuleTrialAsOwner`, P12.2d, the sandbox
 * checkout), named on its audit row. Stripe, for what an organization's card
 * pays for (`applyCardPayments`, below), once the payment webhook has checked
 * its signature. Nobody can start paying by card yet: checkout stays off
 * (`MODULE_PAID_CHECKOUT_ACTIVE`; U07 open, its safe default: sandbox plans,
 * checkout off). An audit-edition organization is refused (409
 * `MODULE_NOT_OFFERED_TO_EDITION`), as a module grant is.
 *
 * Whoever sends it, an event for an offer that is not sold is refused (409
 * `MODULE_OFFER_NOT_SOLD_YET`) before anything is read or logged: a row of the
 * event log names its offer too, and a container that does not know the offer
 * fails on either table. `PM` is that offer today (`SOLD_OFFERS`).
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
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { getBillingMode, type BillingMode } from '@/lib/billing/billing-mode';
import { MODULE_PLAN_CHANGES_ACTIVE } from '@/lib/billing/module-plan-brake';
import { MODULE_PAID_CHECKOUT_ACTIVE } from '@/lib/billing/module-checkout-brake';
import { cardPaymentEvents, type CardPaymentEvent, type CardSubscription, type PaidForNothing } from '@/lib/billing/module-card-payments';
import { freeUntil, moduleCheckoutRefusal, type ModuleCheckoutRefusal } from '@/lib/billing/module-checkout';
import { isSoldByCard, offerOfPrice } from '@/lib/billing/module-prices';
import { moduleTrialRefusal, type ModuleTrialRefusal } from '@/lib/billing/module-trial';
import {
    MODULE_OFFERS,
    MODULE_PLAN_DEFAULTS,
    OFFER_MODULES,
    SOLD_OFFERS,
    commercialTermsOf,
    isSoldOffer,
    type ModuleCommercialTerm,
    type ModuleOfferId,
    type ModuleSubscriptionStatusId,
} from '@/lib/billing/module-plans';
import {
    billingContextOf,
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
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { isOrgOwner } from '@/lib/org-roles';
import { readOrganizationGrantedModules } from '@/lib/server/module-grants.server';
import type { OrgContext } from '../types';
import { MODULE_NOT_OFFERED_TO_EDITION } from './org-module-grants';

/** The refusal code for a provider event id already used for another event. */
export const MODULE_BILLING_EVENT_ID_REUSED = 'MODULE_BILLING_EVENT_ID_REUSED' as const;

/** The refusal code for an offer the readers know and nobody may write yet (`SOLD_OFFERS`). */
export const MODULE_OFFER_NOT_SOLD_YET = 'MODULE_OFFER_NOT_SOLD_YET' as const;

/** The refusal code while the plan-change brake is on. */
export const MODULE_PLAN_CHANGES_PAUSED = 'MODULE_PLAN_CHANGES_PAUSED' as const;

/** The providers the operator's route may name. `STRIPE` is the payment webhook's. */
export const OPERATOR_BILLING_PROVIDERS = ['SANDBOX', 'OPERATOR'] as const;

/** What an event nobody sent by hand is called on the audit row. */
const UNATTENDED_PROVIDERS: Partial<Record<ModuleBillingProvider, string>> = { LIFECYCLE: 'lifecycle', STRIPE: 'card-payment' };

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
    /**
     * The organization owner who sent the event themselves (P12.2d, a trial
     * from the plans screen); `null` or absent for the platform operator and
     * the schedule. Names the actor on the audit row, never the fingerprint.
     */
    readonly actorUserId?: string | null;
    /**
     * The Stripe subscription that stands behind the offer after the event,
     * `null` for none (`applyCardPayments` alone). Absent keeps what is stored:
     * an operator who lifts a suspension does not stop the card's payments.
     */
    readonly stripeSubscriptionId?: string | null;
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
    stripeSubscriptionId: true,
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

export function assertOfferSold(offer: ModuleOfferId): void {
    if (!isSoldOffer(offer)) {
        throw new ConflictError('This plan is not offered yet.', { reason: MODULE_OFFER_NOT_SOLD_YET });
    }
}

function assertPlanChangesOn(): void {
    if (!MODULE_PLAN_CHANGES_ACTIVE) {
        throw new ConflictError('Module plan changes are paused. Send the event again later.', {
            reason: MODULE_PLAN_CHANGES_PAUSED,
        });
    }
}

const notOfferedToEdition = (): ConflictError =>
    new ConflictError('An audit-edition organization is not offered a module.', { reason: MODULE_NOT_OFFERED_TO_EDITION });

function codeOf(plan: ModuleBillingPlan): string | null {
    return plan.outcome === 'APPLIED' ? null : plan.code;
}

/**
 * Record one module billing event and apply it to the organization's
 * subscription for the offer. The platform operator's act: the route verifies
 * the platform key before it calls this, and the one other caller is
 * `scripts/erp-on.ts`, which an approved `VM apply` run starts.
 */
export async function recordModuleBillingEvent(input: ModuleBillingEventInput): Promise<ModuleBillingEventResult> {
    assertOfferSold(input.offer);
    assertPlanChangesOn();
    const org = await readOrganization(input.organizationSlug);
    const fingerprint = moduleBillingEventFingerprint(org.id, input);

    const repeated = await answerRecorded(org, input, fingerprint);
    if (repeated) return repeated;

    // An end is recorded there too: a card that paid before the edition changed has to be able to stop.
    if (input.kind !== 'ENDED' && (await readTenantEdition({ organizationId: org.id })) === 'AUDIT') {
        throw notOfferedToEdition();
    }

    let written: WrittenEvent | 'DUPLICATE';
    try {
        written = await prisma.$transaction(async (tx) => {
            await lockSubscriptions(tx, org.id);
            return writeBillingEvent(tx, org.id, input, fingerprint);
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

    await announceBillingEvent(org, input, written);
    const { plan, after } = written;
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

/** An event as it was written: what it did, and the subscription before and after it. */
interface WrittenEvent {
    readonly plan: ModuleBillingPlan;
    readonly before: SubscriptionRow | null;
    readonly after: SubscriptionRow | null;
}

/** One at a time for an organization: what is read after it stands still until the transaction ends. */
async function lockSubscriptions(tx: PrismaTx, organizationId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`org-module-subscription:${organizationId}`}))`;
}

/** Reads, plans and writes one event, under the organization's lock (`lockSubscriptions`). */
async function writeBillingEvent(tx: PrismaTx, organizationId: string, input: ModuleBillingEventInput, fingerprint: string): Promise<WrittenEvent | 'DUPLICATE'> {
    const offer = input.offer as ModuleOffer;
    // A delivery of the same event that committed while this one waited.
    const raced = await tx.moduleBillingEvent.count({
        where: { provider: input.provider, providerEventId: input.providerEventId },
    });
    if (raced > 0) return 'DUPLICATE' as const;

    const before = await tx.organizationModuleSubscription.findUnique({
        where: { organizationId_offer: { organizationId, offer } },
        select: SUBSCRIPTION_SELECT,
    });
    const sharing = MODULE_OFFERS.filter(
        (o) => o !== input.offer && OFFER_MODULES[o].some((m) => OFFER_MODULES[input.offer].includes(m)),
    );
    // The organization's other subscriptions on a shared module, one per offer at most.
    const others = await tx.organizationModuleSubscription.findMany({
        where: { organizationId, offer: { in: sharing as ModuleOffer[] } },
        select: { offer: true, status: true, paymentHeldSince: true, lastEventAt: true },
        take: MODULE_OFFERS.length,
    });
    const now = new Date();
    const plan = planModuleBillingEvent(before, input, now, billingContextOf(input.offer, others));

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
            ...(input.stripeSubscriptionId !== undefined && { stripeSubscriptionId: input.stripeSubscriptionId }),
        };
        if (before === null) {
            after = await tx.organizationModuleSubscription.create({
                data: { organizationId, offer, provider: input.provider, ...state },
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
            organizationId,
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
}

/** The audit row and the log line of an event that is committed. */
async function announceBillingEvent(org: { id: string; slug: string }, input: ModuleBillingEventInput, written: WrittenEvent): Promise<void> {
    const { plan, before, after } = written;
    if (plan.outcome === 'APPLIED') {
        try {
            const owner = input.actorUserId ?? null;
            await appendOrgAuditEntry({
                organizationId: org.id,
                actorUserId: owner,
                actorType: owner === null ? 'SYSTEM' : 'USER',
                targetUserId: null,
                action: 'ORG_MODULE_SUBSCRIPTION_CHANGED',
                detailsJson: {
                    by: owner !== null ? 'organization-owner' : (UNATTENDED_PROVIDERS[input.provider] ?? 'platform-operator'),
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

// ─── The organization's own plans (P12.2d) ──────────────────────────

/** The refusal code when somebody other than an organization owner starts a trial. */
export const MODULE_TRIAL_OWNER_ONLY = 'MODULE_TRIAL_OWNER_ONLY' as const;

/** The refusal code for a trial command id already used for another offer. */
export const MODULE_TRIAL_COMMAND_REUSED = 'MODULE_TRIAL_COMMAND_REUSED' as const;

/** The refusal code when the writer recorded the trial and did not start it. */
export const MODULE_TRIAL_NOT_STARTED = 'MODULE_TRIAL_NOT_STARTED' as const;

/**
 * Each trial refusal as the command answers it, with its sentence. A switch
 * of literal sentences, not a table, so the error dictionary's collector
 * finds every one to translate.
 */
function trialRefusalError(refusal: ModuleTrialRefusal): ConflictError {
    switch (refusal) {
        case 'NOT_OFFERED':
            return new ConflictError('An audit-edition organization is not offered a module.', {
                reason: MODULE_NOT_OFFERED_TO_EDITION,
            });
        case 'SELF_HOSTED':
            return new ConflictError(
                'A self-hosted deployment holds every granted module in full; there is nothing to try.',
                { reason: 'MODULE_TRIAL_SELF_HOSTED' },
            );
        case 'NOT_GRANTED':
            return new ConflictError('This organization has not been granted every module of this plan.', {
                reason: 'MODULE_TRIAL_NOT_GRANTED',
            });
        case 'ALREADY_SUBSCRIBED':
            return new ConflictError('This organization has already tried or bought a module of this plan.', {
                reason: 'MODULE_TRIAL_ALREADY_USED',
            });
        case 'HELD_WITHOUT_PLAN':
            return new ConflictError(
                'This organization already has full use of a module of this plan, with no plan and no end date. A trial would end that.',
                { reason: 'MODULE_TRIAL_HELD_WITHOUT_PLAN' },
            );
    }
}

/**
 * The organization's plans are an owner's or admin's (`canManageModules`).
 * The routes ask it through `requireOrgPermission`, which audits a refusal;
 * asked again here so no other caller reads or starts a plan without it.
 */
export function assertMayManagePlans(ctx: OrgContext): void {
    if (!ctx.permissions.canManageModules) {
        throw forbidden('Only an organization owner or admin can manage module plans.');
    }
}

/** The provider event id of an owner's trial: one per organization and command. */
export function ownerTrialEventId(organizationId: string, commandId: string): string {
    return `owner-trial:${organizationId}:${commandId}`;
}

export interface ModuleOfferPlanView {
    readonly offer: ModuleOfferId;
    readonly modules: GrantedModuleId[];
    /** The organization's subscription to the offer, or `null` when it has none. */
    readonly subscription: ModuleSubscriptionView | null;
    /** Why a trial of the offer would be refused now; `null` when one may start. */
    readonly trialRefusal: ModuleTrialRefusal | null;
    /** Why it could not be bought by card now; `null` when it could. Asked with checkout off too: `paidCheckout` says that. */
    readonly checkoutRefusal: ModuleCheckoutRefusal | null;
    /** Until when it would be free if it were bought now, during a trial; `null` when it is charged at once. */
    readonly freeUntil: string | null;
    /** Whether a card pays for it: its seats, its card and its end are changed at Stripe. */
    readonly paidByCard: boolean;
}

export interface OrganizationModulePlansView {
    readonly organizationSlug: string;
    readonly billingMode: BillingMode;
    /** Off until its terms are approved (U07), and while plan changes are paused: plans are bought through the platform operator. */
    readonly paidCheckout: 'OFF' | 'AVAILABLE';
    /** Whether the reader may start a trial: an organization owner. An admin reads the plans. */
    readonly canStartTrials: boolean;
    /** Whether the reader may pay, or change what is paid for: an organization owner too. */
    readonly canPay: boolean;
    /** The days a trial runs, then its grace, before the module turns read-only. */
    readonly trial: { readonly trialDays: number; readonly graceDays: number };
    /** The commercially governed modules granted to the organization now. */
    readonly granted: GrantedModuleId[];
    readonly offers: ModuleOfferPlanView[];
    /** Each granted module's commercial term now. Eligibility only: the workspace's own switch still decides. */
    readonly terms: ModuleCommercialTerm[];
}

async function readTrialFacts(organizationId: string) {
    const [edition, granted, rows] = await Promise.all([
        readTenantEdition({ organizationId }),
        readOrganizationGrantedModules(organizationId),
        prisma.organizationModuleSubscription.findMany({
            where: { organizationId },
            select: SUBSCRIPTION_SELECT,
            take: MODULE_OFFERS.length,
        }),
    ]);
    return {
        edition,
        billingMode: getBillingMode(),
        granted,
        rows,
        subscribedOffers: rows.map((r) => r.offer),
    };
}

type PlanFacts = Awaited<ReturnType<typeof readTrialFacts>>;

function checkoutRefusalOf(offer: ModuleOfferId, facts: PlanFacts): ModuleCheckoutRefusal | null {
    return moduleCheckoutRefusal({ offer, ...facts, byCard: isSoldByCard(offer), subscriptions: facts.rows });
}

/** Why the organization could not buy the offer by card now, or `null`, and until when it would be free (`module-card-payments.ts`). */
export async function readModuleCheckout(
    organizationId: string,
    offer: ModuleOfferId,
): Promise<{ readonly refusal: ModuleCheckoutRefusal | null; readonly freeUntil: Date | null }> {
    const facts = await readTrialFacts(organizationId);
    return { refusal: checkoutRefusalOf(offer, facts), freeUntil: freeUntil(offer, facts.rows, new Date()) };
}

/**
 * The organization's module plans as its owners and admins read them: each
 * offer that is sold, the organization's subscription to it, whether a trial
 * would start now, and the terms the subscriptions give. The route takes
 * `canManageModules`; only an owner is offered a trial (`canStartTrials`).
 */
export async function readModulePlansForOrganization(ctx: OrgContext): Promise<OrganizationModulePlansView> {
    assertMayManagePlans(ctx);
    const facts = await readTrialFacts(ctx.organizationId);
    return {
        organizationSlug: ctx.orgSlug,
        billingMode: facts.billingMode,
        paidCheckout: MODULE_PAID_CHECKOUT_ACTIVE && MODULE_PLAN_CHANGES_ACTIVE ? 'AVAILABLE' : 'OFF',
        canStartTrials: isOrgOwner(ctx.orgRole),
        canPay: isOrgOwner(ctx.orgRole),
        trial: { trialDays: MODULE_PLAN_DEFAULTS.trialDays, graceDays: MODULE_PLAN_DEFAULTS.graceDays },
        granted: facts.granted,
        offers: SOLD_OFFERS.map((offer) => ({
            offer,
            modules: [...OFFER_MODULES[offer]],
            subscription: viewOf(facts.rows.find((r) => r.offer === offer) ?? null),
            trialRefusal: moduleTrialRefusal({ offer, ...facts }),
            checkoutRefusal: checkoutRefusalOf(offer, facts),
            freeUntil: freeUntil(offer, facts.rows, new Date())?.toISOString() ?? null,
            paidByCard: facts.rows.some((r) => r.offer === offer && r.stripeSubscriptionId !== null),
        })),
        terms: commercialTermsOf(facts.rows, new Date(), facts.billingMode, facts.granted),
    };
}

async function auditTrialRefusal(ctx: OrgContext, offer: ModuleOfferId): Promise<void> {
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: 'ORG_AUTHZ_DENIED',
            detailsJson: { reason: MODULE_TRIAL_OWNER_ONLY, orgRole: ctx.orgRole, offer },
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('audit: failed to record ORG_AUTHZ_DENIED', {
            component: 'module-subscriptions',
            requestId: ctx.requestId,
            organizationId: ctx.organizationId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

export interface ModuleTrialResult {
    readonly offer: ModuleOfferId;
    /** True when this command had already started the trial; nothing was written. */
    readonly duplicate: boolean;
    readonly subscription: ModuleSubscriptionView | null;
}

/**
 * Start a trial of one offer, as the organization's owner (the sandbox
 * checkout, P12.2d). It is a `TRIAL_STARTED` event from the `SANDBOX`
 * provider through the one writer, so the event log, the organization's lock,
 * the brake and the audit row apply as to the operator's events; the row
 * names the owner (`by: 'organization-owner'`).
 *
 * A command id makes it safe to send again: the event id is the
 * organization's and the command's, and a second send replays the first
 * event's time, so the writer answers it as a duplicate; two sends at the same
 * moment leave one event, the later answered as the first's repeat. The same
 * command id for another offer is refused (409 `MODULE_TRIAL_COMMAND_REUSED`).
 *
 * Asked in this order: an owner (403 `MODULE_TRIAL_OWNER_ONLY`, with an
 * `ORG_AUTHZ_DENIED` row), a replay, then `moduleTrialRefusal` (409). The
 * writer decides again under the organization's lock, and a trial it records
 * without starting (another command started the same offer's trial a moment
 * earlier: `TRIAL_ALREADY_USED`) is 409 `MODULE_TRIAL_NOT_STARTED` with the
 * writer's code. Two trials of offers sharing a module started at the same
 * moment by two commands may both start; each then ends on its own. The
 * trial counts no seats: the platform operator sets them when the plan is
 * bought.
 */
export async function startModuleTrialAsOwner(
    ctx: OrgContext,
    input: { readonly offer: ModuleOfferId; readonly commandId: string },
): Promise<ModuleTrialResult> {
    assertMayManagePlans(ctx);
    if (!isOrgOwner(ctx.orgRole)) {
        await auditTrialRefusal(ctx, input.offer);
        throw forbidden('Only an organization owner starts a module trial.', { reason: MODULE_TRIAL_OWNER_ONLY });
    }
    assertOfferSold(input.offer);
    const providerEventId = ownerTrialEventId(ctx.organizationId, input.commandId);
    const send = (occurredAt: Date) =>
        recordModuleBillingEvent({
            organizationSlug: ctx.orgSlug,
            provider: 'SANDBOX',
            providerEventId,
            offer: input.offer,
            kind: 'TRIAL_STARTED',
            occurredAt,
            actorUserId: ctx.userId,
            requestId: ctx.requestId,
        });
    /** The time this command's trial was recorded at, or `null` before it was. */
    const recordedAt = async (): Promise<Date | null> => {
        const prior = await prisma.moduleBillingEvent.findUnique({
            where: { provider_providerEventId: { provider: 'SANDBOX', providerEventId } },
            select: { organizationId: true, offer: true, kind: true, occurredAt: true },
        });
        if (!prior) return null;
        if (prior.organizationId !== ctx.organizationId || prior.offer !== input.offer || prior.kind !== 'TRIAL_STARTED') {
            throw new ConflictError('This command was already used to start another trial.', {
                reason: MODULE_TRIAL_COMMAND_REUSED,
            });
        }
        return prior.occurredAt;
    };

    let priorAt = await recordedAt();
    if (!priorAt) {
        const refusal = moduleTrialRefusal({ offer: input.offer, ...(await readTrialFacts(ctx.organizationId)) });
        // A subscription found here may be this very command's, recorded by
        // a send of it that committed a moment ago: that is a repeat.
        if (refusal === 'ALREADY_SUBSCRIBED') priorAt = await recordedAt();
        if (refusal !== null && !priorAt) {
            throw trialRefusalError(refusal);
        }
    }
    let result: ModuleBillingEventResult;
    if (priorAt) {
        result = await send(priorAt);
    } else {
        try {
            result = await send(new Date());
        } catch (err) {
            // The same command sent twice at once (a double click): the other
            // send recorded it first, at its own time, so this one's content
            // differs only in the time. Answer it as the first send's repeat.
            const reason = err instanceof ConflictError ? (err.details as { reason?: string } | undefined)?.reason : undefined;
            const reused = reason === MODULE_BILLING_EVENT_ID_REUSED;
            const racedAt = reused ? await recordedAt() : null;
            if (!racedAt) throw err;
            result = await send(racedAt);
        }
    }
    if (result.outcome !== 'APPLIED') {
        // A command that lost a race to another trial of a shared module is
        // refused by the writer under its lock, with the writer's own code
        // (an older event, a trial already used). The owner is told the
        // refusal the rule gives now, which names why.
        const refusal = moduleTrialRefusal({ offer: input.offer, ...(await readTrialFacts(ctx.organizationId)) });
        if (refusal !== null) throw trialRefusalError(refusal);
        throw new ConflictError('The trial was not started.', { reason: MODULE_TRIAL_NOT_STARTED, code: result.code });
    }
    return { offer: input.offer, duplicate: result.duplicate, subscription: result.subscription };
}

// ─── Paid by card ───────────────────────────────────────────────────

export interface AppliedCardPayments {
    /** Events recorded now. */
    readonly recorded: number;
    readonly paidForNothing: readonly PaidForNothing[];
}

/**
 * Bring an organization's subscriptions to what its card pays for, as `STRIPE`
 * events through the one writer. The caller has read the customer's
 * subscriptions from Stripe; `readAt` is when that reading BEGAN.
 *
 * ═══ THE TIME IS THE READING'S, NOT STRIPE'S ═══
 *
 * Stripe stamps its events by the second and sends several in one second, and
 * each only makes us read the customer again. So what is recorded happened, for
 * the writer, when it was read. An older reading that is written later is STALE.
 * And none is lost by it: whatever changed after a reading has an event of its
 * own, whose reading begins later. One case is left to the daily comparison: a
 * first purchase cancelled within seconds, whose newer reading finds nothing and
 * no row to say it on, before the older one is written.
 *
 * ═══ ALL OF IT OR NOTHING ═══
 *
 * A change of plan is an end and a beginning, and what the new one begins with
 * is read from the old one's row (`debtOf`). So a reading is judged and written
 * under the organization's lock, in one transaction: no other reading sees the
 * end without the beginning, and a delivery that fails leaves nothing behind.
 *
 * ═══ SENT AGAIN ═══
 *
 * The event id is Stripe's own with the offer and the kind, so of a delivery
 * that comes again only what is not recorded yet is written.
 *
 * ═══ WITH NO EVENT OF STRIPE'S BEHIND IT ═══
 *
 * A reading of our own (`differencesOnly`: the daily comparison, an owner at the
 * payment page) records only what would change something, or each day would write
 * the same line again. An event's reading is recorded either way: that is how an
 * older one, still on its way, comes to be STALE.
 */
export async function applyCardPayments(input: {
    readonly organizationId: string;
    readonly stripeEventId: string;
    readonly readAt: Date;
    readonly subscriptions: readonly CardSubscription[];
    readonly differencesOnly?: boolean;
}): Promise<AppliedCardPayments> {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { id: true, slug: true } });
    const edition = await readTenantEdition({ organizationId: org.id });
    const written: Array<{ readonly input: ModuleBillingEventInput; readonly event: WrittenEvent }> = [];
    const refused = new Map<ModuleOfferId, PaidForNothing>();
    const { events, paidForNothing, barred } = await prisma.$transaction(async (tx) => {
        await lockSubscriptions(tx, org.id);
        const rows = await tx.organizationModuleSubscription.findMany({
            where: { organizationId: org.id },
            select: SUBSCRIPTION_SELECT,
            take: MODULE_OFFERS.length,
        });
        const reading = cardPaymentEvents(input.subscriptions, rows as (SubscriptionRow & { offer: ModuleOfferId })[], offerOfPrice, input.readAt);
        /** Offers moved by this reading: `rows` no longer says how they stand. */
        const moved = new Set<ModuleOfferId>();
        for (const [i, e] of reading.events.entries()) {
            // One after the other: an offer that begins is judged against one that has just ended.
            const occurredAt = new Date(input.readAt.getTime() + i);
            let outcome = input.differencesOnly === true && !moved.has(e.offer) ? outcomeWithoutChange(rows, e, occurredAt) : null;
            if (outcome === null) {
                // An audit firm is offered no module: what ended is recorded, and nothing begins.
                if (edition === 'AUDIT' && e.kind !== 'ENDED') return { ...reading, barred: true };
                assertOfferSold(e.offer);
                assertPlanChangesOn();
                const billing: ModuleBillingEventInput = {
                    organizationSlug: org.slug,
                    provider: 'STRIPE',
                    providerEventId: `${input.stripeEventId}:${e.offer}:${e.kind}`,
                    offer: e.offer,
                    kind: e.kind,
                    occurredAt,
                    ...(e.seats !== undefined && { seats: e.seats }),
                    ...(e.graceDays !== undefined && { graceDays: e.graceDays }),
                    stripeSubscriptionId: e.stripeSubscriptionId,
                    requestId: `stripe:${input.stripeEventId}`,
                };
                const event = await writeBillingEvent(tx, org.id, billing, moduleBillingEventFingerprint(org.id, billing));
                if (event !== 'DUPLICATE') {
                    written.push({ input: billing, event });
                    moved.add(e.offer);
                    outcome = event.plan.outcome;
                }
            }
            if (outcome === 'REFUSED' && e.stripeSubscriptionId !== null) {
                refused.set(e.offer, { stripeSubscriptionId: e.stripeSubscriptionId, offer: e.offer, why: 'REFUSED' });
            }
        }
        return { ...reading, barred: false };
    });
    for (const w of written) await announceBillingEvent(org, w.input, w.event);
    if (barred) throw notOfferedToEdition();
    const begun = events.filter((e) => e.kind === 'ACTIVATED' && !refused.has(e.offer));
    const granted = begun.length === 0 ? [] : await readOrganizationGrantedModules(input.organizationId);
    const ungranted = begun.flatMap((e): PaidForNothing[] =>
        e.stripeSubscriptionId === null || OFFER_MODULES[e.offer].every((m) => granted.includes(m))
            ? []
            : [{ stripeSubscriptionId: e.stripeSubscriptionId, offer: e.offer, why: 'NOT_GRANTED' }],
    );
    return { recorded: written.length, paidForNothing: [...paidForNothing, ...refused.values(), ...ungranted] };
}

/**
 * What the writer would answer to an event that moves neither the subscription
 * nor what stands behind it; `null` for one that does, and is to be recorded.
 */
function outcomeWithoutChange(rows: readonly SubscriptionRow[], e: CardPaymentEvent, occurredAt: Date): ModuleBillingEventOutcome | null {
    const row = rows.find((r) => r.offer === e.offer) ?? null;
    const { outcome } = planModuleBillingEvent(
        row,
        { kind: e.kind, provider: 'STRIPE', occurredAt, ...(e.seats !== undefined && { seats: e.seats }) },
        new Date(),
        billingContextOf(e.offer, rows),
    );
    const moves = outcome === 'APPLIED' || (outcome === 'IGNORED' && row?.stripeSubscriptionId !== e.stripeSubscriptionId);
    return moves ? null : outcome;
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
