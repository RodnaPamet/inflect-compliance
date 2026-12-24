/**
 * The comment usecases' own branches, read without a database: every kind of
 * item a comment sits on, a thread's replies, the Client's side of a request's
 * discussion, the write races and the notification audience.
 *
 * The integration suites (`tests/integration/comments.test.ts` and the
 * evidence-request ones) prove the rows; this file proves the decisions the
 * usecase makes about them.
 */
const mockDb = {
    control: { findFirst: jest.fn() },
    evidence: { findFirst: jest.fn() },
    finding: { findFirst: jest.fn() },
    auditChecklistItem: { findFirst: jest.fn() },
    auditEvidenceRequest: { findFirst: jest.fn() },
    auditEvidenceRequestBell: { findMany: jest.fn() },
    comment: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
        groupBy: jest.fn(),
    },
    tenantMembership: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn((_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));

const mockNotify = jest.fn();
jest.mock('@/app-layer/notifications/comment', () => ({
    createCommentNotifications: (...args: unknown[]) => mockNotify(...args),
}));

const mockAssertClientMay = jest.fn();
jest.mock('@/app-layer/policies/client-scope', () => ({
    assertClientMay: (...args: unknown[]) => mockAssertClientMay(...args),
    clientEvidenceRequestWhere: () => ({ client: 'scope' }),
    clientViewerOf: (ctx: { userId: string; client?: { level: string } }) =>
        ctx.client ? { userId: ctx.userId, level: ctx.client.level } : null,
}));

// A person's own bell for a request counts only in the audit edition (decision 168).
const mockEdition = jest.fn<Promise<string | null>, []>(async () => 'AUDIT');
jest.mock('@/lib/edition/tenant-edition', () => ({ readTenantEdition: () => mockEdition() }));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
    addClientRequestComment,
    addComment,
    commentRecipients,
    countChecklistItemThreads,
    editComment,
    listClientRequestComments,
    listComments,
    removeComment,
} from '@/app-layer/usecases/comments';
import type { PrismaTx } from '@/lib/db-context';
import { getPermissionsForRole } from '@/lib/permissions';
import { makeRequestContext } from '../helpers/make-context';

const db = mockDb as unknown as PrismaTx;

const CREATED = new Date('2026-12-01T10:00:00.000Z');

function commentRow(over: Record<string, unknown> = {}) {
    return {
        id: 'c1',
        parentId: null,
        body: 'Looks fine',
        authorUserId: 'user-1',
        editedAt: null,
        removedAt: null,
        createdAt: CREATED,
        controlId: null,
        evidenceId: null,
        findingId: null,
        auditChecklistItemId: null,
        evidenceRequestId: null,
        author: { id: 'user-1', name: 'Ana' },
        ...over,
    };
}

function requestRow(over: Record<string, unknown> = {}) {
    return {
        id: 'req-1',
        number: 7,
        status: 'OPEN',
        openedAt: CREATED,
        auditId: 'aud-1',
        audit: { deletedAt: null, status: 'IN_PROGRESS' },
        restrictClientVisibility: false,
        restrictClientDownloads: false,
        restrictClientColleagues: false,
        requesters: [{ userId: 'firm-1' }],
        requestees: [{ userId: 'client-1' }],
        ...over,
    };
}

function reasonOf(err: unknown): unknown {
    return (err as { details?: { reason?: unknown } }).details?.reason;
}

async function caught(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return err;
    }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.comment.findMany.mockResolvedValue([]);
    mockDb.comment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        commentRow({ id: 'c-new', ...data }),
    );
    mockDb.comment.updateMany.mockResolvedValue({ count: 1 });
    mockDb.auditEvidenceRequestBell.findMany.mockResolvedValue([]);
    mockDb.tenantMembership.findMany.mockResolvedValue([]);
    mockNotify.mockResolvedValue(undefined);
    mockAssertClientMay.mockResolvedValue(undefined);
});

describe('loading the item a comment is on', () => {
    const admin = () => makeRequestContext('ADMIN');

    it('refuses an evidence record that is missing, and labels one with no owner', async () => {
        mockDb.evidence.findFirst.mockResolvedValueOnce(null);
        const err = await caught(listComments(admin(), { type: 'EVIDENCE', id: 'ev-1' }));
        expect((err as { status: number }).status).toBe(404);
        expect((err as Error).message).toBe('Evidence not found');

        mockDb.evidence.findFirst.mockResolvedValueOnce({ id: 'ev-1', title: 'Backup log', ownerUserId: null });
        const out = await addComment(admin(), { targetType: 'EVIDENCE', targetId: 'ev-1', body: 'Seen' });
        expect(out.id).toBe('c-new');
        // Nobody owns it and the commenter is not told of their own comment.
        expect(mockDb.tenantMembership.findMany).not.toHaveBeenCalled();
        expect(mockNotify).toHaveBeenCalledWith(db, [], expect.objectContaining({ linkUrl: '/t/acme/evidence?ev=ev-1' }));
    });

    it('notifies an evidence record’s owner when somebody else comments', async () => {
        mockDb.evidence.findFirst.mockResolvedValueOnce({ id: 'ev-1', title: 'Backup log', ownerUserId: 'owner-1' });
        mockDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'owner-1', role: 'EDITOR', customRole: null }]);
        await addComment(admin(), { targetType: 'EVIDENCE', targetId: 'ev-1', body: 'Seen' });
        expect(mockNotify).toHaveBeenCalledWith(db, ['owner-1'], expect.objectContaining({ isReply: false }));
    });

    it('refuses a finding that is missing', async () => {
        mockDb.finding.findFirst.mockResolvedValueOnce(null);
        const err = await caught(listComments(admin(), { type: 'FINDING', id: 'f-1' }));
        expect((err as Error).message).toBe('Finding not found');
    });

    it('names a finding’s assignee and the person who raised it', async () => {
        mockDb.finding.findFirst.mockResolvedValueOnce({
            id: 'f-1',
            title: 'Gap',
            assigneeUserId: null,
            raisedByUserId: 'raiser-1',
        });
        mockDb.tenantMembership.findMany.mockResolvedValueOnce([{ userId: 'raiser-1', role: 'AUDITOR', customRole: null }]);
        await addComment(admin(), { targetType: 'FINDING', targetId: 'f-1', body: 'Noted' });
        expect(mockDb.tenantMembership.findMany.mock.calls[0][0].where.userId).toEqual({ in: ['raiser-1'] });
        expect(mockNotify).toHaveBeenCalledWith(db, ['raiser-1'], expect.objectContaining({ linkUrl: '/t/acme/findings?finding=f-1' }));
    });

    it('refuses a checklist item that is missing or whose audit was removed', async () => {
        mockDb.auditChecklistItem.findFirst.mockResolvedValueOnce(null);
        expect(((await caught(listComments(admin(), { type: 'AUDIT_CHECKLIST_ITEM', id: 'i-1' }))) as Error).message).toBe(
            'Checklist item not found',
        );
        mockDb.auditChecklistItem.findFirst.mockResolvedValueOnce({
            id: 'i-1',
            auditId: 'aud-1',
            audit: { title: 'ISO audit', deletedAt: new Date() },
        });
        expect(((await caught(listComments(admin(), { type: 'AUDIT_CHECKLIST_ITEM', id: 'i-1' }))) as Error).message).toBe(
            'Checklist item not found',
        );
    });

    it('lists a checklist item’s threads with their replies, dropping a reply whose thread is past the cap', async () => {
        mockDb.auditChecklistItem.findFirst.mockResolvedValueOnce({
            id: 'i-1',
            auditId: 'aud-1',
            audit: { title: 'ISO audit', deletedAt: null },
        });
        mockDb.comment.findMany.mockResolvedValueOnce([
            commentRow({ id: 't1', auditChecklistItemId: 'i-1' }),
            commentRow({
                id: 'r1',
                parentId: 't1',
                auditChecklistItemId: 'i-1',
                authorUserId: 'other',
                author: { id: 'other', name: null },
                editedAt: new Date('2026-12-02T00:00:00.000Z'),
            }),
            commentRow({ id: 'r2', parentId: 'gone', auditChecklistItemId: 'i-1' }),
            commentRow({ id: 't2', auditChecklistItemId: 'i-1', removedAt: new Date(), body: 'secret' }),
        ]);
        const out = await listComments(admin(), { type: 'AUDIT_CHECKLIST_ITEM', id: 'i-1' });
        expect(out.truncated).toBe(false);
        expect(out.canComment).toBe(true);
        expect(out.threads.map((t) => t.id)).toEqual(['t1', 't2']);
        expect(out.threads[0].replies).toEqual([
            expect.objectContaining({
                id: 'r1',
                editedAt: '2026-12-02T00:00:00.000Z',
                author: { id: 'other', name: null },
                canEdit: false,
                // An ADMIN moderates.
                canRemove: true,
            }),
        ]);
        expect(out.threads[1]).toEqual(expect.objectContaining({ removed: true, body: null, canEdit: false, canRemove: false }));
    });

    it('says the list was cut when one more comment than the cap comes back', async () => {
        mockDb.control.findFirst.mockResolvedValueOnce({ id: 'ctl-1', code: 'A.5.1', name: 'Policies', ownerUserId: null });
        mockDb.comment.findMany.mockResolvedValueOnce(
            Array.from({ length: 501 }, (_, i) => commentRow({ id: `c${i}`, controlId: 'ctl-1' })),
        );
        const out = await listComments(admin(), { type: 'CONTROL', id: 'ctl-1' });
        expect(out.truncated).toBe(true);
        expect(out.threads).toHaveLength(500);
    });
});

describe('the text of a comment', () => {
    it('refuses text that is empty once cleaned', async () => {
        const err = await caught(
            addComment(makeRequestContext('ADMIN'), { targetType: 'CONTROL', targetId: 'ctl-1', body: '   ' }),
        );
        expect((err as { status: number }).status).toBe(400);
        expect(reasonOf(err)).toBe('COMMENT_EMPTY');
    });

    it('refuses text over the length limit', async () => {
        const err = await caught(
            editComment(makeRequestContext('ADMIN'), 'c1', { body: 'x'.repeat(10_001) }),
        );
        expect(reasonOf(err)).toBe('COMMENT_TOO_LONG');
        expect(mockDb.comment.findFirst).not.toHaveBeenCalled();
    });
});

describe('countChecklistItemThreads', () => {
    it('reads nothing for no items or for a reader who cannot see audits', async () => {
        expect(await countChecklistItemThreads(db, makeRequestContext('ADMIN'), [])).toEqual(new Map());
        const noAudits = makeRequestContext('READER', {
            appPermissions: { ...getPermissionsForRole('READER'), audits: { ...getPermissionsForRole('READER').audits, view: false } },
        });
        expect(await countChecklistItemThreads(db, noAudits, ['i-1'])).toEqual(new Map());
        expect(mockDb.comment.groupBy).not.toHaveBeenCalled();
    });

    it('counts each item’s standing top-level comments', async () => {
        mockDb.comment.groupBy.mockResolvedValueOnce([
            { auditChecklistItemId: 'i-1', _count: { _all: 3 } },
            { auditChecklistItemId: 'i-2', _count: { _all: 1 } },
        ]);
        const out = await countChecklistItemThreads(db, makeRequestContext('ADMIN'), ['i-1', 'i-2']);
        expect(out).toEqual(new Map([['i-1', 3], ['i-2', 1]]));
        expect(mockDb.comment.groupBy.mock.calls[0][0].where).toEqual(
            expect.objectContaining({ auditChecklistItemId: { in: ['i-1', 'i-2'] }, parentId: null, removedAt: null }),
        );
    });
});

describe('addComment: replies', () => {
    const ctx = () => makeRequestContext('ADMIN');

    beforeEach(() => {
        mockDb.control.findFirst.mockResolvedValue({ id: 'ctl-1', code: 'A.5.1', name: 'Policies', ownerUserId: 'owner-1' });
    });

    it('refuses a reply to a comment that is not on the item', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce(null);
        const err = await caught(addComment(ctx(), { targetType: 'CONTROL', targetId: 'ctl-1', body: 'Hi', parentId: 'x' }));
        expect((err as Error).message).toBe('Comment not found');
        expect(mockDb.comment.create).not.toHaveBeenCalled();
    });

    it('puts a reply to a reply into the same thread, and tells the thread’s earlier commenters', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce({ id: 'r1', parentId: 't1' });
        mockDb.comment.findMany.mockResolvedValueOnce([{ authorUserId: 'user-1' }, { authorUserId: 'peer-1' }]);
        mockDb.tenantMembership.findMany.mockResolvedValueOnce([
            { userId: 'owner-1', role: 'READER', customRole: null },
            { userId: 'peer-1', role: 'EDITOR', customRole: null },
        ]);
        await addComment(ctx(), { targetType: 'CONTROL', targetId: 'ctl-1', body: 'Agreed', parentId: 'r1' });
        expect(mockDb.comment.create.mock.calls[0][0].data.parentId).toBe('t1');
        expect(mockLogEvent.mock.calls[0][2]).toEqual(expect.objectContaining({ details: 'Reply added' }));
        expect(mockNotify).toHaveBeenCalledWith(db, ['owner-1', 'peer-1'], expect.objectContaining({ isReply: true }));
    });

    it('answers a reply to a top-level comment in that comment’s thread', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce({ id: 't1', parentId: null });
        await addComment(ctx(), { targetType: 'CONTROL', targetId: 'ctl-1', body: 'Agreed', parentId: 't1' });
        expect(mockDb.comment.create.mock.calls[0][0].data.parentId).toBe('t1');
    });

    it('sends no bell without a workspace slug', async () => {
        await addComment(makeRequestContext('ADMIN', { tenantSlug: undefined }), {
            targetType: 'CONTROL',
            targetId: 'ctl-1',
            body: 'Hi',
        });
        expect(mockNotify).not.toHaveBeenCalled();
    });

    it('keeps the comment when the bell fails, and logs why', async () => {
        mockNotify.mockRejectedValueOnce(new Error('bell down'));
        const out = await addComment(ctx(), { targetType: 'CONTROL', targetId: 'ctl-1', body: 'Hi' });
        expect(out.id).toBe('c-new');
        expect(mockWarn).toHaveBeenCalledWith(
            'failed to notify comment recipients',
            expect.objectContaining({ error: 'bell down', targetType: 'CONTROL' }),
        );

        mockNotify.mockRejectedValueOnce('a string');
        await addComment(ctx(), { targetType: 'CONTROL', targetId: 'ctl-1', body: 'Hi again' });
        expect(mockWarn).toHaveBeenLastCalledWith(
            'failed to notify comment recipients',
            expect.objectContaining({ error: 'a string' }),
        );
    });
});

describe('a firm member on an evidence request', () => {
    const target = { type: 'EVIDENCE_REQUEST' as const, id: 'req-1' };

    it('reads a missing request, or one whose audit was removed, as missing', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(null);
        expect(((await caught(listComments(makeRequestContext('ADMIN'), target))) as Error).message).toBe(
            'Evidence request not found',
        );

        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(
            requestRow({ audit: { deletedAt: new Date(), status: 'IN_PROGRESS' } }),
        );
        expect(((await caught(listComments(makeRequestContext('ADMIN'), target))) as Error).message).toBe(
            'Evidence request not found',
        );
    });

    it.each([
        ['a draft', { status: 'DRAFT', openedAt: null }],
        ['a cancelled draft', { status: 'CANCELLED', openedAt: null }],
    ])('hides %s from a reader who does no fieldwork', async (_name, over) => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow(over));
        const err = await caught(listComments(makeRequestContext('READER'), target));
        expect((err as Error).message).toBe('Evidence request not found');
        expect(mockDb.comment.findMany).not.toHaveBeenCalled();
    });

    it('still shows a reader a request that was sent and then cancelled', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow({ status: 'CANCELLED' }));
        await expect(listComments(makeRequestContext('READER'), target)).resolves.toBeDefined();
    });

    it.each([
        ['a draft', { status: 'DRAFT', openedAt: null }],
        ['a cancelled draft', { status: 'CANCELLED', openedAt: null }],
    ])('tells only the requesters of %s, and nobody asked', async (_name, over) => {
        // Asked of a member who reads audits, as outside the audit edition: only the request's own state keeps them out.
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow({ ...over, requestees: [{ userId: 'asked-1' }] }));
        mockDb.tenantMembership.findMany.mockImplementationOnce(async ({ where }: { where: { userId: { in: string[] } } }) =>
            where.userId.in.map((userId) => ({ userId, role: 'AUDITOR', customRole: null })),
        );
        await addComment(makeRequestContext('ADMIN'), { targetType: 'EVIDENCE_REQUEST', targetId: 'req-1', body: 'Draft note' });
        expect(mockNotify).toHaveBeenCalledWith(
            db,
            ['firm-1'],
            expect.objectContaining({ linkUrl: '/t/acme/audits/requests/req-1?tab=discussion' }),
        );
        expect(mockNotify.mock.calls[0][2].clientUserIds ?? []).toEqual([]);
    });

    it('tells the requesters and the people asked of an open request', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow());
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { userId: 'firm-1', role: 'AUDITOR', customRole: null },
            { userId: 'client-1', role: 'CLIENT', customRole: null },
        ]);
        await addComment(makeRequestContext('ADMIN'), { targetType: 'EVIDENCE_REQUEST', targetId: 'req-1', body: 'Please add the log' });
        const [, recipients, payload] = mockNotify.mock.calls[0];
        expect([...recipients].sort()).toEqual(['client-1', 'firm-1']);
        expect(payload).toEqual(
            expect.objectContaining({ clientUserIds: ['client-1'], clientLinkUrl: '/t/acme/client/requests/req-1?tab=discussion' }),
        );
    });
});

describe('editComment and removeComment', () => {
    const ctx = () => makeRequestContext('ADMIN');

    it('refuses a comment that does not exist', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce(null);
        expect(((await caught(editComment(ctx(), 'c1', { body: 'New' }))) as Error).message).toBe('Comment not found');
    });

    it('reports a comment that is on no item', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce(commentRow());
        const err = await caught(removeComment(ctx(), 'c1'));
        expect((err as { status: number }).status).toBe(409);
        expect((err as Error).message).toBe('This comment is on no item.');
    });

    it('edits the author’s comment and returns it as stored', async () => {
        mockDb.comment.findFirst
            .mockResolvedValueOnce(commentRow({ findingId: 'f-1' }))
            .mockResolvedValueOnce(commentRow({ findingId: 'f-1', body: 'New', editedAt: CREATED }));
        const out = await editComment(ctx(), 'c1', { body: 'New' });
        expect(out.body).toBe('New');
        expect(mockLogEvent.mock.calls[0][2]).toEqual(
            expect.objectContaining({ action: 'COMMENT_EDITED', entityType: 'Finding', entityId: 'f-1' }),
        );
    });

    it('refuses an edit that lost the race to a change', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce(commentRow({ controlId: 'ctl-1' }));
        mockDb.comment.updateMany.mockResolvedValueOnce({ count: 0 });
        const err = await caught(editComment(ctx(), 'c1', { body: 'New' }));
        expect(reasonOf(err)).toBe('COMMENT_CHANGED');
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('records a moderator’s removal of somebody else’s comment', async () => {
        mockDb.comment.findFirst
            .mockResolvedValueOnce(commentRow({ evidenceRequestId: 'req-1', authorUserId: 'other' }))
            .mockResolvedValueOnce(commentRow({ evidenceRequestId: 'req-1', authorUserId: 'other', removedAt: CREATED }));
        const out = await removeComment(ctx(), 'c1');
        expect(out.removed).toBe(true);
        expect(mockLogEvent.mock.calls[0][2]).toEqual(
            expect.objectContaining({
                action: 'COMMENT_REMOVED',
                entityType: 'AuditEvidenceRequest',
                detailsJson: expect.objectContaining({ byModerator: true }),
            }),
        );
    });

    it('refuses a removal that lost the race to another removal', async () => {
        mockDb.comment.findFirst.mockResolvedValueOnce(commentRow({ controlId: 'ctl-1' }));
        mockDb.comment.updateMany.mockResolvedValueOnce({ count: 0 });
        const err = await caught(removeComment(ctx(), 'c1'));
        expect(reasonOf(err)).toBe('COMMENT_REMOVED');
    });
});

describe('a Client on a request', () => {
    const client = () =>
        makeRequestContext('CLIENT', { userId: 'client-1', client: { level: 'CONTRIBUTOR' } });

    it('reads a request it does not see as missing', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(null);
        const err = await caught(listClientRequestComments(client(), 'req-1'));
        expect((err as Error).message).toBe('Evidence request not found');
        expect(mockDb.auditEvidenceRequest.findFirst.mock.calls[0][0].where).toEqual({
            AND: [{ client: 'scope' }, { id: 'req-1' }],
        });
    });

    it('lists the thread with nothing editable, replies under their thread', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow());
        mockDb.comment.findMany.mockResolvedValueOnce([
            commentRow({ id: 't1', evidenceRequestId: 'req-1', authorUserId: 'client-1' }),
            commentRow({ id: 'r1', parentId: 't1', evidenceRequestId: 'req-1', authorUserId: 'firm-1' }),
            commentRow({ id: 'r2', parentId: 'elsewhere', evidenceRequestId: 'req-1' }),
        ]);
        const out = await listClientRequestComments(client(), 'req-1');
        expect(mockAssertClientMay).toHaveBeenCalledWith(
            expect.anything(),
            'req-1',
            expect.objectContaining({ status: 'OPEN', requesteeIds: ['client-1'], auditReadOnly: false }),
            'READ',
        );
        expect(out.canComment).toBe(true);
        expect(out.threads).toHaveLength(1);
        expect(out.threads[0]).toEqual(expect.objectContaining({ canEdit: false, canRemove: false }));
        expect(out.threads[0].replies.map((r) => r.id)).toEqual(['r1']);
    });

    it('says a Client not asked of the request may not comment, and nobody without a client grant may', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow({ requestees: [{ userId: 'someone' }] }));
        const manager = makeRequestContext('CLIENT', { userId: 'client-1', client: { level: 'MANAGER' } });
        expect((await listClientRequestComments(manager, 'req-1')).canComment).toBe(false);

        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow());
        const noGrant = makeRequestContext('CLIENT', { userId: 'client-1' });
        const out = await listClientRequestComments(noGrant, 'req-1');
        expect(out.canComment).toBe(false);
        expect(out.truncated).toBe(false);
    });

    it('says the list was cut past the cap', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow());
        mockDb.comment.findMany.mockResolvedValueOnce(
            Array.from({ length: 501 }, (_, i) => commentRow({ id: `c${i}`, evidenceRequestId: 'req-1' })),
        );
        expect((await listClientRequestComments(client(), 'req-1')).truncated).toBe(true);
    });

    it('refuses a reply to a comment not on the request', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(requestRow());
        mockDb.comment.findFirst.mockResolvedValueOnce(null);
        const err = await caught(addClientRequestComment(client(), 'req-1', { body: 'Here', parentId: 'nope' }));
        expect((err as Error).message).toBe('Comment not found');
    });

    it('replies in a thread, tells the firm, and links the Client to its own page', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(
            requestRow({ requestees: [{ userId: 'client-1' }, { userId: 'client-2' }] }),
        );
        mockDb.comment.findFirst.mockResolvedValueOnce({ id: 'r1', parentId: 't1' });
        mockDb.comment.findMany.mockResolvedValueOnce([{ authorUserId: 'firm-1' }]);
        mockDb.tenantMembership.findMany.mockResolvedValueOnce([
            { userId: 'firm-1', role: 'AUDITOR', customRole: null },
            { userId: 'client-2', role: 'CLIENT', customRole: null },
        ]);
        const out = await addClientRequestComment(client(), 'req-1', { body: 'Attached', parentId: 'r1' });
        expect(out).toEqual(expect.objectContaining({ canEdit: false, canRemove: false }));
        expect(mockDb.comment.create.mock.calls[0][0].data).toEqual(
            expect.objectContaining({ evidenceRequestId: 'req-1', parentId: 't1', authorUserId: 'client-1' }),
        );
        expect(mockLogEvent.mock.calls[0][2]).toEqual(
            expect.objectContaining({ details: 'Reply added', detailsJson: expect.objectContaining({ by: 'client' }) }),
        );
        expect(mockNotify).toHaveBeenCalledWith(
            db,
            ['client-2', 'firm-1'],
            expect.objectContaining({
                isReply: true,
                clientLinkUrl: '/t/acme/client/requests/req-1?tab=discussion',
                clientUserIds: ['client-1', 'client-2'],
            }),
        );
    });

    it('posts a top-level comment on a returned request', async () => {
        mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(
            requestRow({ status: 'RETURNED', audit: { status: 'COMPLETED' } }),
        );
        await addClientRequestComment(client(), 'req-1', { body: 'Fixed' });
        expect(mockAssertClientMay.mock.calls[0][2]).toEqual(expect.objectContaining({ auditReadOnly: true }));
        expect(mockLogEvent.mock.calls[0][2]).toEqual(expect.objectContaining({ details: 'Comment added' }));
    });
});

describe('commentRecipients', () => {
    const ctx = () => makeRequestContext('ADMIN');

    it('defaults to no Client audience and admits a custom role by its own keys', async () => {
        mockDb.tenantMembership.findMany.mockResolvedValueOnce([
            {
                userId: 'custom-yes',
                role: 'READER',
                customRole: { baseRole: 'EDITOR', permissionsJson: {} },
            },
            {
                userId: 'custom-no',
                role: 'EDITOR',
                customRole: { baseRole: 'READER', permissionsJson: { controls: { view: false } } },
            },
            // A Client is never told about anything but a request asked of it.
            { userId: 'client-x', role: 'CLIENT', customRole: null },
        ]);
        const out = await commentRecipients(db, ctx(), { type: 'CONTROL', id: 'ctl-1' }, ['custom-yes', 'custom-no', 'client-x'], null);
        expect(out).toEqual(['custom-yes']);
    });

    it('drops the people whose bell is off for the request, keeping a Client asked', async () => {
        mockDb.auditEvidenceRequestBell.findMany.mockResolvedValueOnce([
            { requestId: 'req-1', userId: 'firm-off', bellOn: false },
            { requestId: 'req-1', userId: 'client-1', bellOn: false },
        ]);
        mockDb.tenantMembership.findMany
            // The bell reader's own membership read.
            .mockResolvedValueOnce([
                { userId: 'firm-off', role: 'AUDITOR', customRole: null },
                { userId: 'client-1', role: 'AUDITOR', customRole: null },
            ])
            .mockResolvedValueOnce([{ userId: 'client-1', role: 'CLIENT', customRole: null }]);
        const out = await commentRecipients(
            db,
            ctx(),
            { type: 'EVIDENCE_REQUEST', id: 'req-1' },
            ['firm-off'],
            null,
            ['client-1'],
        );
        expect(out).toEqual(['client-1']);
        // Nobody switched the bell on, so the request's status is not read.
        expect(mockDb.auditEvidenceRequest.findFirst).not.toHaveBeenCalled();
    });

    it('outside the audit edition no stored bell choice counts', async () => {
        mockEdition.mockResolvedValueOnce(null);
        mockDb.auditEvidenceRequestBell.findMany.mockResolvedValueOnce([
            { requestId: 'req-1', userId: 'owner', bellOn: false },
            { requestId: 'req-1', userId: 'watcher', bellOn: true },
        ]);
        mockDb.tenantMembership.findMany.mockImplementation(async ({ where }: { where: { userId: { in: string[] } } }) =>
            where.userId.in.map((userId) => ({ userId, role: 'AUDITOR', customRole: null })),
        );
        const out = await commentRecipients(db, ctx(), { type: 'EVIDENCE_REQUEST', id: 'req-1' }, ['owner'], null);
        expect(out).toEqual(['owner']);
    });

    it('adds the people whose bell is on, but not on a request never sent', async () => {
        mockDb.auditEvidenceRequestBell.findMany.mockResolvedValue([{ requestId: 'req-1', userId: 'watcher', bellOn: true }]);
        // Whoever is asked about is an auditor, so only the request's own state can leave the watcher out.
        mockDb.tenantMembership.findMany.mockImplementation(async ({ where }: { where: { userId: { in: string[] } } }) =>
            where.userId.in.map((userId) => ({ userId, role: 'AUDITOR', customRole: null })),
        );
        const heardOn = (request: { status: string; openedAt: Date | null } | null) => {
            mockDb.auditEvidenceRequest.findFirst.mockResolvedValueOnce(request);
            return commentRecipients(db, ctx(), { type: 'EVIDENCE_REQUEST', id: 'req-1' }, [], null);
        };

        expect(await heardOn({ status: 'OPEN', openedAt: CREATED })).toEqual(['watcher']);
        expect(await heardOn({ status: 'CANCELLED', openedAt: CREATED })).toEqual(['watcher']);
        expect(await heardOn({ status: 'DRAFT', openedAt: null })).toEqual([]);
        expect(await heardOn({ status: 'CANCELLED', openedAt: null })).toEqual([]);
        expect(await heardOn(null)).toEqual([]);
    });
});
