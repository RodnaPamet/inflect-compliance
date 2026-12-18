/**
 * A Client's evidence-request rules (Infleqt Audit 2b, #6232; owner decisions
 * 8, 19 and 44-47; 3b, #6237: decisions 63 and 64; 4Ul, #6455: decisions
 * 148-150).
 *
 * The matrix is checked against an ORACLE written here from the decisions'
 * own words, not from the module, over every level × status × asked-or-not ×
 * audit-open-or-not × the firm's restrictions × action. A rule changed in the
 * module and not in the decisions fails a cell.
 */
import {
    CLIENT_ACTIONS,
    CLIENT_ITEM_REFUSAL,
    CLIENT_LEVELS,
    CLIENT_REASSIGN_REFUSAL,
    CLIENT_REFUSAL,
    CLIENT_VISIBLE_STATUSES,
    clientItemDownloadRefusal,
    clientItemRemovalRefusal,
    clientMayRead,
    clientOfferedActions,
    clientReassignRefusal,
    clientRefusal,
    type ClientAction,
    type ClientLevel,
    type ClientRefusal,
} from '@/lib/client/scope-rules';
import { EVIDENCE_REQUEST_STATUSES, type EvidenceRequestStatus } from '@/lib/audit-evidence-requests/rules';
import { NO_RESTRICTIONS, type RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';

const ME = 'client-me';

/** The decisions, restated. */
function oracle(
    level: ClientLevel,
    status: EvidenceRequestStatus,
    asked: boolean,
    readOnly: boolean,
    action: ClientAction,
    restricted: RequestRestrictions = NO_RESTRICTIONS,
): ClientRefusal | null {
    // 44: a Client sees requests from Open onward, never a draft or a cancelled one.
    const outWithCompany = status === 'OPEN' || status === 'SUBMITTED' || status === 'RETURNED' || status === 'ACCEPTED';
    // 8: a manager sees all of the company's; a contributor only those asked of it.
    // 148: unless the firm kept the request to the people asked.
    const sees = outWithCompany && (asked || (level === 'MANAGER' && !restricted.visibility));
    if (!sees) return CLIENT_REFUSAL.NOT_VISIBLE;
    if (action === 'READ') return null;
    if (action === 'REASSIGN') {
        // 8: the manager reassigns, while the company is answering.
        if (level !== 'MANAGER') return CLIENT_REFUSAL.NOT_A_MANAGER;
        // 150: not on a request the firm keeps to itself to change.
        if (restricted.colleagues) return CLIENT_REFUSAL.COLLEAGUES_LOCKED;
        if (readOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
        return status === 'OPEN' || status === 'RETURNED' ? null : CLIENT_REFUSAL.WRONG_STATUS;
    }
    if (action === 'RECALL') {
        // 63: anybody it is asked of, or a manager, while it is submitted and undecided.
        if (level !== 'MANAGER' && !asked) return CLIENT_REFUSAL.NOT_ASKED;
        if (readOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
        return status === 'SUBMITTED' ? null : CLIENT_REFUSAL.WRONG_STATUS;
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
    const RESTRICTION_SETS: RequestRestrictions[] = [];
    for (const visibility of [false, true])
        for (const downloads of [false, true])
            for (const colleagues of [false, true]) RESTRICTION_SETS.push({ visibility, downloads, colleagues });
    const cells: Array<[ClientLevel, EvidenceRequestStatus, boolean, boolean, string, ClientAction]> = [];
    for (const level of CLIENT_LEVELS)
        for (const status of EVIDENCE_REQUEST_STATUSES)
            for (const asked of [true, false])
                for (const readOnly of [false, true])
                    for (const r of RESTRICTION_SETS)
                        for (const action of CLIENT_ACTIONS) cells.push([level, status, asked, readOnly, JSON.stringify(r), action]);

    it('covers the whole space', () => {
        expect(cells).toHaveLength(2 * 6 * 2 * 2 * 8 * 6);
    });

    it.each(cells)('%s · %s · asked=%s · readOnly=%s · %s · %s', (level, status, asked, readOnly, restricted, action) => {
        const restrictions = JSON.parse(restricted) as RequestRestrictions;
        const facts = { status, requesteeIds: asked ? [ME, 'other'] : ['other'], auditReadOnly: readOnly, restrictions };
        expect(clientRefusal({ userId: ME, level }, facts, action)).toBe(
            oracle(level, status, asked, readOnly, action, restrictions),
        );
    });
});

describe('reading', () => {
    it('a draft and a cancelled request are nobody\'s on the client side, a manager\'s included', () => {
        for (const status of ['DRAFT', 'CANCELLED'] as const) {
            expect(clientMayRead({ userId: ME, level: 'MANAGER' }, { status, requesteeIds: [ME], auditReadOnly: false, restrictions: NO_RESTRICTIONS })).toBe(false);
        }
    });

    it('the visible statuses are exactly Open onward', () => {
        expect([...CLIENT_VISIBLE_STATUSES].sort()).toEqual(['ACCEPTED', 'OPEN', 'RETURNED', 'SUBMITTED']);
    });

    it('a level this build does not know reads nothing', () => {
        expect(
            clientMayRead({ userId: ME, level: 'OBSERVER' as ClientLevel }, { status: 'OPEN', requesteeIds: [ME], auditReadOnly: false, restrictions: NO_RESTRICTIONS }),
        ).toBe(false);
    });
});

describe('what a page offers', () => {
    it('a manager on a request not asked of them is offered reassignment and nothing else (decision 46)', () => {
        expect(
            clientOfferedActions({ userId: ME, level: 'MANAGER' }, { status: 'OPEN', requesteeIds: ['other'], auditReadOnly: false, restrictions: NO_RESTRICTIONS }),
        ).toEqual({ LINK: false, SUBMIT: false, COMMENT: false, REASSIGN: true, RECALL: false });
    });

    it('a contributor asked of an open request may link, submit and comment, never reassign', () => {
        expect(
            clientOfferedActions({ userId: ME, level: 'CONTRIBUTOR' }, { status: 'OPEN', requesteeIds: [ME], auditReadOnly: false, restrictions: NO_RESTRICTIONS }),
        ).toEqual({ LINK: true, SUBMIT: true, COMMENT: true, REASSIGN: false, RECALL: false });
    });

    it('a submitted request offers recall to the person asked and to a manager, and nothing else changes it', () => {
        const submitted = { status: 'SUBMITTED' as const, requesteeIds: [ME], auditReadOnly: false, restrictions: NO_RESTRICTIONS };
        expect(clientOfferedActions({ userId: ME, level: 'CONTRIBUTOR' }, submitted)).toEqual({
            LINK: false,
            SUBMIT: false,
            COMMENT: true,
            REASSIGN: false,
            RECALL: true,
        });
        expect(
            clientOfferedActions({ userId: ME, level: 'MANAGER' }, { ...submitted, requesteeIds: ['other'] }).RECALL,
        ).toBe(true);
    });
});

describe('removing an item (decision 64)', () => {
    const open = { status: 'OPEN' as const, requesteeIds: [ME, 'colleague'], auditReadOnly: false, restrictions: NO_RESTRICTIONS };
    const mine = { addedByUserId: ME, promoted: false };

    it('the person who added it removes it while the request is Open or Returned', () => {
        expect(clientItemRemovalRefusal({ userId: ME, level: 'CONTRIBUTOR' }, open, mine)).toBeNull();
        expect(clientItemRemovalRefusal({ userId: ME, level: 'CONTRIBUTOR' }, { ...open, status: 'RETURNED' }, mine)).toBeNull();
    });

    it('nobody else does, a manager included', () => {
        const theirs = { addedByUserId: 'colleague', promoted: false };
        expect(clientItemRemovalRefusal({ userId: ME, level: 'MANAGER' }, open, theirs)).toBe(CLIENT_ITEM_REFUSAL.NOT_YOURS);
    });

    it('not once it was submitted, decided or put into the register', () => {
        for (const status of ['SUBMITTED', 'ACCEPTED'] as const) {
            expect(clientItemRemovalRefusal({ userId: ME, level: 'CONTRIBUTOR' }, { ...open, status }, mine)).toBe(
                CLIENT_REFUSAL.WRONG_STATUS,
            );
        }
        expect(
            clientItemRemovalRefusal({ userId: ME, level: 'CONTRIBUTOR' }, { ...open, status: 'RETURNED' }, { ...mine, promoted: true }),
        ).toBe(CLIENT_ITEM_REFUSAL.PROMOTED);
    });

    it('a person no longer asked of the request removes nothing, even what they added', () => {
        expect(
            clientItemRemovalRefusal({ userId: ME, level: 'CONTRIBUTOR' }, { ...open, requesteeIds: ['colleague'] }, mine),
        ).toBe(CLIENT_REFUSAL.NOT_VISIBLE);
        expect(
            clientItemRemovalRefusal({ userId: ME, level: 'MANAGER' }, { ...open, requesteeIds: ['colleague'] }, mine),
        ).toBe(CLIENT_REFUSAL.NOT_ASKED);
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

describe("the firm's restrictions (4Ul, decisions 148-150)", () => {
    const open = (requesteeIds: string[], restrictions: Partial<RequestRestrictions>) => ({
        status: 'OPEN' as const,
        requesteeIds,
        auditReadOnly: false,
        restrictions: { ...NO_RESTRICTIONS, ...restrictions },
    });

    it('kept to the people asked, a manager not asked does not see it; one asked still does', () => {
        expect(clientMayRead({ userId: ME, level: 'MANAGER' }, open(['other'], { visibility: true }))).toBe(false);
        expect(clientMayRead({ userId: ME, level: 'MANAGER' }, open([ME], { visibility: true }))).toBe(true);
        expect(clientMayRead({ userId: ME, level: 'CONTRIBUTOR' }, open([ME], { visibility: true }))).toBe(true);
    });

    it('a manager is never offered Add colleagues on a request the firm keeps to itself to change', () => {
        expect(clientOfferedActions({ userId: ME, level: 'MANAGER' }, open([ME], { colleagues: true })).REASSIGN).toBe(false);
        expect(clientRefusal({ userId: ME, level: 'MANAGER' }, open([ME], { colleagues: true }), 'REASSIGN')).toBe(
            CLIENT_REFUSAL.COLLEAGUES_LOCKED,
        );
    });

    it('a colleague\'s upload is not downloadable while the files are kept to their uploaders; your own always is', () => {
        const viewer = { userId: ME, level: 'MANAGER' as const };
        expect(clientItemDownloadRefusal(viewer, open([ME], { downloads: true }), { addedByUserId: 'colleague' })).toBe(
            CLIENT_ITEM_REFUSAL.DOWNLOAD_RESTRICTED,
        );
        expect(clientItemDownloadRefusal(viewer, open([ME], { downloads: true }), { addedByUserId: ME })).toBeNull();
        expect(clientItemDownloadRefusal(viewer, open([ME], {}), { addedByUserId: 'colleague' })).toBeNull();
    });

    it('a download is refused as missing first when the request is not seen at all', () => {
        expect(
            clientItemDownloadRefusal({ userId: ME, level: 'MANAGER' }, open(['other'], { visibility: true }), { addedByUserId: ME }),
        ).toBe(CLIENT_REFUSAL.NOT_VISIBLE);
    });

    it('an unreadable restriction fails closed: an absent switch reads as on for downloads and colleagues', () => {
        const unknown = { status: 'OPEN' as const, requesteeIds: [ME], auditReadOnly: false, restrictions: {} as RequestRestrictions };
        expect(clientRefusal({ userId: ME, level: 'MANAGER' }, unknown, 'REASSIGN')).toBe(CLIENT_REFUSAL.COLLEAGUES_LOCKED);
        expect(clientItemDownloadRefusal({ userId: ME, level: 'MANAGER' }, unknown, { addedByUserId: 'colleague' })).toBe(
            CLIENT_ITEM_REFUSAL.DOWNLOAD_RESTRICTED,
        );
        // And a manager not asked does not see it.
        expect(clientMayRead({ userId: ME, level: 'MANAGER' }, { ...unknown, requesteeIds: ['other'] })).toBe(false);
    });
});
