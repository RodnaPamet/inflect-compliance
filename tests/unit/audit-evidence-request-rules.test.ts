/**
 * #6038 — the evidence-request status machine and who may move it
 * (`src/lib/audit-evidence-requests/rules.ts`; owner decisions 2026-12-01).
 */
import { getPermissionsForRole } from '@/lib/permissions';
import {
    EVIDENCE_REQUEST_STATUSES,
    EVIDENCE_REQUEST_TRANSITIONS,
    editRefusal,
    evidenceRequestLabel,
    linkRefusal,
    maySeeEvidenceRequest,
    NEVER_SENT_WHERE,
    neverSent,
    offeredActions,
    peopleRefusal,
    transitionRefusal,
    type EvidenceRequestFacts,
    type EvidenceRequestStatus,
    type EvidenceRequestViewer,
} from '@/lib/audit-evidence-requests/rules';

type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'AUDITOR' | 'READER' | 'AI_ADMIN';

const viewer = (role: Role, userId: string): EvidenceRequestViewer => ({
    userId,
    permissions: { canRead: true, canWrite: role === 'OWNER' || role === 'ADMIN' || role === 'EDITOR' },
    appPermissions: getPermissionsForRole(role),
});

const auditor = viewer('AUDITOR', 'aud-1');
const auditor2 = viewer('AUDITOR', 'aud-2');
const client = viewer('EDITOR', 'cli-1');
const client2 = viewer('EDITOR', 'cli-2');
const reader = viewer('READER', 'rdr-1');

const facts = (status: EvidenceRequestStatus, over: Partial<EvidenceRequestFacts> = {}): EvidenceRequestFacts => ({
    status,
    requesterIds: ['aud-1', 'aud-2'],
    requesteeIds: ['cli-1', 'cli-2'],
    submittedByUserId: status === 'SUBMITTED' || status === 'ACCEPTED' ? 'cli-1' : null,
    auditReadOnly: false,
    ...over,
});

describe('the status machine', () => {
    // Every (status, transition) pair a requester or requestee may take; anything else is WRONG_STATUS.
    const allowed: Record<string, EvidenceRequestStatus[]> = {
        OPEN: ['DRAFT'],
        SUBMIT: ['OPEN', 'RETURNED'],
        ACCEPT: ['SUBMITTED'],
        RETURN: ['SUBMITTED'],
        REOPEN: ['ACCEPTED'],
        CANCEL: ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED'],
    };

    it.each(EVIDENCE_REQUEST_TRANSITIONS)('%s is allowed from exactly its statuses', (transition) => {
        const actor = transition === 'SUBMIT' ? client : auditor2;
        for (const status of EVIDENCE_REQUEST_STATUSES) {
            const refusal = transitionRefusal(actor, facts(status), transition, 'a reason');
            if (allowed[transition].includes(status)) expect(refusal).toBeNull();
            else expect(refusal).toBe('WRONG_STATUS');
        }
    });

    it('nothing leaves ACCEPTED but a reopen, and nothing leaves CANCELLED', () => {
        expect(offeredActions(auditor2, facts('ACCEPTED')).transitions).toEqual(['REOPEN']);
        expect(offeredActions(auditor, facts('CANCELLED')).transitions).toEqual([]);
        expect(offeredActions(client, facts('CANCELLED')).transitions).toEqual([]);
    });

    it('a return and a reopen need a reason', () => {
        expect(transitionRefusal(auditor, facts('SUBMITTED'), 'RETURN', '  ')).toBe('REASON_REQUIRED');
        expect(transitionRefusal(auditor, facts('ACCEPTED'), 'REOPEN', null)).toBe('REASON_REQUIRED');
        expect(transitionRefusal(auditor, facts('SUBMITTED'), 'RETURN', 'Wrong period')).toBeNull();
    });

    it('a completed or cancelled audit refuses every move, edit and link', () => {
        const ro = facts('OPEN', { auditReadOnly: true });
        expect(transitionRefusal(client, ro, 'SUBMIT')).toBe('AUDIT_READ_ONLY');
        expect(transitionRefusal(auditor, ro, 'CANCEL')).toBe('AUDIT_READ_ONLY');
        expect(editRefusal(auditor, ro)).toBe('AUDIT_READ_ONLY');
        expect(linkRefusal(client, ro)).toBe('AUDIT_READ_ONLY');
    });
});

describe('who acts', () => {
    it('only a listed requestee holding evidence.upload submits', () => {
        expect(transitionRefusal(client2, facts('OPEN'), 'SUBMIT')).toBeNull();
        expect(transitionRefusal(viewer('EDITOR', 'cli-9'), facts('OPEN'), 'SUBMIT')).toBe('NOT_A_REQUESTEE');
        expect(transitionRefusal(auditor, facts('OPEN'), 'SUBMIT')).toBe('NOT_A_REQUESTEE');
        // Listed, but a role without evidence.upload.
        expect(transitionRefusal(viewer('READER', 'cli-1'), facts('OPEN'), 'SUBMIT')).toBe('NOT_A_REQUESTEE');
    });

    it('only a listed requester on the fieldwork floor accepts, returns, reopens, cancels and opens', () => {
        for (const t of ['ACCEPT', 'RETURN'] as const) {
            expect(transitionRefusal(auditor2, facts('SUBMITTED'), t, 'r')).toBeNull();
            expect(transitionRefusal(viewer('AUDITOR', 'aud-9'), facts('SUBMITTED'), t, 'r')).toBe('NOT_A_REQUESTER');
            expect(transitionRefusal(client2, facts('SUBMITTED'), t, 'r')).toBe('NOT_A_REQUESTER');
        }
        // Listed, but a role off the fieldwork floor.
        expect(transitionRefusal(viewer('READER', 'aud-1'), facts('DRAFT'), 'OPEN')).toBe('NOT_A_REQUESTER');
        expect(transitionRefusal(auditor, facts('DRAFT'), 'OPEN')).toBeNull();
    });

    it('nobody accepts a response they submitted', () => {
        // An auditor-side person who somehow submitted (not possible by side, but the rule stands alone).
        const f = facts('SUBMITTED', { submittedByUserId: 'aud-2' });
        expect(transitionRefusal(auditor2, f, 'ACCEPT')).toBe('ACCEPTOR_IS_SUBMITTER');
        expect(transitionRefusal(auditor, f, 'ACCEPT')).toBeNull();
    });

    it('a requester edits only a draft, open or returned request; a requestee links only while open or returned', () => {
        for (const s of EVIDENCE_REQUEST_STATUSES) {
            expect(editRefusal(auditor, facts(s)) === null).toBe(['DRAFT', 'OPEN', 'RETURNED'].includes(s));
            expect(linkRefusal(client, facts(s)) === null).toBe(['OPEN', 'RETURNED'].includes(s));
        }
        expect(editRefusal(client, facts('OPEN'))).toBe('NOT_A_REQUESTER');
        expect(linkRefusal(auditor, facts('OPEN'))).toBe('NOT_A_REQUESTEE');
    });
});

describe('seeing a request', () => {
    const OPENED = new Date('2026-12-01T09:00:00.000Z');
    const draft = { status: 'DRAFT', openedAt: null } as const;
    const cancelledDraft = { status: 'CANCELLED', openedAt: null } as const;

    it('a draft is seen only by fieldwork holders; anything sent by every audit reader', () => {
        expect(maySeeEvidenceRequest(auditor, draft)).toBe(true);
        expect(maySeeEvidenceRequest(viewer('EDITOR', 'x'), draft)).toBe(true);
        expect(maySeeEvidenceRequest(reader, draft)).toBe(false);
        expect(maySeeEvidenceRequest(viewer('AI_ADMIN', 'x'), draft)).toBe(false);
        for (const status of EVIDENCE_REQUEST_STATUSES.filter((x) => x !== 'DRAFT')) {
            expect(maySeeEvidenceRequest(reader, { status, openedAt: OPENED })).toBe(true);
        }
    });

    it('cancelling a draft does not publish it, and cancelling a sent request does not hide it', () => {
        expect(maySeeEvidenceRequest(auditor, cancelledDraft)).toBe(true);
        expect(maySeeEvidenceRequest(reader, cancelledDraft)).toBe(false);
        expect(maySeeEvidenceRequest(reader, { status: 'CANCELLED', openedAt: OPENED })).toBe(true);
        // A page holds the time as text.
        expect(maySeeEvidenceRequest(reader, { status: 'CANCELLED', openedAt: OPENED.toISOString() })).toBe(true);
    });

    it('never sent is a draft or a cancelled draft, in the rule and in the database’s where alike', () => {
        for (const status of EVIDENCE_REQUEST_STATUSES) {
            for (const openedAt of [null, OPENED]) {
                const byWhere = NEVER_SENT_WHERE.OR.some(
                    (w) => w.status === status && (!('openedAt' in w) || w.openedAt === openedAt),
                );
                expect([status, openedAt, neverSent({ status, openedAt })]).toEqual([status, openedAt, byWhere]);
            }
        }
        expect(neverSent(draft)).toBe(true);
        expect(neverSent(cancelledDraft)).toBe(true);
        expect(neverSent({ status: 'CANCELLED', openedAt: OPENED })).toBe(false);
        // Only a cancelled request is judged by whether it was opened.
        expect(neverSent({ status: 'OPEN', openedAt: null })).toBe(false);
    });

    it('a viewer without audits.view sees none', () => {
        const noView: EvidenceRequestViewer = {
            ...reader,
            appPermissions: { ...getPermissionsForRole('READER'), audits: { ...getPermissionsForRole('READER').audits, view: false } },
        };
        expect(maySeeEvidenceRequest(noView, { status: 'OPEN', openedAt: OPENED })).toBe(false);
    });
});

describe('the people on a request', () => {
    it('five a side at most, nobody on both, and at least one requestee once open', () => {
        expect(peopleRefusal(['a'], ['b'], 'OPEN')).toBeNull();
        expect(peopleRefusal(['a'], [], 'DRAFT')).toBeNull();
        expect(peopleRefusal(['a'], [], 'OPEN')).toBe('NO_REQUESTEE');
        expect(peopleRefusal(['a', 'b', 'c', 'd', 'e', 'f'], ['z'], 'DRAFT')).toBe('TOO_MANY_REQUESTERS');
        expect(peopleRefusal(['a'], ['p', 'q', 'r', 's', 't', 'u'], 'DRAFT')).toBe('TOO_MANY_REQUESTEES');
        expect(peopleRefusal(['a', 'b'], ['b'], 'DRAFT')).toBe('ON_BOTH_SIDES');
        // Duplicates count once.
        expect(peopleRefusal(['a', 'a', 'a', 'a', 'a', 'a'], ['b'], 'OPEN')).toBeNull();
    });

    it('names a request R-n', () => {
        expect(evidenceRequestLabel(7)).toBe('R-7');
    });
});
