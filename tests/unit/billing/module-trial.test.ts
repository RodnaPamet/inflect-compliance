/**
 * Whether an organization's owner may start a module trial (Inflect Business
 * P12.2d): the one rule the plans screen and the trial command both ask.
 */
import { MODULE_TRIAL_REFUSALS, moduleTrialRefusal, type ModuleTrialFacts } from '@/lib/billing/module-trial';
import { SOLD_OFFERS } from '@/lib/billing/module-plans';
import { withModuleOnSale } from '../../helpers/module-on-sale';

import bg from '../../../messages/bg.json';
import en from '../../../messages/en.json';

const open: Omit<ModuleTrialFacts, 'offer'> = {
    edition: 'COMPLIANCE',
    billingMode: 'SAAS',
    granted: ['CRM', 'ERP'],
    subscribedOffers: [],
};

describe('moduleTrialRefusal', () => {
    it('admits a trial of every sold offer in a SaaS organization granted both modules and holding no subscription', () => {
        for (const offer of SOLD_OFFERS) expect(moduleTrialRefusal({ ...open, offer })).toBeNull();
    });

    it('refuses an audit-edition organization first, whatever else holds', () => {
        expect(moduleTrialRefusal({ ...open, offer: 'CRM', edition: 'AUDIT', billingMode: 'SELFHOSTED', granted: [] })).toBe(
            'NOT_OFFERED',
        );
    });

    it('refuses a self-hosted deployment, where every granted module is already held in full', () => {
        expect(moduleTrialRefusal({ ...open, offer: 'CRM', billingMode: 'SELFHOSTED' })).toBe('SELF_HOSTED');
    });

    it('refuses an offer unless every one of its modules is granted', () => {
        const crmOnly = { ...open, granted: ['CRM'] as const };
        expect(moduleTrialRefusal({ ...crmOnly, offer: 'CRM' })).toBeNull();
        expect(moduleTrialRefusal({ ...crmOnly, offer: 'ERP' })).toBe('NOT_GRANTED');
        expect(moduleTrialRefusal({ ...crmOnly, offer: 'BUSINESS' })).toBe('NOT_GRANTED');
        expect(moduleTrialRefusal({ ...open, granted: [], offer: 'CRM' })).toBe('NOT_GRANTED');
    });

    it('refuses an offer sharing a module with one the organization has or had, and only those', () => {
        const afterCrm = { ...open, subscribedOffers: ['CRM'] as const };
        expect(moduleTrialRefusal({ ...afterCrm, offer: 'CRM' })).toBe('ALREADY_SUBSCRIBED');
        expect(moduleTrialRefusal({ ...afterCrm, offer: 'BUSINESS' })).toBe('ALREADY_SUBSCRIBED');
        expect(moduleTrialRefusal({ ...afterCrm, offer: 'ERP' })).toBeNull();

        const afterBusiness = { ...open, subscribedOffers: ['BUSINESS'] as const };
        for (const offer of SOLD_OFFERS) expect(moduleTrialRefusal({ ...afterBusiness, offer })).toBe('ALREADY_SUBSCRIBED');
    });

    it('offers PM to nobody while it is not sold, whatever the organization holds', () => {
        for (const billingMode of ['SAAS', 'SELFHOSTED'] as const) {
            for (const granted of [[], ['PM'], ['CRM', 'ERP', 'PM']] as const) {
                expect(moduleTrialRefusal({ ...open, billingMode, granted, offer: 'PM' })).toBe('NOT_OFFERED');
            }
        }
    });

    it('refuses while a subscription names an offer this build does not know, which may cover the module', () => {
        for (const offer of SOLD_OFFERS) {
            expect(moduleTrialRefusal({ ...open, subscribedOffers: ['EVERYTHING'], offer })).toBe('ALREADY_SUBSCRIBED');
        }
        // One it does know, which covers neither module, is no reason.
        expect(moduleTrialRefusal({ ...open, subscribedOffers: ['PM'], offer: 'BUSINESS' })).toBeNull();
    });

    // Islestone 8.1b: what the change that puts PM on sale needs.
    it('refuses, once PM is sold, a trial of it to an organization that holds it with no plan', async () => {
        const holds = { ...open, granted: ['CRM', 'ERP', 'PM'] as const, offer: 'PM' as const };
        await withModuleOnSale('PM', () => {
            expect(moduleTrialRefusal(holds)).toBe('HELD_WITHOUT_PLAN');
            // Its plans of CRM and ERP say nothing about PM, and PM nothing about theirs.
            expect(moduleTrialRefusal({ ...holds, subscribedOffers: ['CRM', 'ERP', 'BUSINESS'] })).toBe('HELD_WITHOUT_PLAN');
            for (const offer of ['CRM', 'ERP', 'BUSINESS'] as const) expect(moduleTrialRefusal({ ...holds, offer })).toBeNull();
            // The refusals before it stand.
            expect(moduleTrialRefusal({ ...holds, granted: ['CRM'] })).toBe('NOT_GRANTED');
            expect(moduleTrialRefusal({ ...holds, billingMode: 'SELFHOSTED' })).toBe('SELF_HOSTED');
            expect(moduleTrialRefusal({ ...holds, edition: 'AUDIT' })).toBe('NOT_OFFERED');
            for (const offer of ['PM', 'EVERYTHING']) {
                expect(moduleTrialRefusal({ ...holds, subscribedOffers: [offer] })).toBe('ALREADY_SUBSCRIBED');
            }
        });
        expect(moduleTrialRefusal(holds)).toBe('NOT_OFFERED');
    });

    it.each([['en', en], ['bg', bg]] as const)('has a sentence for every refusal in %s', (_lang, words) => {
        const { trialRefusal } = words.org.modules.plans;
        expect(Object.keys(trialRefusal).sort()).toEqual([...MODULE_TRIAL_REFUSALS].sort());
        expect(new Set(Object.values(trialRefusal)).size).toBe(MODULE_TRIAL_REFUSALS.length);
    });
});
