/**
 * Inflect Business P12.1a — what one module billing event does to a
 * subscription. Pure: no database.
 */
import { MODULE_PLAN_DEFAULTS } from '@/lib/billing/module-plans';
import {
    FUTURE_SKEW_MS,
    MODULE_BILLING_EVENT_KINDS,
    planModuleBillingEvent,
    type CurrentModuleSubscription,
    type ModuleBillingEventFacts,
} from '@/lib/billing/module-subscription-transitions';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

function current(over: Partial<CurrentModuleSubscription>): CurrentModuleSubscription {
    return {
        status: 'ACTIVE',
        seats: 5,
        trialEndsAt: null,
        graceEndsAt: null,
        endedAt: null,
        exportUntil: null,
        lastEventAt: at(-10),
        ...over,
    };
}

function event(kind: ModuleBillingEventFacts['kind'], over: Partial<ModuleBillingEventFacts> = {}): ModuleBillingEventFacts {
    return { kind, occurredAt: at(-1), ...over };
}

describe('with no subscription', () => {
    it('starts a trial, then a grace, from the event’s time', () => {
        const plan = planModuleBillingEvent(null, event('TRIAL_STARTED', { trialDays: 10, graceDays: 3 }), NOW);
        expect(plan).toEqual({
            outcome: 'APPLIED',
            create: true,
            next: {
                status: 'TRIALING',
                seats: null,
                trialEndsAt: at(9),
                graceEndsAt: at(12),
                endedAt: null,
                exportUntil: null,
            },
        });
    });

    it('takes the sandbox lengths when the event names none', () => {
        const plan = planModuleBillingEvent(null, event('TRIAL_STARTED'), NOW);
        expect(plan.outcome).toBe('APPLIED');
        if (plan.outcome !== 'APPLIED') return;
        expect(plan.next.trialEndsAt).toEqual(at(-1 + MODULE_PLAN_DEFAULTS.trialDays));
        expect(plan.next.graceEndsAt).toEqual(at(-1 + MODULE_PLAN_DEFAULTS.trialDays + MODULE_PLAN_DEFAULTS.graceDays));
    });

    it('activates straight away', () => {
        expect(planModuleBillingEvent(null, event('ACTIVATED', { seats: 12 }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            create: true,
            next: { status: 'ACTIVE', seats: 12 },
        });
    });

    it('refuses every other kind: nothing to fail, succeed, resize, suspend or end', () => {
        for (const kind of MODULE_BILLING_EVENT_KINDS.filter((k) => k !== 'TRIAL_STARTED' && k !== 'ACTIVATED')) {
            expect(planModuleBillingEvent(null, event(kind, { seats: 3 }), NOW)).toEqual({
                outcome: 'REFUSED',
                code: 'NO_SUBSCRIPTION',
            });
        }
    });
});

describe('order', () => {
    it('makes an event no later than the last one seen stale, whatever it says', () => {
        const ended = current({ status: 'ENDED', endedAt: at(-2), exportUntil: at(28), lastEventAt: at(-2) });
        // The regression P12.H names: an old upgrade replayed after a downgrade.
        expect(planModuleBillingEvent(ended, event('ACTIVATED', { occurredAt: at(-30) }), NOW)).toEqual({
            outcome: 'STALE',
            code: 'OLDER_THAN_LAST_EVENT',
        });
        expect(planModuleBillingEvent(ended, event('PAYMENT_SUCCEEDED', { occurredAt: at(-2) }), NOW).outcome).toBe('STALE');
    });

    it('refuses an event from the future, which would make every real one after it stale', () => {
        const ahead = new Date(NOW.getTime() + FUTURE_SKEW_MS + 1);
        expect(planModuleBillingEvent(current({}), event('SUSPENDED', { occurredAt: ahead }), NOW)).toEqual({
            outcome: 'REFUSED',
            code: 'FROM_THE_FUTURE',
        });
        const withinSkew = new Date(NOW.getTime() + FUTURE_SKEW_MS);
        expect(planModuleBillingEvent(current({}), event('SUSPENDED', { occurredAt: withinSkew }), NOW).outcome).toBe('APPLIED');
    });

    it('records an event that changes nothing as observed, so an older one cannot apply after it', () => {
        const plan = planModuleBillingEvent(current({ status: 'ACTIVE' }), event('PAYMENT_SUCCEEDED'), NOW);
        expect(plan).toMatchObject({ outcome: 'IGNORED', code: 'ALREADY_ACTIVE', next: { status: 'ACTIVE', seats: 5 } });
    });

    it('refuses lengths outside the catalogue’s bounds', () => {
        expect(planModuleBillingEvent(null, event('TRIAL_STARTED', { trialDays: 365 }), NOW)).toEqual({
            outcome: 'REFUSED',
            code: 'OUT_OF_BOUNDS',
        });
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED', { seats: 0 }), NOW).outcome).toBe('REFUSED');
    });
});

describe('the transitions', () => {
    it('refuses a second trial', () => {
        expect(planModuleBillingEvent(current({ status: 'ENDED', endedAt: at(-20), exportUntil: at(10) }), event('TRIAL_STARTED'), NOW)).toEqual({
            outcome: 'REFUSED',
            code: 'TRIAL_ALREADY_USED',
        });
    });

    it('reactivates an ended subscription, clearing every date and keeping its seats', () => {
        const ended = current({ status: 'ENDED', endedAt: at(-5), exportUntil: at(25) });
        expect(planModuleBillingEvent(ended, event('ACTIVATED'), NOW)).toEqual({
            outcome: 'APPLIED',
            create: false,
            next: { status: 'ACTIVE', seats: 5, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null },
        });
    });

    it('starts a grace on the first failed payment and keeps it on the next', () => {
        const failed = planModuleBillingEvent(current({}), event('PAYMENT_FAILED', { graceDays: 4 }), NOW);
        expect(failed).toMatchObject({ outcome: 'APPLIED', next: { status: 'PAST_DUE', graceEndsAt: at(3) } });
        const pastDue = current({ status: 'PAST_DUE', graceEndsAt: at(3), lastEventAt: at(-1) });
        expect(planModuleBillingEvent(pastDue, event('PAYMENT_FAILED', { occurredAt: NOW, graceDays: 60 }), NOW)).toMatchObject({
            outcome: 'IGNORED',
            code: 'ALREADY_PAST_DUE',
            next: { graceEndsAt: at(3) },
        });
    });

    it('clears a failed payment, a suspension and a trial on a successful payment', () => {
        for (const status of ['PAST_DUE', 'SUSPENDED', 'TRIALING']) {
            const before = current({ status, graceEndsAt: at(2), trialEndsAt: status === 'TRIALING' ? at(1) : null });
            expect(planModuleBillingEvent(before, event('PAYMENT_SUCCEEDED'), NOW)).toMatchObject({
                outcome: 'APPLIED',
                next: { status: 'ACTIVE', graceEndsAt: null, trialEndsAt: null },
            });
        }
    });

    it('does not reopen an ended subscription on a payment: only an activation does', () => {
        const ended = current({ status: 'ENDED', endedAt: at(-5), exportUntil: at(25) });
        expect(planModuleBillingEvent(ended, event('PAYMENT_SUCCEEDED'), NOW)).toMatchObject({
            outcome: 'IGNORED',
            code: 'ENDED_NEEDS_ACTIVATION',
            next: { status: 'ENDED' },
        });
    });

    it('changes seats on a live subscription, needs a count, and leaves an ended one', () => {
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED', { seats: 9 }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'ACTIVE', seats: 9 },
        });
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED', { seats: null }), NOW)).toMatchObject({
            next: { seats: null },
        });
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED'), NOW)).toEqual({ outcome: 'REFUSED', code: 'SEATS_MISSING' });
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED', { seats: 5 }), NOW)).toMatchObject({
            outcome: 'IGNORED',
            code: 'SEATS_UNCHANGED',
        });
    });

    it('suspends a live subscription', () => {
        expect(planModuleBillingEvent(current({ status: 'PAST_DUE', graceEndsAt: at(1) }), event('SUSPENDED'), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'SUSPENDED', graceEndsAt: null },
        });
    });

    it('ends with an exit window from the event’s time', () => {
        expect(planModuleBillingEvent(current({}), event('ENDED', { exitWindowDays: 10 }), NOW)).toEqual({
            outcome: 'APPLIED',
            create: false,
            next: { status: 'ENDED', seats: 5, trialEndsAt: null, graceEndsAt: null, endedAt: at(-1), exportUntil: at(9) },
        });
    });

    it('refuses to judge a stored status this build does not know', () => {
        expect(planModuleBillingEvent(current({ status: 'FROZEN' }), event('ACTIVATED'), NOW)).toEqual({
            outcome: 'REFUSED',
            code: 'UNKNOWN_STATUS',
        });
    });
});
