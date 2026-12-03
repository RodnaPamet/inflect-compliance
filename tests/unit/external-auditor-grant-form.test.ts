/**
 * #6044 (auditor step 15b) — the pane's grant form rules, which keep the page
 * from offering a body the server refuses.
 */
import {
    expiresAtOf,
    expiryDayFrom,
    formFromGrant,
    formFromTemplate,
    fullAreaMatrix,
    grantBody,
    grantFormProblem,
    lastExpiryDay,
    setDownload,
    setView,
} from '@/app/t/[tenantSlug]/(app)/admin/external-auditors/grant-form';
import { EXTERNAL_AUDIT_AREAS } from '@/lib/external-audit/areas';

const NOW = new Date('2026-12-03T15:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

describe('the area matrix', () => {
    it('lists every area, and download only where it is allowed', () => {
        const m = fullAreaMatrix([
            { area: 'CONTROLS', canView: true, canDownload: true },
            { area: 'EVIDENCE', canView: true, canDownload: true },
        ]);
        expect(m.map((a) => a.area)).toEqual([...EXTERNAL_AUDIT_AREAS]);
        expect(m.find((a) => a.area === 'CONTROLS')).toEqual({ area: 'CONTROLS', canView: true, canDownload: false });
        expect(m.find((a) => a.area === 'EVIDENCE')).toEqual({ area: 'EVIDENCE', canView: true, canDownload: true });
    });

    it('takes the download away with the view, and gives none without it', () => {
        let m = fullAreaMatrix([{ area: 'EVIDENCE', canView: true, canDownload: true }]);
        m = setView(m, 'EVIDENCE', false);
        expect(m.find((a) => a.area === 'EVIDENCE')).toMatchObject({ canView: false, canDownload: false });
        m = setDownload(m, 'EVIDENCE', true);
        expect(m.find((a) => a.area === 'EVIDENCE')!.canDownload).toBe(false);
        m = setDownload(setView(m, 'POLICIES', true), 'POLICIES', true);
        expect(m.find((a) => a.area === 'POLICIES')!.canDownload).toBe(false);
    });
});

describe('the expiry', () => {
    it('ends at the end of the chosen UTC day', () => {
        expect(expiresAtOf(new Date('2027-01-31T00:00:00.000Z'))).toBe('2027-01-31T23:59:59.999Z');
    });

    it('never offers a day the server would refuse as more than 365 days out', () => {
        expect(new Date(expiresAtOf(lastExpiryDay(NOW))).getTime()).toBeLessThanOrEqual(NOW.getTime() + 365 * DAY_MS);
        expect(expiryDayFrom(NOW, 365).getTime()).toBe(lastExpiryDay(NOW).getTime());
    });
});

describe('what keeps the form from being sent', () => {
    const base = formFromTemplate({ scopeMode: 'WORKSPACE', expiryDays: 30, areas: [{ area: 'RISKS', canView: true, canDownload: false }] }, NOW);

    it('sends a complete form', () => {
        expect(grantFormProblem(base, NOW)).toBeNull();
    });

    it.each([
        ['NO_AREA', { areas: fullAreaMatrix([]) }],
        ['NO_CYCLE', { scopeMode: 'CYCLES' as const, cycleIds: [] }],
        ['NO_EXPIRY', { expiresOn: null }],
        ['EXPIRY_OUT_OF_RANGE', { expiresOn: new Date('2026-12-02T00:00:00.000Z') }],
        ['EXPIRY_OUT_OF_RANGE', { expiresOn: new Date(lastExpiryDay(NOW).getTime() + DAY_MS) }],
    ])('%s', (problem, over) => {
        expect(grantFormProblem({ ...base, ...over }, NOW)).toBe(problem);
    });
});

describe('the request body', () => {
    it('carries the viewed areas, and cycles only for a cycle-limited grant', () => {
        const value = { ...formFromTemplate({ scopeMode: 'WORKSPACE', expiryDays: 30, areas: [] }, NOW), cycleIds: ['c-1'] };
        const withAreas = { ...value, areas: setView(value.areas, 'FINDINGS', true) };
        expect(grantBody(withAreas)).toMatchObject({
            areas: [{ area: 'FINDINGS', canView: true, canDownload: false }],
            scopeMode: 'WORKSPACE',
            cycleIds: [],
        });
        expect(grantBody({ ...withAreas, scopeMode: 'CYCLES', cycleIds: ['c-1', 'c-1'] }).cycleIds).toEqual(['c-1']);
    });

    it('leaves out a cycle that is no longer offered when changing a grant', () => {
        const value = formFromGrant(
            { scopeMode: 'CYCLES', areas: [], cycles: [{ id: 'c-live' }, { id: 'c-closed' }], expiresAt: '2027-01-31T23:59:59.999Z' },
            new Set(['c-live']),
        );
        expect(value.cycleIds).toEqual(['c-live']);
        expect(value.expiresOn?.toISOString()).toBe('2027-01-31T00:00:00.000Z');
    });
});
