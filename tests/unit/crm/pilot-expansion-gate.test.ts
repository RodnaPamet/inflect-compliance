/**
 * When CRM may expand past its pilot workspace: every fact passes AND the
 * pilot ran 24 hours. What only a person can attest is always listed.
 */
import { CRM_PILOT_ATTESTATIONS, evaluateCrmPilotGate, type CrmPilotFacts } from '@/lib/crm/pilot-gate';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const clean: CrmPilotFacts = {
    crmHeld: true,
    openRestoreHold: false,
    duplicateFinancialEffects: 0,
    unsettledImports: 0,
    liveChannelConnections: 0,
    campaignsPastDraft: 0,
};

it('is ready once a clean pilot has run exactly 24 hours, and still asks for the attestations', () => {
    expect(evaluateCrmPilotGate(clean, hoursAgo(24), NOW)).toEqual({
        ready: true,
        codes: [],
        pilotHours: 24,
        facts: clean,
        attestationsRequired: CRM_PILOT_ATTESTATIONS,
    });
});

it('is not ready a moment before 24 hours, and counts whole hours only', () => {
    const started = new Date(hoursAgo(24).getTime() + 1);
    expect(evaluateCrmPilotGate(clean, started, NOW)).toMatchObject({
        ready: false,
        codes: ['PILOT_UNDER_24_HOURS'],
        pilotHours: 23,
    });
});

it.each([
    ['no start', null],
    ['a start in the future', hoursAgo(-1)],
    ['a start that is not a time', new Date('never')],
])('refuses %s, and states no hours for it', (_name, started) => {
    expect(evaluateCrmPilotGate(clean, started, NOW)).toMatchObject({
        ready: false,
        codes: ['PILOT_START_INVALID'],
        pilotHours: null,
    });
});

it.each<[string, Partial<CrmPilotFacts>, string]>([
    ['CRM is not held', { crmHeld: false }, 'CRM_NOT_HELD'],
    ['a restore hold is open', { openRestoreHold: true }, 'RESTORE_HOLD_OPEN'],
    ['an entry had two financial effects', { duplicateFinancialEffects: 1 }, 'DUPLICATE_FINANCIAL_EFFECT'],
    ['an import is half done', { unsettledImports: 1 }, 'IMPORT_UNSETTLED'],
    ['a channel is connected', { liveChannelConnections: 1 }, 'OPTIONAL_CHANNEL_LIVE'],
    ['a campaign is past its draft', { campaignsPastDraft: 1 }, 'OPTIONAL_CHANNEL_LIVE'],
])('refuses when %s', (_name, over, code) => {
    expect(evaluateCrmPilotGate({ ...clean, ...over }, hoursAgo(48), NOW)).toMatchObject({ ready: false, codes: [code] });
});

it('names every reason at once, not the first', () => {
    const facts: CrmPilotFacts = {
        crmHeld: false,
        openRestoreHold: true,
        duplicateFinancialEffects: 2,
        unsettledImports: 1,
        liveChannelConnections: 1,
        campaignsPastDraft: 1,
    };
    expect(evaluateCrmPilotGate(facts, null, NOW).codes).toEqual([
        'CRM_NOT_HELD',
        'PILOT_START_INVALID',
        'RESTORE_HOLD_OPEN',
        'DUPLICATE_FINANCIAL_EFFECT',
        'IMPORT_UNSETTLED',
        'OPTIONAL_CHANNEL_LIVE',
    ]);
});
