/**
 * What a module's commercial term tells the organization, and when the
 * platform ends a subscription left read-only too long (Inflect Business
 * P12.2c: trial expiry, grace, read-only suspension, reactivation and
 * controlled offboarding).
 *
 * The term itself is `module-plans.ts`: it moves by the calendar alone (a
 * trial ends, a grace ends) and by billing events. Nothing in that file tells
 * anybody. This file decides, for one organization on one day, which notice
 * each module's term owes its people, and which subscriptions are due to be
 * ended. The daily job (`module-subscription-lifecycle`) acts on both. Pure
 * and client-safe.
 *
 * ═══ A NOTICE IS ABOUT A MODULE, NOT A SUBSCRIPTION ═══
 *
 * A module may be covered by two offers (CRM alone and Inflect Business). A
 * lapsing Business trial says nothing about CRM while CRM's own subscription
 * is paid, so a notice is decided per module over every subscription covering
 * it, as the term is (`commercialTermsOf`): the best access decides, and a
 * module held in full by any ACTIVE subscription is owed no notice at all.
 * Where every covering subscription that holds it in full is running out, the
 * one that holds it longest names the notice.
 *
 *   FULL, a trial within `trialEndingNoticeDays` of its end     TRIAL_ENDING
 *   FULL, a trial's grace                                       TRIAL_GRACE
 *   FULL, a failed payment's grace                              PAYMENT_GRACE
 *   READ_ONLY, a suspension                                     SUSPENDED
 *   READ_ONLY, lapsed, with the day it will be ended            READ_ONLY
 *   READ_ONLY, lapsed, held for reconciliation (no such day)    READ_ONLY_UNTIL_PAID
 *   NONE, ended inside its exit window                          ENDED
 *   NONE, the exit window within `exportClosingNoticeDays`      EXPORT_CLOSING
 *
 * Each notice carries an ANCHOR, the stored date that names it (the trial's
 * end, the grace's end, the suspension, the end, the export's close), so one
 * notice is sent per module, kind and anchor however often the job runs, and
 * a second failed payment or a second suspension is told again.
 *
 * ═══ CONTROLLED OFFBOARDING ═══
 *
 * A trial nobody paid for, or a failed payment nobody settled, leaves the
 * module read-only once its grace ends, and no provider will ever end it. So
 * `readOnlyDaysBeforeEnd` after the grace ends, the platform ends the
 * subscription itself (`offboardingOf`), through the one writer, as an
 * `ENDED` event from the `LIFECYCLE` provider: the exit window opens, the
 * owner may export, and a later `ACTIVATED` reactivates it with every record
 * still there. Nothing is deleted. The rules:
 *
 *   - Only a LAPSED subscription is ended: a suspension is the operator's to
 *     end, and a subscription in full use is never ended by the calendar.
 *   - A subscription whose payment is held (P12.2b) is never ended: the
 *     payment may have been taken, and only the reconciliation may say.
 *   - Only an offer that is sold is ended (`SOLD_OFFERS`): a row a later
 *     release wrote for one this build does not sell decides nobody's access
 *     here, and ending it is that release's to do.
 *   - The plan-change brake pauses it, as it pauses every plan change.
 *   - The event names the subscription's version, so each lapse is ended
 *     once, and its time is fixed by the day (`offboardingEventTime`), so two
 *     passes on one day send the same event and the second is a duplicate.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import {
    MODULE_OFFERS,
    OFFER_MODULES,
    isSoldOffer,
    termOfSubscription,
    type ModuleOfferId,
    type ModuleSubscriptionFacts,
    type SubscriptionTerm,
} from './module-plans';

export const MODULE_LIFECYCLE = {
    /** A trial's notice is sent this many days before it ends. */
    trialEndingNoticeDays: 3,
    /** The exit window's notice is sent this many days before the export closes. */
    exportClosingNoticeDays: 7,
    /** How long a lapsed subscription stays read-only before the platform ends it. */
    readOnlyDaysBeforeEnd: 30,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The stored facts the lifecycle needs beyond the term's. */
export interface LifecycleSubscriptionFacts extends ModuleSubscriptionFacts {
    /** When a payment whose result is not known was reported (P12.2b); `null` when none is held. */
    readonly paymentHeldSince: Date | null;
    /** When it was last suspended (its latest applied suspension). Read only while SUSPENDED. */
    readonly suspendedAt: Date | null;
}

export const MODULE_NOTICE_KINDS = [
    'TRIAL_ENDING',
    'TRIAL_GRACE',
    'PAYMENT_GRACE',
    'READ_ONLY',
    'READ_ONLY_UNTIL_PAID',
    'SUSPENDED',
    'ENDED',
    'EXPORT_CLOSING',
] as const;
export type ModuleNoticeKind = (typeof MODULE_NOTICE_KINDS)[number];

export interface ModuleNotice {
    readonly module: GrantedModuleId;
    readonly kind: ModuleNoticeKind;
    /** The stored date that names this notice: one notice per module, kind and anchor. */
    readonly anchor: Date;
    /**
     * The day the notice tells: when the trial ends, when full use ends, when
     * the module will be ended, when the export closes. `null` for a notice
     * that tells no day.
     */
    readonly date: Date | null;
}

/** Whether a notice is about the owner's export, which an opt-out does not close. */
export function noticeConcernsExport(kind: ModuleNoticeKind): boolean {
    return kind === 'ENDED' || kind === 'EXPORT_CLOSING';
}

function addDays(at: Date, days: number): Date {
    return new Date(at.getTime() + days * DAY_MS);
}

function latest(dates: ReadonlyArray<Date | null>): Date | null {
    let out: Date | null = null;
    for (const d of dates) if (d !== null && (out === null || d.getTime() > out.getTime())) out = d;
    return out;
}

/**
 * The day a lapsed subscription is due to be ended, or `null` when it never
 * is by the calendar: its payment is held, or it carries no grace to count
 * from. Read on any subscription; meaningful on a LAPSED one.
 */
export function offboardingDueAt(s: LifecycleSubscriptionFacts): Date | null {
    if (s.paymentHeldSince !== null || s.graceEndsAt === null) return null;
    return addDays(s.graceEndsAt, MODULE_LIFECYCLE.readOnlyDaysBeforeEnd);
}

/** Whether the platform ends this subscription now, and from which day. */
export function offboardingOf(s: LifecycleSubscriptionFacts, now: Date): { readonly dueAt: Date } | null {
    if (!isSoldOffer(s.offer) || termOfSubscription(s, now).phase !== 'LAPSED') return null;
    const dueAt = offboardingDueAt(s);
    if (dueAt === null || now.getTime() < dueAt.getTime()) return null;
    return { dueAt };
}

/**
 * The time the offboarding event states: the day it was due, or the start of
 * the day it is sent if that is later (a job that was down does not open an
 * exit window already half gone), and always after the subscription's last
 * event (an earlier time would be STALE). The same on every pass of one day.
 */
export function offboardingEventTime(dueAt: Date, now: Date, lastEventAt: Date): Date {
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(Math.max(dueAt.getTime(), dayStart, lastEventAt.getTime() + 1));
}

/** The provider event id of a subscription's offboarding: one per subscription version. */
export function offboardingEventId(subscriptionId: string, version: number): string {
    return `lifecycle:ended:${subscriptionId}:v${version}`;
}

interface Judged {
    readonly s: LifecycleSubscriptionFacts;
    readonly term: SubscriptionTerm;
    readonly order: number;
}

/** The day a subscription holding a module in full stops holding it in full. */
function fullUntil(j: Judged): number {
    return (j.s.graceEndsAt ?? j.s.trialEndsAt)?.getTime() ?? Number.NEGATIVE_INFINITY;
}

function noticeOfModule(moduleId: GrantedModuleId, subs: readonly LifecycleSubscriptionFacts[], now: Date): ModuleNotice | null {
    const judged: Judged[] = subs
        .filter((s) => (OFFER_MODULES[s.offer as ModuleOfferId] ?? []).includes(moduleId))
        .map((s) => ({ s, term: termOfSubscription(s, now), order: MODULE_OFFERS.indexOf(s.offer as ModuleOfferId) }))
        .sort((a, b) => a.order - b.order);
    if (judged.length === 0) return null;

    const full = judged.filter((j) => j.term.access === 'FULL');
    if (full.length > 0) {
        if (full.some((j) => j.term.phase === 'ACTIVE')) return null;
        // Every subscription holding it in full is running out: the one that
        // holds it longest decides (the first in catalogue order on a tie).
        const last = full.reduce((a, b) => (fullUntil(b) > fullUntil(a) ? b : a));
        const { trialEndsAt, graceEndsAt } = last.s;
        if (last.term.phase === 'TRIAL' && trialEndsAt !== null) {
            const soon = trialEndsAt.getTime() - now.getTime() <= MODULE_LIFECYCLE.trialEndingNoticeDays * DAY_MS;
            return soon ? { module: moduleId, kind: 'TRIAL_ENDING', anchor: trialEndsAt, date: trialEndsAt } : null;
        }
        if (last.term.phase === 'TRIAL_GRACE' && graceEndsAt !== null) {
            return { module: moduleId, kind: 'TRIAL_GRACE', anchor: graceEndsAt, date: graceEndsAt };
        }
        if (last.term.phase === 'PAST_DUE_GRACE' && graceEndsAt !== null) {
            return { module: moduleId, kind: 'PAYMENT_GRACE', anchor: graceEndsAt, date: graceEndsAt };
        }
        return null;
    }

    const readOnly = judged.filter((j) => j.term.access === 'READ_ONLY');
    if (readOnly.length > 0) {
        const suspended = readOnly.filter((j) => j.term.phase === 'SUSPENDED');
        if (suspended.length > 0) {
            // Read-only until the operator acts: no day to tell.
            const since = latest(suspended.map((j) => j.s.suspendedAt));
            return since === null ? null : { module: moduleId, kind: 'SUSPENDED', anchor: since, date: null };
        }
        // Every one lapsed: read-only since the last grace ended.
        const since = latest(readOnly.map((j) => j.s.graceEndsAt));
        if (since === null) return null;
        const ends = readOnly.map((j) => offboardingDueAt(j.s));
        if (ends.some((d) => d === null)) {
            return { module: moduleId, kind: 'READ_ONLY_UNTIL_PAID', anchor: since, date: null };
        }
        return { module: moduleId, kind: 'READ_ONLY', anchor: since, date: latest(ends) };
    }

    const window = judged.filter((j) => j.term.phase === 'ENDED_EXIT_WINDOW');
    if (window.length === 0) return null;
    const closes = window.reduce((a, b) =>
        (b.s.exportUntil?.getTime() ?? 0) > (a.s.exportUntil?.getTime() ?? 0) ? b : a,
    );
    const exportUntil = closes.s.exportUntil;
    if (exportUntil === null) return null;
    if (exportUntil.getTime() - now.getTime() <= MODULE_LIFECYCLE.exportClosingNoticeDays * DAY_MS) {
        return { module: moduleId, kind: 'EXPORT_CLOSING', anchor: exportUntil, date: exportUntil };
    }
    const endedAt = closes.s.endedAt;
    return endedAt === null ? null : { module: moduleId, kind: 'ENDED', anchor: endedAt, date: exportUntil };
}

/**
 * The notice each of `modules` owes the organization at `now`, from its
 * subscriptions (any order). A module owed none is left out; a module no
 * subscription covers is owed none (a hosted organization that never had one
 * has nothing to be told, and a self-hosted one holds it by default).
 */
export function moduleNoticesOf(
    subs: readonly LifecycleSubscriptionFacts[],
    now: Date,
    modules: readonly GrantedModuleId[],
): ModuleNotice[] {
    const out: ModuleNotice[] = [];
    for (const m of modules) {
        const notice = noticeOfModule(m, subs, now);
        if (notice) out.push(notice);
    }
    return out;
}
