/**
 * A Client's evidence-request rules (Infleqt Audit 2b, #6232; owner decisions
 * 8, 19 and 44-47).
 *
 * The matrix is checked against an ORACLE written here from the decisions'
 * own words, not from the module, over every level × status × asked-or-not ×
 * audit-open-or-not × action. A rule changed in the module and not in the
 * decisions fails a cell.
 */
import {
    CLIENT_ACTIONS,
    CLIENT_LEVELS,
    CLIENT_REASSIGN_REFUSAL,
    CLIENT_REFUSAL,
    CLIENT_VISIBLE_STATUSES,
    clientMayRead,
    clientOfferedActions,
    clientReassignRefusal,
    clientRefusal,
    type ClientAction,
    type ClientLevel,
    type ClientRefusal,
} from '@/lib/client/scope-rules';
import { EVIDENCE_REQUEST_STATUSES, type EvidenceRequestStatus } from '@/lib/audit-evidence-requests/rules';

const ME = 'client-me';

/** The decisions, restated. */
function oracle(level: ClientLevel, status: EvidenceRequestStatus, asked: boolean, readOnly: boolean, action: ClientAction): ClientRefusal | null {
    // 44: a Client sees requests from Open onward, never a draft or a cancelled one.
    const outWithCompany = status === 'OPEN' || status === 'SUBMITTED' || status === 'RETURNED' || status === 'ACCEPTED';
    // 8: a manager sees all of the company's; a contributor only those asked of it.
    const sees = outWithCompany && (level === 'MANAGER' || asked);
    if (!sees) return CLIENT_REFUSAL.NOT_VISIBLE;
    if (action === 'READ') return null;
    if (action === 'REASSIGN') {
        // 8: the manager reassigns, while the company is answering.
        if (level !== 'MANAGER') return CLIENT_REFUSAL.NOT_A_MANAGER;
        if (readOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
        return status === 'OPEN' || status === 'RETURNED' ? null : CLIENT_REFUSAL.WRONG_STATUS;
    }
    // 45 and 46: linking, submitting and commenting are for the person it is asked of, at either level.
    if (!asked) return CLIENT_REFUSAL.NOT_ASKED;
    if (readOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
    if (action === 'LINK' || action === 'SUBMIT') {
        return status === 'OPEN' || status === 'RETURNED' ? null : CLIENT_REFUSAL.WRONG_STATUS;
    }
    return null; // COMMENT: any status the Client sees
}

describe('the rules match the decisions, cell by cell', () => {
    const cells: Array<[ClientLevel, EvidenceRequestStatus, boolean, boolean, ClientAction]> = [];
    for (const level of CLIENT_LEVELS)
        for (const status of EVIDENCE_REQUEST_STATUSES)
            for (const asked of [true, false])
                for (const readOnly of [false, true])
                    for (const action of CLIENT_ACTIONS) cells.push([level, status, asked, readOnly, action]);

    it('covers the whole space', () => {
        expect(cells).toHaveLength(2 * 6 * 2 * 2 * 5);
    });

    it.each(cells)('%s · %s · asked=%s · readOnly=%s · %s', (level, status, asked, readOnly, action) => {
        const facts = { status, requesteeIds: asked ? [ME, 'other'] : ['other'], auditReadOnly: readOnly };
        expect(clientRefusal({ userId: ME, level }, facts, action)).toBe(oracle(level, status, asked, readOnly, action));
    });
});

describe('reading', () => {
    it('a draft and a cancelled request are nobody\'s on the client side, a manager\'s included', () => {
        for (const status of ['DRAFT', 'CANCELLED'] as const) {
            expect(clientMayRead({ userId: ME, level: 'MANAGER' }, { status, requesteeIds: [ME], auditReadOnly: false })).toBe(false);
        }
    });

    it('the visible statuses are exactly Open onward', () => {
        expect([...CLIENT_VISIBLE_STATUSES].sort()).toEqual(['ACCEPTED', 'OPEN', 'RETURNED', 'SUBMITTED']);
    });

    it('a level this build does not know reads nothing', () => {
        expect(
            clientMayRead({ userId: ME, level: 'OBSERVER' as ClientLevel }, { status: 'OPEN', requesteeIds: [ME], auditReadOnly: false }),
        ).toBe(false);
    });
});

describe('what a page offers', () => {
    it('a manager on a request not asked of them is offered reassignment and nothing else (decision 46)', () => {
        expect(
            clientOfferedActions({ userId: ME, level: 'MANAGER' }, { status: 'OPEN', requesteeIds: ['other'], auditReadOnly: false }),
        ).toEqual({ LINK: false, SUBMIT: false, COMMENT: false, REASSIGN: true });
    });

    it('a contributor asked of an open request may link, submit and comment, never reassign', () => {
        expect(
            clientOfferedActions({ userId: ME, level: 'CONTRIBUTOR' }, { status: 'OPEN', requesteeIds: [ME], auditReadOnly: false }),
        ).toEqual({ LINK: true, SUBMIT: true, COMMENT: true, REASSIGN: false });
    });
});

describe('adding colleagues only adds (decision 47)', () => {
    const clients = new Set(['a', 'b', 'c', 'd', 'e', 'f']);

    it('admits a new active Client of the workspace', () => {
        expect(clientReassignRefusal(['a'], ['b'], clients)).toBeNull();
    });

    it('a manager may add themselves, which is how they come to act on it', () => {
        expect(clientReassignRefusal(['a'], ['me'], new Set([...clients, 'me']))).toBeNull();
    });

    it('naming only people already on it adds nothing, and is refused rather than a silent no-op', () => {
        expect(clientReassignRefusal(['a', 'b'], ['a', 'b', 'a'], clients)).toBe(CLIENT_REASSIGN_REFUSAL.NOTHING_ADDED);
        expect(clientReassignRefusal(['a'], [], clients)).toBe(CLIENT_REASSIGN_REFUSAL.NOTHING_ADDED);
    });

    it('somebody who is not an active Client of this workspace (an auditor, an outsider) is refused', () => {
        expect(clientReassignRefusal(['a'], ['auditor-1'], clients)).toBe(CLIENT_REASSIGN_REFUSAL.NOT_A_COLLEAGUE);
    });

    it('a request still names at most five people to answer it, counting those already on it', () => {
        expect(clientReassignRefusal(['a', 'b', 'c', 'd'], ['e'], clients)).toBeNull();
        expect(clientReassignRefusal(['a', 'b', 'c', 'd'], ['e', 'f'], clients)).toBe(CLIENT_REASSIGN_REFUSAL.TOO_MANY);
        // An auditor-added requestee counts too: the cap is the request's.
        expect(clientReassignRefusal(['staff-1', 'a', 'b', 'c', 'd'], ['e'], clients)).toBe(CLIENT_REASSIGN_REFUSAL.TOO_MANY);
    });
});
