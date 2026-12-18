/**
 * The Client's scope policy (Infleqt Audit 2b, #6232): how a refusal reaches
 * the caller, which refusals are recorded, and the query it reads requests
 * through.
 */
import { strictMock } from '../helpers/strict-mock';

const appendAuditEntryOrQueue = jest.fn(async () => ({ recorded: 'chain', auditId: 'a' }));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: (...args: unknown[]) => appendAuditEntryOrQueue(...(args as [])),
    }),
);

import { makeRequestContext } from '../helpers/make-context';
import {
    assertClientMay,
    assertClientMayAddColleagues,
    assertClientMayDownloadItem,
    clientEvidenceRequestWhere,
} from '@/app-layer/policies/client-scope';
import { CLIENT_ITEM_REFUSAL, CLIENT_REASSIGN_REFUSAL, CLIENT_REFUSAL, type ClientLevel } from '@/lib/client/scope-rules';
import { NO_RESTRICTIONS, type RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';
import type { RequestContext } from '@/app-layer/types';

const clientCtx = (level: ClientLevel | null): RequestContext =>
    makeRequestContext('CLIENT', {
        tenantId: 'tenant-a',
        userId: 'me',
        ...(level ? { client: { level } } : {}),
    });

const open = (requesteeIds: string[], restrictions: Partial<RequestRestrictions> = {}) => ({
    status: 'OPEN' as const,
    requesteeIds,
    auditReadOnly: false,
    restrictions: { ...NO_RESTRICTIONS, ...restrictions },
});

beforeEach(() => appendAuditEntryOrQueue.mockClear());

describe('assertClientMay', () => {
    it('a request the Client does not see reads as missing (404), and the attempt is recorded', async () => {
        await expect(assertClientMay(clientCtx('CONTRIBUTOR'), 'req-1', open(['other']), 'READ')).rejects.toMatchObject({
            status: 404,
        });
        expect(appendAuditEntryOrQueue).toHaveBeenCalledTimes(1);
        expect(appendAuditEntryOrQueue).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'AUTHZ_DENIED',
                entity: 'AuditEvidenceRequest',
                entityId: 'req-1',
                detailsJson: expect.objectContaining({ gate: 'client_scope', reason: CLIENT_REFUSAL.NOT_VISIBLE, clientAction: 'READ' }),
            }),
        );
    });

    it('a draft reads as missing even to a manager it names', async () => {
        await expect(
            assertClientMay(clientCtx('MANAGER'), 'req-1', { status: 'DRAFT', requesteeIds: ['me'], auditReadOnly: false, restrictions: NO_RESTRICTIONS }, 'READ'),
        ).rejects.toMatchObject({ status: 404 });
    });

    it('a context with no ctx.client reads nothing, whatever its role says', async () => {
        await expect(assertClientMay(clientCtx(null), 'req-1', open(['me']), 'READ')).rejects.toMatchObject({ status: 404 });
        const owner = makeRequestContext('OWNER', { tenantId: 'tenant-a', userId: 'me' });
        await expect(assertClientMay(owner, 'req-1', open(['me']), 'READ')).rejects.toMatchObject({ status: 404 });
    });

    it('a manager acting on a request not asked of them is a 403 with the reason, recorded', async () => {
        await expect(assertClientMay(clientCtx('MANAGER'), 'req-1', open(['other']), 'SUBMIT')).rejects.toMatchObject({
            status: 403,
            details: { reason: CLIENT_REFUSAL.NOT_ASKED },
        });
        expect(appendAuditEntryOrQueue).toHaveBeenCalledTimes(1);
    });

    it('a contributor adding colleagues is a 403, recorded', async () => {
        await expect(assertClientMay(clientCtx('CONTRIBUTOR'), 'req-1', open(['me']), 'REASSIGN')).rejects.toMatchObject({
            status: 403,
            details: { reason: CLIENT_REFUSAL.NOT_A_MANAGER },
        });
        expect(appendAuditEntryOrQueue).toHaveBeenCalledTimes(1);
    });

    it('a refusal about WHEN is a 409 and writes no AUTHZ_DENIED row', async () => {
        await expect(
            assertClientMay(clientCtx('CONTRIBUTOR'), 'req-1', { status: 'SUBMITTED', requesteeIds: ['me'], auditReadOnly: false, restrictions: NO_RESTRICTIONS }, 'SUBMIT'),
        ).rejects.toMatchObject({ status: 409, details: { reason: CLIENT_REFUSAL.WRONG_STATUS } });
        await expect(
            assertClientMay(clientCtx('CONTRIBUTOR'), 'req-1', { status: 'OPEN', requesteeIds: ['me'], auditReadOnly: true, restrictions: NO_RESTRICTIONS }, 'LINK'),
        ).rejects.toMatchObject({ status: 409, details: { reason: CLIENT_REFUSAL.AUDIT_READ_ONLY } });
        expect(appendAuditEntryOrQueue).not.toHaveBeenCalled();
    });

    it('an allowed act passes and records nothing', async () => {
        await expect(assertClientMay(clientCtx('CONTRIBUTOR'), 'req-1', open(['me']), 'COMMENT')).resolves.toBeUndefined();
        expect(appendAuditEntryOrQueue).not.toHaveBeenCalled();
    });
});

describe('assertClientMayAddColleagues', () => {
    const clients = new Set(['me', 'a', 'b']);

    it('returns only the people it adds', async () => {
        await expect(assertClientMayAddColleagues(clientCtx('MANAGER'), 'req-1', open(['a']), ['a', 'b', 'b'], clients)).resolves.toEqual([
            'b',
        ]);
    });

    it('asks the act first: a contributor is refused before the people are looked at', async () => {
        await expect(
            assertClientMayAddColleagues(clientCtx('CONTRIBUTOR'), 'req-1', open(['me']), ['a'], clients),
        ).rejects.toMatchObject({ status: 403, details: { reason: CLIENT_REFUSAL.NOT_A_MANAGER } });
    });

    it('refuses somebody who is not an active Client here, with a 400', async () => {
        await expect(
            assertClientMayAddColleagues(clientCtx('MANAGER'), 'req-1', open(['a']), ['staff-1'], clients),
        ).rejects.toMatchObject({ status: 400, details: { reason: CLIENT_REASSIGN_REFUSAL.NOT_A_COLLEAGUE } });
    });
});

describe("the firm's restrictions (4Ul)", () => {
    it('adding colleagues to a request the firm keeps to itself is a recorded 403', async () => {
        await expect(
            assertClientMayAddColleagues(clientCtx('MANAGER'), 'req-1', open(['me'], { colleagues: true }), ['a'], new Set(['a'])),
        ).rejects.toMatchObject({ status: 403, details: { reason: CLIENT_REFUSAL.COLLEAGUES_LOCKED } });
        expect(appendAuditEntryOrQueue).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'AUTHZ_DENIED',
                detailsJson: expect.objectContaining({ reason: CLIENT_REFUSAL.COLLEAGUES_LOCKED, clientAction: 'REASSIGN' }),
            }),
        );
    });

    it("downloading a colleague's upload kept to its uploader is a recorded 403; your own passes", async () => {
        await expect(
            assertClientMayDownloadItem(clientCtx('MANAGER'), 'req-1', open(['me'], { downloads: true }), { addedByUserId: 'colleague' }),
        ).rejects.toMatchObject({ status: 403, details: { reason: CLIENT_ITEM_REFUSAL.DOWNLOAD_RESTRICTED } });
        expect(appendAuditEntryOrQueue).toHaveBeenCalledTimes(1);
        await expect(
            assertClientMayDownloadItem(clientCtx('CONTRIBUTOR'), 'req-1', open(['me'], { downloads: true }), { addedByUserId: 'me' }),
        ).resolves.toBeUndefined();
    });

    it('a download from a request the Client does not see reads as missing', async () => {
        await expect(
            assertClientMayDownloadItem(clientCtx('MANAGER'), 'req-1', open(['other'], { visibility: true }), { addedByUserId: 'me' }),
        ).rejects.toMatchObject({ status: 404 });
    });
});

describe('clientEvidenceRequestWhere', () => {
    it("a manager reads the company's requests that are out with it, except those kept to the people asked", () => {
        expect(clientEvidenceRequestWhere(clientCtx('MANAGER'))).toEqual({
            tenantId: 'tenant-a',
            audit: { deletedAt: null },
            status: { in: ['OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED'] },
            OR: [{ restrictClientVisibility: false }, { requestees: { some: { userId: 'me' } } }],
        });
    });

    it('a contributor reads only those asked of it', () => {
        expect(clientEvidenceRequestWhere(clientCtx('CONTRIBUTOR'))).toMatchObject({
            tenantId: 'tenant-a',
            requestees: { some: { userId: 'me' } },
        });
    });

    it('no ctx.client, or an unknown level, matches nothing (never "everything")', () => {
        expect(clientEvidenceRequestWhere(clientCtx(null))).toEqual({ id: { in: [] } });
        expect(clientEvidenceRequestWhere(clientCtx('OBSERVER' as ClientLevel))).toEqual({ id: { in: [] } });
    });
});
