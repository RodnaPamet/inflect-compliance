/**
 * Infleqt Audit 4Ul (#6455) — a request's restrictions on the client, the
 * firm's side (owner decision 151): who may change them and when, and how the
 * switches are read, merged and compared
 * (`src/lib/audit-evidence-requests/restrictions.ts`, `restrictionRefusal`).
 */
import { getPermissionsForRole } from '@/lib/permissions';
import {
    EVIDENCE_REQUEST_STATUSES,
    editRefusal,
    restrictionRefusal,
    type EvidenceRequestFacts,
    type EvidenceRequestStatus,
    type EvidenceRequestViewer,
} from '@/lib/audit-evidence-requests/rules';
import {
    NO_RESTRICTIONS,
    REQUEST_RESTRICTIONS,
    RESTRICTION_STATUSES,
    anyRestriction,
    changedRestrictions,
    restrictionColumns,
    restrictionsOf,
    withRestrictions,
} from '@/lib/audit-evidence-requests/restrictions';

const viewer = (role: 'AUDITOR' | 'EDITOR' | 'READER', userId: string): EvidenceRequestViewer => ({
    userId,
    permissions: { canRead: true, canWrite: role === 'EDITOR' },
    appPermissions: getPermissionsForRole(role),
});

const requester = viewer('AUDITOR', 'aud-1');
const otherAuditor = viewer('AUDITOR', 'aud-9');
const requestee = viewer('EDITOR', 'cli-1');

const facts = (status: EvidenceRequestStatus, over: Partial<EvidenceRequestFacts> = {}): EvidenceRequestFacts => ({
    status,
    requesterIds: ['aud-1'],
    requesteeIds: ['cli-1'],
    submittedByUserId: null,
    auditReadOnly: false,
    ...over,
});

describe('who changes them, and when (decision 151)', () => {
    it.each(EVIDENCE_REQUEST_STATUSES)('a requester at %s: every status before acceptance, never a withdrawn one', (status) => {
        const expected = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED'].includes(status) ? null : 'WRONG_STATUS';
        expect(restrictionRefusal(requester, facts(status))).toBe(expected);
    });

    it('is the edit rule widened to a submitted request, and nothing else', () => {
        for (const status of EVIDENCE_REQUEST_STATUSES) {
            if (status === 'SUBMITTED') continue;
            expect(restrictionRefusal(requester, facts(status))).toBe(editRefusal(requester, facts(status)));
        }
        expect(editRefusal(requester, facts('SUBMITTED'))).toBe('WRONG_STATUS');
        expect([...RESTRICTION_STATUSES].sort()).toEqual(['DRAFT', 'OPEN', 'RETURNED', 'SUBMITTED']);
    });

    it('only a requester doing fieldwork: not another auditor, not the person asked', () => {
        expect(restrictionRefusal(otherAuditor, facts('OPEN'))).toBe('NOT_A_REQUESTER');
        expect(restrictionRefusal(requestee, facts('OPEN'))).toBe('NOT_A_REQUESTER');
        // On the request but without fieldwork (a reader) is not a requester.
        expect(restrictionRefusal(viewer('READER', 'aud-1'), facts('OPEN'))).toBe('NOT_A_REQUESTER');
    });

    it("a completed or cancelled audit's requests no longer change", () => {
        expect(restrictionRefusal(requester, facts('OPEN', { auditReadOnly: true }))).toBe('AUDIT_READ_ONLY');
    });
});

describe('the switches', () => {
    it('all start off, and a missing column reads as off', () => {
        expect(NO_RESTRICTIONS).toEqual({ visibility: false, downloads: false, colleagues: false });
        expect(restrictionsOf({})).toEqual(NO_RESTRICTIONS);
        expect(anyRestriction(NO_RESTRICTIONS)).toBe(false);
    });

    it('round-trips through the columns', () => {
        const set = { visibility: true, downloads: false, colleagues: true };
        expect(restrictionsOf(restrictionColumns(set))).toEqual(set);
        expect(restrictionColumns(set)).toEqual({
            restrictClientVisibility: true,
            restrictClientDownloads: false,
            restrictClientColleagues: true,
        });
    });

    it('a switch left out keeps its value; one named is set', () => {
        const current = { visibility: true, downloads: true, colleagues: false };
        expect(withRestrictions(current, { downloads: false })).toEqual({ visibility: true, downloads: false, colleagues: false });
        expect(withRestrictions(current, undefined)).toEqual(current);
    });

    it('names the switches that changed, in the fixed order', () => {
        expect(changedRestrictions(NO_RESTRICTIONS, { visibility: true, downloads: false, colleagues: true })).toEqual([
            'visibility',
            'colleagues',
        ]);
        expect(changedRestrictions(NO_RESTRICTIONS, NO_RESTRICTIONS)).toEqual([]);
        expect(REQUEST_RESTRICTIONS).toEqual(['visibility', 'downloads', 'colleagues']);
    });
});
