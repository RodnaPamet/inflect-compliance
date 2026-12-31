/**
 * Inflect Business P12.1a — what one module billing event does to a
 * subscription. Pure: no database.
 */
import { MODULE_PLAN_DEFAULTS } from '@/lib/billing/module-plans';
import {
    CARD_PROVIDER,
    FUTURE_SKEW_MS,
    MODULE_BILLING_EVENT_KINDS,
    RECONCILING_PROVIDER,
    billingContextOf,
    planModuleBillingEvent,
    raises,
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
        paymentHeldSince: null,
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
                paymentHeldSince: null,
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
            next: { status: 'ACTIVE', seats: 5, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null, paymentHeldSince: null },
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
            next: { status: 'ENDED', seats: 5, trialEndsAt: null, graceEndsAt: null, endedAt: at(-1), exportUntil: at(9), paymentHeldSince: null },
        });
    });

    it('refuses to judge a stored status this build does not know', () => {
        expect(planModuleBillingEvent(current({ status: 'FROZEN' }), event('ACTIVATED'), NOW)).toEqual({
            outcome: 'REFUSED',
            code: 'UNKNOWN_STATUS',
        });
    });
});

describe('a held payment (P12.2b)', () => {
    const HELD = at(-5);
    const held = (over: Partial<CurrentModuleSubscription> = {}) => current({ paymentHeldSince: HELD, lastEventAt: at(-5), ...over });
    const operator = { provider: RECONCILING_PROVIDER };

    it('holds the subscription from the event and changes nothing anybody holds', () => {
        for (const status of ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'ENDED']) {
            const before = current({
                status,
                trialEndsAt: status === 'TRIALING' ? at(2) : null,
                graceEndsAt: status === 'TRIALING' || status === 'PAST_DUE' ? at(4) : null,
                endedAt: status === 'ENDED' ? at(-3) : null,
                exportUntil: status === 'ENDED' ? at(27) : null,
            });
            expect(planModuleBillingEvent(before, event('PAYMENT_UNCERTAIN'), NOW)).toEqual({
                outcome: 'APPLIED',
                create: false,
                next: {
                    status,
                    seats: 5,
                    trialEndsAt: before.trialEndsAt,
                    graceEndsAt: before.graceEndsAt,
                    endedAt: before.endedAt,
                    exportUntil: before.exportUntil,
                    paymentHeldSince: at(-1),
                },
            });
        }
    });

    it('keeps the first hold’s moment when another uncertain payment is reported', () => {
        expect(planModuleBillingEvent(held(), event('PAYMENT_UNCERTAIN'), NOW)).toMatchObject({
            outcome: 'IGNORED',
            code: 'ALREADY_HELD',
            next: { paymentHeldSince: HELD },
        });
    });

    it('needs a subscription to hold', () => {
        expect(planModuleBillingEvent(null, event('PAYMENT_UNCERTAIN'), NOW)).toEqual({ outcome: 'REFUSED', code: 'NO_SUBSCRIPTION' });
    });

    it('refuses every event that would give more, from any provider, the operator’s activation included', () => {
        const cases: Array<[CurrentModuleSubscription, ModuleBillingEventFacts]> = [
            [held({ status: 'SUSPENDED' }), event('PAYMENT_SUCCEEDED', { provider: 'SANDBOX' })],
            [held({ status: 'PAST_DUE', graceEndsAt: at(2) }), event('PAYMENT_SUCCEEDED', { provider: 'STRIPE' })],
            [held({ status: 'TRIALING', trialEndsAt: at(1), graceEndsAt: at(3) }), event('ACTIVATED', { provider: 'SANDBOX' })],
            [held({ status: 'SUSPENDED' }), event('ACTIVATED', operator)],
            [held({ status: 'ENDED', endedAt: at(-6), exportUntil: at(24) }), event('ACTIVATED', operator)],
            [held(), event('SEATS_CHANGED', { seats: 6, ...operator })],
            [held(), event('SEATS_CHANGED', { seats: null, provider: 'SANDBOX' })],
            [held(), event('ACTIVATED', { seats: 50, provider: 'SANDBOX' })],
        ];
        for (const [before, e] of cases) {
            expect(planModuleBillingEvent(before, e, NOW)).toEqual({ outcome: 'REFUSED', code: 'PAYMENT_HELD' });
        }
    });

    it('applies every event that gives less, and keeps the hold through it', () => {
        expect(planModuleBillingEvent(held(), event('PAYMENT_FAILED', { provider: 'SANDBOX' }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'PAST_DUE', paymentHeldSince: HELD },
        });
        expect(planModuleBillingEvent(held(), event('SUSPENDED'), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'SUSPENDED', paymentHeldSince: HELD },
        });
        expect(planModuleBillingEvent(held(), event('SEATS_CHANGED', { seats: 2 }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { seats: 2, paymentHeldSince: HELD },
        });
        expect(planModuleBillingEvent(held(), event('ENDED', operator), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'ENDED', paymentHeldSince: HELD },
        });
        expect(planModuleBillingEvent(held({ seats: null }), event('SEATS_CHANGED', { seats: 40 }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { seats: 40, paymentHeldSince: HELD },
        });
    });

    it('lets an event that changes nothing through, still held', () => {
        expect(planModuleBillingEvent(held(), event('PAYMENT_SUCCEEDED', { provider: 'SANDBOX' }), NOW)).toMatchObject({
            outcome: 'IGNORED',
            code: 'ALREADY_ACTIVE',
            next: { status: 'ACTIVE', paymentHeldSince: HELD },
        });
    });

    it('ends the hold only on the operator’s payment result, which applies as it would have', () => {
        expect(planModuleBillingEvent(held({ status: 'SUSPENDED' }), event('PAYMENT_SUCCEEDED', operator), NOW)).toEqual({
            outcome: 'APPLIED',
            create: false,
            next: { status: 'ACTIVE', seats: 5, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null, paymentHeldSince: null },
        });
        expect(planModuleBillingEvent(held(), event('PAYMENT_FAILED', { graceDays: 4, ...operator }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'PAST_DUE', graceEndsAt: at(3), paymentHeldSince: null },
        });
        // Nothing else moves, but the hold does: the result is APPLIED.
        const ended = held({ status: 'ENDED', endedAt: at(-6), exportUntil: at(24) });
        expect(planModuleBillingEvent(ended, event('PAYMENT_SUCCEEDED', operator), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'ENDED', exportUntil: at(24), paymentHeldSince: null },
        });
        expect(planModuleBillingEvent(held({ status: 'PAST_DUE', graceEndsAt: at(2) }), event('PAYMENT_FAILED', operator), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'PAST_DUE', graceEndsAt: at(2), paymentHeldSince: null },
        });
    });

    it('lets a stale reconciliation change nothing', () => {
        expect(planModuleBillingEvent(held(), event('PAYMENT_SUCCEEDED', { occurredAt: at(-6), ...operator }), NOW)).toEqual({
            outcome: 'STALE',
            code: 'OLDER_THAN_LAST_EVENT',
        });
    });

    it('reads “more” as ACTIVE from another status or more seats, unlimited the most', () => {
        expect(raises({ status: 'SUSPENDED', seats: 5 }, { status: 'ACTIVE', seats: 5 })).toBe(true);
        expect(raises({ status: 'ACTIVE', seats: 5 }, { status: 'ACTIVE', seats: 6 })).toBe(true);
        expect(raises({ status: 'ACTIVE', seats: 5 }, { status: 'ACTIVE', seats: null })).toBe(true);
        expect(raises({ status: 'ACTIVE', seats: null }, { status: 'ACTIVE', seats: 100 })).toBe(false);
        expect(raises({ status: 'ACTIVE', seats: 5 }, { status: 'PAST_DUE', seats: 5 })).toBe(false);
        expect(raises({ status: 'ACTIVE', seats: 5 }, { status: 'ACTIVE', seats: 5 })).toBe(false);
    });
});

describe('a payment held on an offer sharing a module (P12.2b)', () => {
    const shared = { heldOnSharedModule: true };
    const operator = { provider: RECONCILING_PROVIDER };

    it('creates nothing, a trial included: a Business trial must not reopen a held ERP', () => {
        expect(planModuleBillingEvent(null, event('TRIAL_STARTED'), NOW, shared)).toEqual({
            outcome: 'REFUSED',
            code: 'PAYMENT_HELD_FOR_MODULE',
        });
        expect(planModuleBillingEvent(null, event('ACTIVATED', operator), NOW, shared)).toEqual({
            outcome: 'REFUSED',
            code: 'PAYMENT_HELD_FOR_MODULE',
        });
    });

    it('refuses every event that would give more, and applies the rest', () => {
        const suspended = current({ status: 'SUSPENDED' });
        expect(planModuleBillingEvent(suspended, event('PAYMENT_SUCCEEDED', { provider: 'SANDBOX' }), NOW, shared)).toEqual({
            outcome: 'REFUSED',
            code: 'PAYMENT_HELD_FOR_MODULE',
        });
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED', { seats: 8, ...operator }), NOW, shared).outcome).toBe('REFUSED');
        expect(planModuleBillingEvent(current({}), event('SUSPENDED'), NOW, shared)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'SUSPENDED' },
        });
        expect(planModuleBillingEvent(current({}), event('SEATS_CHANGED', { seats: 3 }), NOW, shared).outcome).toBe('APPLIED');
    });

    it('leaves the operator’s payment result to the operator', () => {
        expect(planModuleBillingEvent(current({ status: 'SUSPENDED' }), event('PAYMENT_SUCCEEDED', operator), NOW, shared)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'ACTIVE' },
        });
    });

    it('changes nothing without the context: a held payment elsewhere is the writer’s to name', () => {
        expect(planModuleBillingEvent(null, event('TRIAL_STARTED'), NOW).outcome).toBe('APPLIED');
    });
});

describe('an offer sharing a module with another subscription (P12.H)', () => {
    // Business ended in a downgrade to CRM: its last event, the end, ten days ago.
    const downgraded = { sharedOfferLastEventAt: at(-10) };

    it('refuses a second trial of a module, whenever it happened', () => {
        for (const occurredAt of [at(-20), at(-1)]) {
            expect(planModuleBillingEvent(null, event('TRIAL_STARTED', { occurredAt }), NOW, downgraded)).toEqual({
                outcome: 'REFUSED',
                code: 'TRIAL_ALREADY_USED',
            });
        }
    });

    it('creates nothing from an event no later than what the shared offer has seen', () => {
        for (const occurredAt of [at(-20), at(-10)]) {
            expect(planModuleBillingEvent(null, event('ACTIVATED', { occurredAt }), NOW, downgraded)).toEqual({
                outcome: 'STALE',
                code: 'OLDER_THAN_SHARED_OFFER_EVENT',
            });
        }
    });

    it('creates the subscription from a later activation: a new purchase', () => {
        expect(planModuleBillingEvent(null, event('ACTIVATED', { occurredAt: at(-1), seats: 3 }), NOW, downgraded)).toMatchObject({
            outcome: 'APPLIED',
            create: true,
            next: { status: 'ACTIVE', seats: 3 },
        });
    });

    it('judges an existing subscription by its own events only', () => {
        expect(
            planModuleBillingEvent(current({ lastEventAt: at(-30) }), event('SEATS_CHANGED', { occurredAt: at(-20), seats: 8 }), NOW, downgraded),
        ).toMatchObject({ outcome: 'APPLIED', next: { seats: 8 } });
    });

    it('names a held payment first', () => {
        expect(
            planModuleBillingEvent(null, event('TRIAL_STARTED'), NOW, { ...downgraded, heldOnSharedModule: true }),
        ).toEqual({ outcome: 'REFUSED', code: 'PAYMENT_HELD_FOR_MODULE' });
    });

    it('reads the context from the offers that share a module, and from no other', () => {
        const row = (offer: string, lastEventAt: Date, paymentHeldSince: Date | null = null) => ({ offer, status: offer === 'BUSINESS' ? 'SUSPENDED' : 'ACTIVE', lastEventAt, paymentHeldSince });
        expect(billingContextOf('ERP', [row('BUSINESS', at(-10)), row('CRM', at(-2), at(-3))])).toEqual({
            heldOnSharedModule: false,
            suspendedOnSharedModule: true,
            sharedOfferLastEventAt: at(-10),
        });
        expect(billingContextOf('BUSINESS', [row('ERP', at(-10)), row('CRM', at(-2), at(-3))])).toEqual({
            heldOnSharedModule: true,
            suspendedOnSharedModule: false,
            sharedOfferLastEventAt: at(-2),
        });
        expect(billingContextOf('CRM', [row('ERP', at(-1), at(-1)), row('CRM', at(-5))])).toEqual({
            heldOnSharedModule: false,
            suspendedOnSharedModule: false,
            sharedOfferLastEventAt: null,
        });
    });
});

describe('a suspension and a card that goes on being charged', () => {
    const suspended = current({ status: 'SUSPENDED' });
    const card = { provider: CARD_PROVIDER };

    it('takes the seats bought and stays suspended', () => {
        expect(planModuleBillingEvent(suspended, event('ACTIVATED', { ...card, seats: 9 }), NOW)).toMatchObject({
            outcome: 'APPLIED',
            next: { status: 'SUSPENDED', seats: 9 },
        });
        for (const e of [event('ACTIVATED', { ...card, seats: 5 }), event('ACTIVATED', card), event('PAYMENT_SUCCEEDED', card)]) {
            expect(planModuleBillingEvent(suspended, e, NOW)).toMatchObject({ outcome: 'IGNORED', code: 'ALREADY_SUSPENDED', next: { status: 'SUSPENDED' } });
        }
    });

    it('is lifted and ended by the operator alone', () => {
        expect(planModuleBillingEvent(suspended, event('ACTIVATED', { provider: RECONCILING_PROVIDER }), NOW)).toMatchObject({ outcome: 'APPLIED', next: { status: 'ACTIVE' } });
        expect(planModuleBillingEvent(suspended, event('ENDED', { provider: RECONCILING_PROVIDER }), NOW)).toMatchObject({ outcome: 'APPLIED', next: { status: 'ENDED' } });
        expect(planModuleBillingEvent(suspended, event('ENDED', card), NOW)).toMatchObject({ outcome: 'IGNORED', code: 'ALREADY_SUSPENDED', next: { status: 'SUSPENDED' } });
    });

    it('is not got round by a card that begins another offer of the same module', () => {
        const beside = { suspendedOnSharedModule: true };
        const begins = event('ACTIVATED', { ...card, seats: 9 });
        for (const from of [null, current({ status: 'ENDED' }), current({ status: 'TRIALING' })]) {
            expect(planModuleBillingEvent(from, begins, NOW, beside)).toMatchObject({ outcome: 'APPLIED', next: { status: 'SUSPENDED', seats: 9 } });
        }
        // The operator lifts it there, and what runs since goes on: more seats, a payment made good.
        expect(planModuleBillingEvent(null, event('ACTIVATED', { provider: RECONCILING_PROVIDER }), NOW, beside)).toMatchObject({ next: { status: 'ACTIVE' } });
        expect(planModuleBillingEvent(current({}), begins, NOW, beside)).toMatchObject({ next: { status: 'ACTIVE', seats: 9 } });
        expect(planModuleBillingEvent(current({ status: 'PAST_DUE' }), begins, NOW, beside)).toMatchObject({ next: { status: 'ACTIVE', seats: 9 } });
        // Beside a plan that is not suspended nothing is held back.
        expect(planModuleBillingEvent(null, begins, NOW, { suspendedOnSharedModule: false })).toMatchObject({ next: { status: 'ACTIVE' } });
    });
});
