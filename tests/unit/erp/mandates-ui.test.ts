/**
 * The register of who may file with НАП (P31): a service nobody may file now
 * always has a line that says so, whatever lapsed or was taken back.
 */
import { mandateRows, mandateStanding, servicesWithoutMandate } from '@/lib/erp/mandates-ui';
import { NAP_SERVICES, type SetupAuthority } from '@/lib/erp/setup-ui';

const TAXPAYER = '123456789';
const a = (over: Partial<SetupAuthority>): SetupAuthority => ({
    id: 'a1', taxpayerId: TAXPAYER, services: ['VAT_RETURN'], state: 'ACTIVE', validFrom: '2026-02-01', validTo: '2027-01-31', remindersDue: [], ...over,
} as unknown as SetupAuthority);
const of = (rows: ReturnType<typeof mandateRows>, service = 'VAT_RETURN') => rows.filter((r) => r.service === service).map((r) => [r.standing, r.authority?.id ?? null]);

it('says a mandate near its last day is about to lapse, and only one in force', () => {
    expect(mandateStanding(a({ remindersDue: [30] }))).toBe('EXPIRING');
    expect(mandateStanding(a({}))).toBe('ACTIVE');
    expect(mandateStanding(a({ state: 'EXPIRED', remindersDue: [30] }))).toBe('EXPIRED');
});

it('has a line for every service, also with nobody recorded', () => {
    const rows = mandateRows([], TAXPAYER, 'now');
    expect(rows.map((r) => [r.service, r.standing, r.authority])).toEqual(NAP_SERVICES.map((s) => [s, 'NONE', null]));
    expect(servicesWithoutMandate([], TAXPAYER)).toEqual([...NAP_SERVICES]);
});

it('counts a mandate for its own company alone', () => {
    const other = a({ taxpayerId: '999999999' });
    expect(of(mandateRows([other], TAXPAYER, 'all'))).toEqual([['NONE', null]]);
    expect(servicesWithoutMandate([other], TAXPAYER)).toContain('VAT_RETURN');
});

it('opens a service only on a mandate in force today', () => {
    for (const state of ['REQUESTED', 'NOT_YET_VALID', 'EXPIRED', 'REVOKED'] as const) expect(servicesWithoutMandate([a({ state })], TAXPAYER)).toContain('VAT_RETURN');
    expect(servicesWithoutMandate([a({ remindersDue: [7] })], TAXPAYER)).not.toContain('VAT_RETURN');
});

it('shows one line per service of a mandate that covers several', () => {
    const rows = mandateRows([a({ services: ['VAT_RETURN', 'VIES_RETURN'] })], TAXPAYER, 'now');
    expect(of(rows)).toEqual([['ACTIVE', 'a1']]);
    expect(of(rows, 'VIES_RETURN')).toEqual([['ACTIVE', 'a1']]);
});

it('keeps what lapsed last in sight while nobody took over, and leaves history to its own view', () => {
    const old = a({ id: 'old', state: 'EXPIRED', validTo: '2025-01-31' });
    const last = a({ id: 'last', state: 'EXPIRED', validTo: '2026-01-31' });
    const back = a({ id: 'back', state: 'REVOKED' });
    expect(of(mandateRows([old, back, last], TAXPAYER, 'now'))).toEqual([['EXPIRED', 'last']]);
    expect(of(mandateRows([old, last, back, a({})], TAXPAYER, 'now'))).toEqual([['ACTIVE', 'a1']]);
    expect(of(mandateRows([old, last, back, a({})], TAXPAYER, 'all'))).toEqual([['ACTIVE', 'a1'], ['EXPIRED', 'last'], ['EXPIRED', 'old'], ['REVOKED', 'back']]);
    // Only one taken back is left: nobody may file, and the line says it.
    expect(of(mandateRows([back], TAXPAYER, 'now'))).toEqual([['NONE', null]]);
});
