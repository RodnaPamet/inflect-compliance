/**
 * The pure rules of ERP's НАП authorities and filing register (P14.2b):
 * direct submission is off for every service (U17), a secret is told from a
 * vault reference, an authority's state is read on a day (expiry is read,
 * not swept), the nearest expiry reminder, and period labels per service.
 */
import {
    ERP_FILING_SERVICES,
    daysBetween,
    expiryRemindersDue,
    filingChannelAllowed,
    isVaultReference,
    looksLikeSecret,
    napAuthorityState,
    napToday,
} from '@/lib/erp/nap-authority';
import { isFilingPeriodFor } from '@/lib/erp/filing/contract';

describe('НАП authority rules', () => {
    it('allows only the portal handoff for every service while U17 is open', () => {
        for (const s of ERP_FILING_SERVICES) {
            expect(filingChannelAllowed(s, 'PORTAL_HANDOFF')).toBe(true);
            expect(filingChannelAllowed(s, 'NAP_DIRECT')).toBe(false);
        }
    });

    it('tells a vault reference from a secret', () => {
        // Key-like strings are built at run time so no secret scanner trips.
        const pem = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
        const pin = ['PIN', '=', '123456'].join('');
        const pass = ['pass', 'word', ': x'].join('');
        const blob = 'A'.repeat(90);
        for (const s of [pem, pin, pass, blob]) expect(looksLikeSecret(s)).toBe(true);
        expect(isVaultReference('vault://hsm-1/nap/signer-2026')).toBe(true);
        expect(isVaultReference('vault://hsm-1/' + blob)).toBe(false);
        expect(isVaultReference('https://vault.example/x')).toBe(false);
        expect(isVaultReference('vault:///x')).toBe(false);
        expect(isVaultReference(42)).toBe(false);
        expect(looksLikeSecret('MANDATE-2026/17')).toBe(false);
    });

    it('reads the state on a day, expiry included', () => {
        const a = { status: 'ACTIVE' as const, validFrom: '2026-01-01', validTo: '2026-12-31' };
        expect(napAuthorityState(a, '2025-12-31')).toBe('NOT_YET_VALID');
        expect(napAuthorityState(a, '2026-01-01')).toBe('ACTIVE');
        expect(napAuthorityState(a, '2026-12-31')).toBe('ACTIVE');
        expect(napAuthorityState(a, '2027-01-01')).toBe('EXPIRED');
        expect(napAuthorityState({ ...a, status: 'REVOKED' }, '2026-06-01')).toBe('REVOKED');
        expect(napAuthorityState({ ...a, status: 'REQUESTED' }, '2026-06-01')).toBe('REQUESTED');
        expect(daysBetween('2026-01-01', '2026-12-31')).toBe(364);
        expect(daysBetween('2024-01-01', '2024-12-31')).toBe(365);
    });

    it('ends the last day at midnight in Sofia, in winter and in summer', () => {
        const a = { status: 'ACTIVE' as const, validFrom: '2026-01-01', validTo: '2026-12-31' };
        expect(napAuthorityState(a, napToday(new Date('2026-12-31T21:59:59Z')))).toBe('ACTIVE');
        expect(napAuthorityState(a, napToday(new Date('2026-12-31T22:00:00Z')))).toBe('EXPIRED');
        const summer = { ...a, validTo: '2026-07-31' };
        expect(napAuthorityState(summer, napToday(new Date('2026-07-31T20:59:59Z')))).toBe('ACTIVE');
        expect(napAuthorityState(summer, napToday(new Date('2026-07-31T21:00:00Z')))).toBe('EXPIRED');
        // The first day starts there too, two hours before the server's own.
        expect(napAuthorityState(a, napToday(new Date('2025-12-31T22:00:00Z')))).toBe('ACTIVE');
    });

    it('names the nearest expiry reminder only while active', () => {
        const a = { status: 'ACTIVE' as const, validFrom: '2026-01-01', validTo: '2026-12-31' };
        expect(expiryRemindersDue(a, '2026-11-01')).toEqual([]);
        expect(expiryRemindersDue(a, '2026-12-01')).toEqual([30]);
        expect(expiryRemindersDue(a, '2026-12-17')).toEqual([14]);
        expect(expiryRemindersDue(a, '2026-12-28')).toEqual([7]);
        expect(expiryRemindersDue({ ...a, status: 'REVOKED' }, '2026-12-28')).toEqual([]);
        expect(expiryRemindersDue(a, '2027-01-02')).toEqual([]);
    });

    it('reads period labels per service', () => {
        expect(isFilingPeriodFor('VAT_RETURN', '2026-03')).toBe(true);
        expect(isFilingPeriodFor('VAT_RETURN', '2026')).toBe(false);
        expect(isFilingPeriodFor('VAT_RETURN', '2026-13')).toBe(false);
        expect(isFilingPeriodFor('CIT_ANNUAL_RETURN', '2026')).toBe(true);
        expect(isFilingPeriodFor('CIT_ANNUAL_RETURN', '2026-03')).toBe(false);
        expect(isFilingPeriodFor('SAF_T', null)).toBe(false);
    });
});
