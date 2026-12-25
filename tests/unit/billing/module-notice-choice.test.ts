/**
 * Which notice a module owes when several subscriptions cover it: the one
 * that holds it longest decides, whatever order they are read in, and a
 * subscription missing the date a notice would name owes none.
 */
import { MODULE_LIFECYCLE, moduleNoticesOf, type LifecycleSubscriptionFacts } from '@/lib/billing/module-lifecycle';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

function sub(over: Partial<LifecycleSubscriptionFacts>): LifecycleSubscriptionFacts {
    return {
        offer: 'CRM',
        status: 'ACTIVE',
        seats: null,
        trialEndsAt: null,
        graceEndsAt: null,
        endedAt: null,
        exportUntil: null,
        paymentHeldSince: null,
        suspendedAt: null,
        ...over,
    };
}

/** The CRM notice, which must not depend on the order the rows were read in. */
function notice(...subs: LifecycleSubscriptionFacts[]) {
    const forward = moduleNoticesOf(subs, NOW, ['CRM']);
    expect(moduleNoticesOf([...subs].reverse(), NOW, ['CRM'])).toEqual(forward);
    return forward[0];
}

describe('while every subscription is running out', () => {
    it('tells the day of the one that holds the module longest', () => {
        const crm = sub({ status: 'PAST_DUE', graceEndsAt: at(2) });
        const business = sub({ offer: 'BUSINESS', status: 'PAST_DUE', graceEndsAt: at(5) });
        expect(notice(crm, business)).toEqual({ module: 'CRM', kind: 'PAYMENT_GRACE', anchor: at(5), date: at(5) });
        expect(notice({ ...crm, graceEndsAt: at(6) }, business)).toMatchObject({ anchor: at(6) });
    });

    it('counts a trial with no grace to its own end', () => {
        const trial = sub({ status: 'TRIALING', trialEndsAt: at(2) });
        expect(notice(trial)).toEqual({ module: 'CRM', kind: 'TRIAL_ENDING', anchor: at(2), date: at(2) });
        // A payment's grace that outlasts the trial decides instead.
        expect(notice(trial, sub({ offer: 'BUSINESS', status: 'PAST_DUE', graceEndsAt: at(4) }))).toMatchObject({
            kind: 'PAYMENT_GRACE',
            anchor: at(4),
        });
    });
});

describe('once every subscription lapsed', () => {
    it('is read-only since the last grace ended, until the last one is ended', () => {
        expect(
            notice(
                sub({ status: 'PAST_DUE', graceEndsAt: at(-10) }),
                sub({ offer: 'BUSINESS', status: 'PAST_DUE', graceEndsAt: at(-4) }),
            ),
        ).toEqual({
            module: 'CRM',
            kind: 'READ_ONLY',
            anchor: at(-4),
            date: at(-4 + MODULE_LIFECYCLE.readOnlyDaysBeforeEnd),
        });
    });

    it('owes none when no grace says since when', () => {
        expect(notice(sub({ status: 'PAST_DUE', graceEndsAt: null }))).toBeUndefined();
    });
});

describe('once every subscription ended', () => {
    it('tells the later of two export windows', () => {
        const sooner = sub({ status: 'ENDED', endedAt: at(-20), exportUntil: at(10) });
        const later = sub({ offer: 'BUSINESS', status: 'ENDED', endedAt: at(-1), exportUntil: at(29) });
        expect(notice(sooner, later)).toEqual({ module: 'CRM', kind: 'ENDED', anchor: at(-1), date: at(29) });
    });

    it('still tells the export closing when nobody recorded the day it ended, and nothing before that', () => {
        expect(notice(sub({ status: 'ENDED', exportUntil: at(20) }))).toBeUndefined();
        expect(notice(sub({ status: 'ENDED', exportUntil: at(3) }))).toEqual({
            module: 'CRM',
            kind: 'EXPORT_CLOSING',
            anchor: at(3),
            date: at(3),
        });
    });
});
