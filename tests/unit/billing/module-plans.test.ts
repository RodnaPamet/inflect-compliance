/**
 * Inflect Business P12.1a — a module's commercial term, judged from an
 * organization's subscriptions. Pure: no database.
 */
import { ModuleOffer } from '@prisma/client';

import {
    COMMERCIALLY_GOVERNED_MODULES,
    MODULE_OFFERS,
    OFFER_MODULES,
    SOLD_OFFERS,
    commercialTermsOf,
    isKnownOffer,
    isSoldOffer,
    offersCovering,
    termOfSubscription,
    type ModuleSubscriptionFacts,
} from '@/lib/billing/module-plans';
import { GRANTED_MODULES } from '@/lib/modules/gate';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

function sub(over: Partial<ModuleSubscriptionFacts>): ModuleSubscriptionFacts {
    return {
        offer: 'CRM',
        status: 'ACTIVE',
        seats: null,
        trialEndsAt: null,
        graceEndsAt: null,
        endedAt: null,
        exportUntil: null,
        ...over,
    };
}

function termFor(moduleId: 'CRM' | 'ERP' | 'PM', subs: ModuleSubscriptionFacts[], mode: 'SAAS' | 'SELFHOSTED' = 'SAAS') {
    const terms = commercialTermsOf(subs, NOW, mode, GRANTED_MODULES);
    const term = terms.find((t) => t.module === moduleId);
    if (!term) throw new Error(`no term for ${moduleId}`);
    return term;
}

describe('the offer catalogue', () => {
    it('sells CRM and ERP apart and together as Inflect Business, and PM by itself', () => {
        expect(OFFER_MODULES).toEqual({ CRM: ['CRM'], ERP: ['ERP'], BUSINESS: ['CRM', 'ERP'], PM: ['PM'] });
        expect(offersCovering('CRM')).toEqual(['CRM', 'BUSINESS']);
        expect(offersCovering('ERP')).toEqual(['ERP', 'BUSINESS']);
        expect(offersCovering('PM')).toEqual(['PM']);
    });

    it('governs exactly the modules some sold offer covers', () => {
        const covered = new Set(SOLD_OFFERS.flatMap((o) => OFFER_MODULES[o]));
        expect([...covered].sort()).toEqual([...COMMERCIALLY_GOVERNED_MODULES].sort());
    });

    it('knows every offer a stored row may name, and nothing else', () => {
        expect([...MODULE_OFFERS]).toEqual(Object.values(ModuleOffer));
        for (const o of Object.values(ModuleOffer)) expect(isKnownOffer(o)).toBe(true);
        for (const o of ['EVERYTHING', 'pm', '', 'toString', 'constructor']) {
            expect({ o, known: isKnownOffer(o), sold: isSoldOffer(o) }).toEqual({ o, known: false, sold: false });
        }
    });

    it('sells every offer it knows', () => {
        expect(MODULE_OFFERS.filter((o) => !isSoldOffer(o))).toEqual([]);
    });
});

describe('one subscription’s term', () => {
    it('is full use while active', () => {
        expect(termOfSubscription(sub({ status: 'ACTIVE' }), NOW)).toEqual({ access: 'FULL', phase: 'ACTIVE', exportOpen: false });
    });

    it('keeps a trial in full use through its grace, then reads only', () => {
        const trial = sub({ status: 'TRIALING', trialEndsAt: at(3), graceEndsAt: at(10) });
        expect(termOfSubscription(trial, NOW).phase).toBe('TRIAL');
        const inGrace = sub({ status: 'TRIALING', trialEndsAt: at(-1), graceEndsAt: at(6) });
        expect(termOfSubscription(inGrace, NOW)).toMatchObject({ access: 'FULL', phase: 'TRIAL_GRACE' });
        const lapsed = sub({ status: 'TRIALING', trialEndsAt: at(-8), graceEndsAt: at(-1) });
        expect(termOfSubscription(lapsed, NOW)).toMatchObject({ access: 'READ_ONLY', phase: 'LAPSED' });
    });

    it('keeps a failed payment in full use through its grace, then reads only', () => {
        expect(termOfSubscription(sub({ status: 'PAST_DUE', graceEndsAt: at(2) }), NOW)).toMatchObject({
            access: 'FULL',
            phase: 'PAST_DUE_GRACE',
        });
        expect(termOfSubscription(sub({ status: 'PAST_DUE', graceEndsAt: NOW }), NOW)).toMatchObject({
            access: 'READ_ONLY',
            phase: 'LAPSED',
        });
    });

    it('reads a missing date as already passed, never as more time', () => {
        expect(termOfSubscription(sub({ status: 'PAST_DUE', graceEndsAt: null }), NOW).access).toBe('READ_ONLY');
        expect(termOfSubscription(sub({ status: 'TRIALING' }), NOW).access).toBe('READ_ONLY');
    });

    it('reads only while suspended', () => {
        expect(termOfSubscription(sub({ status: 'SUSPENDED' }), NOW)).toMatchObject({ access: 'READ_ONLY', phase: 'SUSPENDED' });
    });

    it('ends use, and opens export only inside the exit window', () => {
        expect(termOfSubscription(sub({ status: 'ENDED', endedAt: at(-5), exportUntil: at(25) }), NOW)).toEqual({
            access: 'NONE',
            phase: 'ENDED_EXIT_WINDOW',
            exportOpen: true,
        });
        expect(termOfSubscription(sub({ status: 'ENDED', endedAt: at(-40), exportUntil: at(-10) }), NOW)).toEqual({
            access: 'NONE',
            phase: 'ENDED',
            exportOpen: false,
        });
    });

    it('gives nothing for a status this build does not know', () => {
        expect(termOfSubscription(sub({ status: 'PAUSED_FOREVER' }), NOW)).toEqual({
            access: 'NONE',
            phase: 'UNKNOWN',
            exportOpen: false,
        });
    });
});

describe('a module’s commercial term', () => {
    it('is nothing hosted without a subscription, and full self-hosted', () => {
        expect(termFor('CRM', [], 'SAAS')).toMatchObject({ access: 'NONE', phase: 'NO_SUBSCRIPTION', decidedBy: [] });
        expect(termFor('CRM', [], 'SELFHOSTED')).toMatchObject({ access: 'FULL', phase: 'SELF_HOSTED_DEFAULT', seats: null });
    });

    it('judges a recorded subscription self-hosted as it would hosted', () => {
        const suspended = [sub({ offer: 'ERP', status: 'SUSPENDED' })];
        expect(termFor('ERP', suspended, 'SELFHOSTED')).toMatchObject({ access: 'READ_ONLY', phase: 'SUSPENDED' });
    });

    it('never lets one module’s subscription reach another', () => {
        const crmOnly = [sub({ offer: 'CRM', status: 'ACTIVE' })];
        expect(termFor('CRM', crmOnly).access).toBe('FULL');
        expect(termFor('ERP', crmOnly)).toMatchObject({ access: 'NONE', phase: 'NO_SUBSCRIPTION' });
    });

    it('gives both modules for Inflect Business', () => {
        const business = [sub({ offer: 'BUSINESS', status: 'ACTIVE', seats: 10 })];
        expect(termFor('CRM', business)).toMatchObject({ access: 'FULL', seats: 10, decidedBy: ['BUSINESS'] });
        expect(termFor('ERP', business)).toMatchObject({ access: 'FULL', seats: 10, decidedBy: ['BUSINESS'] });
    });

    it('takes the best covering subscription: a downgrade to CRM keeps CRM and ends ERP', () => {
        const downgraded = [
            sub({ offer: 'BUSINESS', status: 'ENDED', endedAt: at(-1), exportUntil: at(29) }),
            sub({ offer: 'CRM', status: 'ACTIVE', seats: 5 }),
        ];
        expect(termFor('CRM', downgraded)).toMatchObject({ access: 'FULL', seats: 5, decidedBy: ['CRM'] });
        expect(termFor('ERP', downgraded)).toMatchObject({ access: 'NONE', phase: 'ENDED_EXIT_WINDOW', exportOpen: true });
    });

    it('adds the seats of every subscription giving full use, and any unlimited one makes it unlimited', () => {
        const two = [sub({ offer: 'CRM', seats: 3 }), sub({ offer: 'BUSINESS', seats: 7 })];
        expect(termFor('CRM', two)).toMatchObject({ seats: 10, decidedBy: ['CRM', 'BUSINESS'] });
        const unlimited = [sub({ offer: 'CRM', seats: 3 }), sub({ offer: 'BUSINESS', seats: null })];
        expect(termFor('CRM', unlimited).seats).toBeNull();
        const oneFull = [sub({ offer: 'CRM', seats: 3 }), sub({ offer: 'BUSINESS', status: 'SUSPENDED', seats: 50 })];
        expect(termFor('CRM', oneFull)).toMatchObject({ access: 'FULL', seats: 3, decidedBy: ['CRM'] });
    });

    it('lets an offer this build does not know cover nothing', () => {
        expect(termFor('CRM', [sub({ offer: 'EVERYTHING' })])).toMatchObject({ access: 'NONE', phase: 'NO_SUBSCRIPTION' });
    });

    it('gives CRM and ERP nothing for the offer PM', () => {
        const pm = [sub({ offer: 'PM', status: 'ACTIVE' })];
        for (const m of ['CRM', 'ERP'] as const) {
            expect(termFor(m, pm)).toMatchObject({ access: 'NONE', phase: 'NO_SUBSCRIPTION', decidedBy: [] });
        }
    });
});

/** PM, which organizations were granted before it was sold (Islestone 8.1d). */
describe('a module held before it was sold', () => {
    const pm = (subs: ModuleSubscriptionFacts[], mode: 'SAAS' | 'SELFHOSTED' = 'SAAS') => termFor('PM', subs, mode);

    it('stays in full, and asks for no seat, while no subscription covers it', () => {
        const unsold = { access: 'FULL', phase: 'NOT_GOVERNED', seats: null, decidedBy: [], exportOpen: false };
        expect(pm([])).toMatchObject(unsold);
        // What the organization had of CRM and ERP says nothing about PM.
        const others = [
            sub({ offer: 'CRM', status: 'SUSPENDED' }),
            sub({ offer: 'ERP', seats: 3 }),
            sub({ offer: 'BUSINESS', status: 'ENDED', endedAt: at(-90), exportUntil: at(-60) }),
        ];
        expect(pm(others)).toMatchObject(unsold);
    });

    it('is decided by its subscription from the first one on, in any status', () => {
        expect(pm([sub({ offer: 'PM', seats: 4 })])).toMatchObject({ access: 'FULL', phase: 'ACTIVE', seats: 4 });
        expect(pm([sub({ offer: 'PM', status: 'SUSPENDED' })])).toMatchObject({ access: 'READ_ONLY', phase: 'SUSPENDED' });
        const ended = sub({ offer: 'PM', status: 'ENDED', endedAt: at(-90), exportUntil: at(-60) });
        expect(pm([ended])).toMatchObject({ access: 'NONE', phase: 'ENDED' });
        expect(pm([sub({ offer: 'PM', status: 'PAUSED_FOREVER' })])).toMatchObject({ access: 'NONE', phase: 'UNKNOWN' });
    });

    it('is closed while a subscription names an offer this build does not know', () => {
        expect(pm([sub({ offer: 'EVERYTHING' })])).toMatchObject({ access: 'NONE', phase: 'NO_SUBSCRIPTION' });
        expect(pm([sub({ offer: 'CRM' }), sub({ offer: 'EVERYTHING' })])).toMatchObject({ access: 'NONE' });
    });

    it('is no rule for CRM and ERP, which were sold from their first grant', () => {
        for (const m of ['CRM', 'ERP'] as const) {
            expect(termFor(m, [])).toMatchObject({ access: 'NONE', phase: 'NO_SUBSCRIPTION' });
        }
    });

    it('is the self-hosted default on a self-hosted server, as any other module', () => {
        expect(pm([], 'SELFHOSTED')).toMatchObject({ access: 'FULL', phase: 'SELF_HOSTED_DEFAULT', seats: null });
    });
});
