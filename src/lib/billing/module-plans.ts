/**
 * The module plans: what an organization's commercial right to CRM, ERP and
 * the project module is worth on a given day (Inflect Business P12.1a; evidence E31, decision
 * U26).
 *
 * ═══ THREE DECISIONS, NEVER ONE ═══
 *
 * Commercial eligibility (this file), the workspace's activation (the
 * platform operator's grant and the workspace's own opt-out,
 * `org-module-grants.ts`) and the person's role (the module's keys) are
 * separate decisions, intersected by the one reader
 * (`module-grants.server.ts`, from P12.1b). A plan never grants: a broad
 * plan never switches a module on by itself, and a lapsed plan never
 * withdraws a grant. Grace keeps a module usable for a while; it never
 * brings back a grant the operator withdrew.
 *
 * ═══ OFFERS AND MODULES ═══
 *
 * CRM and ERP are sold separately or together as Inflect Business. An offer
 * covers modules (`OFFER_MODULES`); an organization may hold several offers,
 * and a module's term is the best term of every offer covering it. The
 * project module, Islestone (`PM`), is an offer of its own. GRC and Audit keep
 * the workspace plans of `entitlements.ts`, untouched.
 *
 * ═══ HOW FAR A SALE HAS COME (Islestone 8.1a) ═══
 *
 * An offer is known a release before it is sold: a container whose Prisma
 * client was generated without the value fails the whole read of a row that
 * carries it, so the readers ship first. `PM` was known from 8.1a on and is
 * sold since 8.1d. Three lists say it. The first two move together, in one
 * reviewed diff (`module-sale.test.ts`):
 *
 *   - `SOLD_OFFERS`: the offers a page lists, a route takes and the one writer
 *     records.
 *   - `COMMERCIALLY_GOVERNED_MODULES`: the modules whose use a subscription
 *     decides.
 *   - `MODULES_HELD_BEFORE_SALE`: the modules organizations were already using
 *     before anybody could buy them, `PM` alone. Being governed takes such a
 *     module from no organization that has no subscription for it
 *     (`awaitsSubscription`): it goes on by its grant, in full.
 *
 * The last one is the guard on the switch. A list in the source cannot know
 * who holds the module in production, no test can see it, and a migration or a
 * start-up check that refused would stop the application for everybody. So the
 * question is asked where the rows are read, of each organization by itself.
 *
 * ═══ HOSTED AND SELF-HOSTED ═══
 *
 * Hosted (`SAAS`): a module with no subscription covering it has no
 * commercial right (NONE). Self-hosted (`SELFHOSTED`): the deployment is
 * licensed as a whole, so a module with no subscription covering it is FULL,
 * and the grant and opt-out still decide whether any workspace holds it; a
 * subscription the operator did record is judged as it would be hosted.
 *
 * ═══ THE SANDBOX CATALOGUE (U07 OPEN) ═══
 *
 * U07 (the paid plan) is undecided, and its safe default is "configurable
 * sandbox plans, paid checkout disabled until terms are approved". The
 * lengths below are that sandbox: an event may name its own within the
 * bounds, and nothing here is a price. Changing them is a reviewed diff.
 *
 * Pure and client-safe.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { BillingMode } from './billing-mode';

/**
 * The offers that are sold: what the plans page lists, what the two routes
 * take and what the one writer records.
 */
export const SOLD_OFFERS = ['CRM', 'ERP', 'BUSINESS', 'PM'] as const;

/**
 * Every offer a stored row may name (the Prisma enum `ModuleOffer`). What reads
 * a row asks this list; what offers or records one asks `SOLD_OFFERS`. They hold
 * the same today. The next offer is known here for a release before it is sold.
 */
export const MODULE_OFFERS = [...SOLD_OFFERS] as const;
export type ModuleOfferId = (typeof MODULE_OFFERS)[number];

/** Whether this build knows the offer a stored row names. */
export function isKnownOffer(offer: string): offer is ModuleOfferId {
    return (MODULE_OFFERS as readonly string[]).includes(offer);
}

/** Whether the offer is sold; one this build does not know is not. */
export function isSoldOffer(offer: string): boolean {
    return (SOLD_OFFERS as readonly string[]).includes(offer);
}

/** The modules each offer covers. Inflect Business is CRM and ERP together. */
export const OFFER_MODULES: Readonly<Record<ModuleOfferId, readonly GrantedModuleId[]>> = {
    CRM: ['CRM'],
    ERP: ['ERP'],
    BUSINESS: ['CRM', 'ERP'],
    PM: ['PM'],
};

/** The modules whose use is subject to an organization's subscription. */
export const COMMERCIALLY_GOVERNED_MODULES: readonly GrantedModuleId[] = ['CRM', 'ERP', 'PM'];

export function isCommerciallyGoverned(moduleId: GrantedModuleId): boolean {
    return COMMERCIALLY_GOVERNED_MODULES.includes(moduleId);
}

/**
 * The modules organizations held before they were sold: the platform operator
 * granted PM from the start, and whoever had it then holds no subscription for it.
 */
export const MODULES_HELD_BEFORE_SALE: readonly GrantedModuleId[] = ['PM'];

/**
 * Whether a governed module is not sold to THIS organization yet: it was held
 * before it was sold, and none of the organization's subscriptions covers it.
 * It then stays what it was before the switch, in full by its grant and with
 * no seat asked for. From the first subscription that covers it, in any
 * status, the subscription decides: a row goes only with its organization, so
 * nobody comes back here by letting one lapse or end. An offer this build does
 * not know may be the one that covers the module, so with one there the answer
 * is no and the module is closed.
 *
 * Asked by the term below and by the owner's trial (`module-trial.ts`), which
 * would be that first subscription. `subscribedOffers` are the offers of all the
 * organization's subscriptions, as stored.
 */
export function awaitsSubscription(moduleId: GrantedModuleId, subscribedOffers: readonly string[]): boolean {
    return (
        MODULES_HELD_BEFORE_SALE.includes(moduleId) &&
        subscribedOffers.every((o) => isKnownOffer(o) && !OFFER_MODULES[o].includes(moduleId))
    );
}

/** The offers covering a module, in catalogue order. */
export function offersCovering(moduleId: GrantedModuleId): ModuleOfferId[] {
    return MODULE_OFFERS.filter((o) => OFFER_MODULES[o].includes(moduleId));
}

/**
 * The plan lengths, in days (a trial is 30 days then 7 more, owner decision
 * 2026-12-22: long enough to see one month-end close), and the bounds an
 * event's own lengths must keep. The bounds are also CHECKs on the event log
 * (`ModuleBillingEvent_days_bounded`).
 */
export const MODULE_PLAN_DEFAULTS = {
    /** A trial's length. */
    trialDays: 30,
    /** Full use kept after a trial ends, or after a payment fails. */
    graceDays: 7,
    /** After a subscription ends, how long the owner may still export. */
    exitWindowDays: 30,
} as const;

export const MODULE_PLAN_BOUNDS = {
    trialDays: { min: 1, max: 90 },
    graceDays: { min: 0, max: 60 },
    exitWindowDays: { min: 1, max: 365 },
    seats: { min: 1, max: 100_000 },
} as const;

/** The subscription statuses, as stored (`ModuleSubscriptionStatus`). */
export const MODULE_SUBSCRIPTION_STATUSES = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'ENDED'] as const;
export type ModuleSubscriptionStatusId = (typeof MODULE_SUBSCRIPTION_STATUSES)[number];

/**
 * What a module's commercial term allows. Ordered: FULL is use, READ_ONLY is
 * reading what is there and changing nothing, NONE is neither.
 */
export type CommercialAccess = 'FULL' | 'READ_ONLY' | 'NONE';

const ACCESS_RANK: Readonly<Record<CommercialAccess, number>> = { NONE: 0, READ_ONLY: 1, FULL: 2 };

/** Why a term is what it is, for the console and the audit trail. */
export type CommercialPhase =
    /** Not sold, or held by this organization from before it was sold (`awaitsSubscription`). */
    | 'NOT_GOVERNED'
    /** Self-hosted, and no subscription covers the module. */
    | 'SELF_HOSTED_DEFAULT'
    /** Hosted, and no subscription covers the module. */
    | 'NO_SUBSCRIPTION'
    | 'TRIAL'
    /** The trial ended; full use continues until its grace ends. */
    | 'TRIAL_GRACE'
    | 'ACTIVE'
    /** A payment failed; full use continues until the grace ends. */
    | 'PAST_DUE_GRACE'
    /** A trial's or a failed payment's grace ended: read-only until it is paid or ended. */
    | 'LAPSED'
    | 'SUSPENDED'
    /** Ended, and the owner may still export. */
    | 'ENDED_EXIT_WINDOW'
    | 'ENDED'
    /** A stored status this build does not know: no use, fail closed. */
    | 'UNKNOWN';

/** The stored facts a term is judged from (`OrganizationModuleSubscription`). */
export interface ModuleSubscriptionFacts {
    readonly offer: ModuleOfferId | string;
    readonly status: ModuleSubscriptionStatusId | string;
    readonly seats: number | null;
    readonly trialEndsAt: Date | null;
    readonly graceEndsAt: Date | null;
    readonly endedAt: Date | null;
    readonly exportUntil: Date | null;
}

export interface SubscriptionTerm {
    readonly access: CommercialAccess;
    readonly phase: CommercialPhase;
    /** Whether the owner may export the module's data now (an ended subscription's exit window). */
    readonly exportOpen: boolean;
}

function before(now: Date, at: Date | null): boolean {
    return at !== null && now.getTime() < at.getTime();
}

/**
 * One subscription's term at `now`. A date the status needs and the row does
 * not carry reads as already passed, and an unknown status is NONE: the
 * evaluation fails towards less use, never more.
 */
export function termOfSubscription(s: ModuleSubscriptionFacts, now: Date): SubscriptionTerm {
    switch (s.status) {
        case 'ACTIVE':
            return { access: 'FULL', phase: 'ACTIVE', exportOpen: false };
        case 'TRIALING':
            if (before(now, s.trialEndsAt)) return { access: 'FULL', phase: 'TRIAL', exportOpen: false };
            if (before(now, s.graceEndsAt)) return { access: 'FULL', phase: 'TRIAL_GRACE', exportOpen: false };
            return { access: 'READ_ONLY', phase: 'LAPSED', exportOpen: false };
        case 'PAST_DUE':
            if (before(now, s.graceEndsAt)) return { access: 'FULL', phase: 'PAST_DUE_GRACE', exportOpen: false };
            return { access: 'READ_ONLY', phase: 'LAPSED', exportOpen: false };
        case 'SUSPENDED':
            return { access: 'READ_ONLY', phase: 'SUSPENDED', exportOpen: false };
        case 'ENDED':
            return before(now, s.exportUntil)
                ? { access: 'NONE', phase: 'ENDED_EXIT_WINDOW', exportOpen: true }
                : { access: 'NONE', phase: 'ENDED', exportOpen: false };
        default:
            return { access: 'NONE', phase: 'UNKNOWN', exportOpen: false };
    }
}

/** A module's commercial term for an organization. */
export interface ModuleCommercialTerm {
    readonly module: GrantedModuleId;
    readonly access: CommercialAccess;
    readonly phase: CommercialPhase;
    /**
     * The seats the best covering subscriptions buy together, or `null` for
     * no limit: a subscription with no seat count, a self-hosted default, or
     * a module not governed. Seats are counted only where the term is FULL;
     * elsewhere nobody new may start using the module anyway.
     */
    readonly seats: number | null;
    /** The offers whose subscriptions decided the term, in catalogue order. */
    readonly decidedBy: ModuleOfferId[];
    /** Whether the owner may export the module's data now. */
    readonly exportOpen: boolean;
}

/** The term of a module its grant alone decides. */
function notGoverned(moduleId: GrantedModuleId): ModuleCommercialTerm {
    return { module: moduleId, access: 'FULL', phase: 'NOT_GOVERNED', seats: null, decidedBy: [], exportOpen: false };
}

/**
 * Every module's commercial term for one organization at `now`. `subs` are
 * the organization's subscriptions (any order); a subscription for an offer
 * this build does not know covers nothing.
 */
export function commercialTermsOf(
    subs: readonly ModuleSubscriptionFacts[],
    now: Date,
    mode: BillingMode,
    modules: readonly GrantedModuleId[],
): ModuleCommercialTerm[] {
    return modules.map((moduleId) => {
        if (!isCommerciallyGoverned(moduleId)) return notGoverned(moduleId);
        const covering = subs.filter((s) => (OFFER_MODULES[s.offer as ModuleOfferId] ?? []).includes(moduleId));
        if (covering.length === 0) {
            if (mode === 'SAAS' && awaitsSubscription(moduleId, subs.map((s) => s.offer))) return notGoverned(moduleId);
            return mode === 'SELFHOSTED'
                ? { module: moduleId, access: 'FULL', phase: 'SELF_HOSTED_DEFAULT', seats: null, decidedBy: [], exportOpen: false }
                : { module: moduleId, access: 'NONE', phase: 'NO_SUBSCRIPTION', seats: null, decidedBy: [], exportOpen: false };
        }
        const judged = covering.map((s) => ({ s, term: termOfSubscription(s, now) }));
        const best = Math.max(...judged.map((j) => ACCESS_RANK[j.term.access]));
        const deciding = judged.filter((j) => ACCESS_RANK[j.term.access] === best);
        const decidedBy = MODULE_OFFERS.filter((o) => deciding.some((d) => d.s.offer === o));
        const seats =
            deciding[0].term.access !== 'FULL' || deciding.some((d) => d.s.seats === null)
                ? null
                : deciding.reduce((sum, d) => sum + (d.s.seats ?? 0), 0);
        return {
            module: moduleId,
            access: deciding[0].term.access,
            // The first deciding subscription in catalogue order names the phase.
            phase: (deciding.find((d) => d.s.offer === decidedBy[0]) ?? deciding[0]).term.phase,
            seats,
            decidedBy,
            exportOpen: judged.some((j) => j.term.exportOpen),
        };
    });
}
