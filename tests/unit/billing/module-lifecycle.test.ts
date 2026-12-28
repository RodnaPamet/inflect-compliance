/**
 * Inflect Business P12.2c — what a module's term tells the organization, and
 * when the platform ends a subscription left read-only. Pure: no database.
 */
import {
    MODULE_LIFECYCLE,
    moduleNoticesOf,
    noticeConcernsExport,
    offboardingDueAt,
    offboardingEventId,
    offboardingEventTime,
    offboardingOf,
    type LifecycleSubscriptionFacts,
    type ModuleNotice,
} from '@/lib/billing/module-lifecycle';
import {
    STOCK_NOTIFICATIONS,
    localizedStockNotification,
    stockNotificationText,
    stockNotificationTitle,
} from '@/lib/notifications/stock-notifications';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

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

const crm = (subs: LifecycleSubscriptionFacts[], now = NOW): ModuleNotice | undefined =>
    moduleNoticesOf(subs, now, ['CRM']).find((n) => n.module === 'CRM');

describe('offboarding: when the platform ends a lapsed subscription', () => {
    const lapsed = sub({ status: 'PAST_DUE', graceEndsAt: at(-31) });

    it('is due the configured number of days after the grace ended', () => {
        expect(offboardingDueAt(lapsed)).toEqual(at(-31 + MODULE_LIFECYCLE.readOnlyDaysBeforeEnd));
        expect(offboardingOf(lapsed, NOW)).toEqual({ dueAt: at(-1) });
    });

    it('is not due a day early', () => {
        expect(offboardingOf(sub({ status: 'PAST_DUE', graceEndsAt: at(-29) }), NOW)).toBeNull();
    });

    it('never ends a subscription to an offer this build does not sell or know', () => {
        expect(offboardingOf({ ...lapsed, offer: 'BUSINESS' }, NOW)).toEqual({ dueAt: at(-1) });
        for (const offer of ['PM', 'EVERYTHING']) expect(offboardingOf({ ...lapsed, offer }, NOW)).toBeNull();
    });

    it('never ends a subscription whose payment is held', () => {
        const held = { ...lapsed, paymentHeldSince: at(-40) };
        expect(offboardingDueAt(held)).toBeNull();
        expect(offboardingOf(held, NOW)).toBeNull();
    });

    it('never ends one in full use, suspended, or already ended', () => {
        expect(offboardingOf(sub({ status: 'ACTIVE', graceEndsAt: at(-60) }), NOW)).toBeNull();
        expect(offboardingOf(sub({ status: 'TRIALING', trialEndsAt: at(-60), graceEndsAt: at(1) }), NOW)).toBeNull();
        expect(offboardingOf(sub({ status: 'SUSPENDED', graceEndsAt: at(-60) }), NOW)).toBeNull();
        expect(offboardingOf(sub({ status: 'ENDED', graceEndsAt: at(-60), exportUntil: at(5) }), NOW)).toBeNull();
    });

    it('ends a lapsed trial the same way', () => {
        const trial = sub({ status: 'TRIALING', trialEndsAt: at(-40), graceEndsAt: at(-33) });
        expect(offboardingOf(trial, NOW)).toEqual({ dueAt: at(-3) });
    });

    it('does not end a lapsed subscription that carries no grace to count from', () => {
        expect(offboardingOf(sub({ status: 'PAST_DUE', graceEndsAt: null }), NOW)).toBeNull();
    });

    it('states the day it was due, or the start of the day it is sent, and always after the last event', () => {
        const dayStart = new Date('2026-12-20T00:00:00.000Z');
        // Due earlier than today (a job that was down): today's start.
        expect(offboardingEventTime(at(-3), NOW, at(-50))).toEqual(dayStart);
        // Due later today: the due time.
        const later = new Date('2026-12-20T09:00:00.000Z');
        expect(offboardingEventTime(later, NOW, at(-50))).toEqual(later);
        // An event recorded after both: one millisecond after it.
        const last = new Date('2026-12-20T10:00:00.000Z');
        expect(offboardingEventTime(at(-3), NOW, last)).toEqual(new Date(last.getTime() + 1));
        // Two passes on one day state the same time.
        expect(offboardingEventTime(at(-3), new Date('2026-12-20T23:59:00.000Z'), at(-50))).toEqual(dayStart);
    });

    it('names one event per subscription version', () => {
        expect(offboardingEventId('sub_1', 4)).toBe('lifecycle:ended:sub_1:v4');
        expect(offboardingEventId('sub_1', 5)).not.toBe(offboardingEventId('sub_1', 4));
    });
});

describe('the notice a module owes', () => {
    it('owes none while a subscription covering it is ACTIVE', () => {
        expect(crm([sub({ status: 'ACTIVE' })])).toBeUndefined();
        // Even beside a lapsed one: the best access decides.
        expect(
            crm([sub({ offer: 'BUSINESS', status: 'ACTIVE' }), sub({ status: 'PAST_DUE', graceEndsAt: at(-5) })]),
        ).toBeUndefined();
    });

    it('owes none to a module no subscription covers', () => {
        expect(moduleNoticesOf([sub({ offer: 'ERP', status: 'PAST_DUE', graceEndsAt: at(-5) })], NOW, ['CRM'])).toEqual([]);
        expect(moduleNoticesOf([], NOW, ['CRM', 'ERP'])).toEqual([]);
    });

    it('tells a trial ending only within the notice days', () => {
        expect(crm([sub({ status: 'TRIALING', trialEndsAt: at(5), graceEndsAt: at(12) })])).toBeUndefined();
        const end = at(MODULE_LIFECYCLE.trialEndingNoticeDays);
        expect(crm([sub({ status: 'TRIALING', trialEndsAt: end, graceEndsAt: at(10) })])).toEqual({
            module: 'CRM',
            kind: 'TRIAL_ENDING',
            anchor: end,
            date: end,
        });
    });

    it('tells a trial’s grace and a failed payment’s grace, until the grace ends', () => {
        expect(crm([sub({ status: 'TRIALING', trialEndsAt: at(-1), graceEndsAt: at(6) })])).toEqual({
            module: 'CRM',
            kind: 'TRIAL_GRACE',
            anchor: at(6),
            date: at(6),
        });
        expect(crm([sub({ status: 'PAST_DUE', graceEndsAt: at(4) })])).toEqual({
            module: 'CRM',
            kind: 'PAYMENT_GRACE',
            anchor: at(4),
            date: at(4),
        });
    });

    it('tells read-only with the day it will be ended', () => {
        expect(crm([sub({ status: 'PAST_DUE', graceEndsAt: at(-2) })])).toEqual({
            module: 'CRM',
            kind: 'READ_ONLY',
            anchor: at(-2),
            date: at(-2 + MODULE_LIFECYCLE.readOnlyDaysBeforeEnd),
        });
    });

    it('tells read-only with no day while a payment is held', () => {
        expect(crm([sub({ status: 'PAST_DUE', graceEndsAt: at(-2), paymentHeldSince: at(-3) })])).toEqual({
            module: 'CRM',
            kind: 'READ_ONLY_UNTIL_PAID',
            anchor: at(-2),
            date: null,
        });
    });

    it('tells a suspension, anchored on when it was suspended, and prefers it to a lapse', () => {
        const suspended = sub({ status: 'SUSPENDED', suspendedAt: at(-1) });
        expect(crm([suspended])).toEqual({ module: 'CRM', kind: 'SUSPENDED', anchor: at(-1), date: null });
        expect(crm([sub({ offer: 'BUSINESS', status: 'PAST_DUE', graceEndsAt: at(-2) }), suspended])?.kind).toBe(
            'SUSPENDED',
        );
        // A suspension whose time is not known tells nothing rather than guess.
        expect(crm([sub({ status: 'SUSPENDED', suspendedAt: null })])).toBeUndefined();
    });

    it('tells an end with the day the export closes, and the export closing in its last days', () => {
        const ended = sub({ status: 'ENDED', endedAt: at(-1), exportUntil: at(29) });
        expect(crm([ended])).toEqual({ module: 'CRM', kind: 'ENDED', anchor: at(-1), date: at(29) });
        const closing = sub({ status: 'ENDED', endedAt: at(-24), exportUntil: at(MODULE_LIFECYCLE.exportClosingNoticeDays) });
        expect(crm([closing])).toEqual({
            module: 'CRM',
            kind: 'EXPORT_CLOSING',
            anchor: closing.exportUntil,
            date: closing.exportUntil,
        });
        // After the window: nothing more to tell.
        expect(crm([sub({ status: 'ENDED', endedAt: at(-40), exportUntil: at(-10) })])).toBeUndefined();
    });

    it('lets the subscription holding the module longest name the notice', () => {
        // A CRM trial ending in two days, and Inflect Business in a payment
        // grace for five: CRM stays in full use for five days.
        const subs = [
            sub({ status: 'TRIALING', trialEndsAt: at(2), graceEndsAt: at(2) }),
            sub({ offer: 'BUSINESS', status: 'PAST_DUE', graceEndsAt: at(5) }),
        ];
        expect(crm(subs)).toEqual({ module: 'CRM', kind: 'PAYMENT_GRACE', anchor: at(5), date: at(5) });
    });

    it('decides each module apart: a paid CRM says nothing of a Business trial’s ERP', () => {
        const subs = [
            sub({ status: 'ACTIVE' }),
            sub({ offer: 'BUSINESS', status: 'TRIALING', trialEndsAt: at(1), graceEndsAt: at(8) }),
        ];
        expect(moduleNoticesOf(subs, NOW, ['CRM', 'ERP'])).toEqual([
            { module: 'ERP', kind: 'TRIAL_ENDING', anchor: at(1), date: at(1) },
        ]);
    });

    it('marks the two export notices as the ones an opt-out does not stop', () => {
        expect(noticeConcernsExport('ENDED')).toBe(true);
        expect(noticeConcernsExport('EXPORT_CLOSING')).toBe(true);
        for (const kind of ['TRIAL_ENDING', 'TRIAL_GRACE', 'PAYMENT_GRACE', 'READ_ONLY', 'READ_ONLY_UNTIL_PAID', 'SUSPENDED'] as const) {
            expect(noticeConcernsExport(kind)).toBe(false);
        }
    });
});

describe('the notice words', () => {
    const translate = (root: string) => (key: string, values?: Record<string, string>) =>
        `${root}:${key}:${JSON.stringify(values ?? {})}`;

    it('reads both read-only kinds back as themselves, though they share a title', () => {
        for (const kind of ['MODULE_READ_ONLY', 'MODULE_READ_ONLY_UNTIL_PAID'] as const) {
            const params = { module: 'CRM', date: '2027-01-19' };
            const row = {
                type: STOCK_NOTIFICATIONS[kind].type,
                title: stockNotificationTitle(kind, params),
                message: stockNotificationText(kind, params),
            };
            const shown = localizedStockNotification(row, translate('t'), translate('b'));
            expect(shown?.message).toBe(
                `b:stock.${kind}:${JSON.stringify(kind === 'MODULE_READ_ONLY' ? params : { module: 'CRM' })}`,
            );
        }
    });
});
