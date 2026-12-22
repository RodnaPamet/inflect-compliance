/**
 * #6037 — comments on controls, evidence, findings and audit checklist items,
 * against a real database (owner decisions 2026-11-30).
 *
 * Also the `Comment` model's two-tenant isolation test
 * (`tests/guardrails/tenant-isolation-forward-lock.test.ts`): tenant B, through
 * the real usecases with its own tenant bound, can neither read, answer, edit
 * nor remove tenant A's comments.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { addComment, editComment, listComments, removeComment } from '@/app-layer/usecases/comments';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'comments-it-a';
const B = 'comments-it-b';
const EMAIL = '@comments-it.test';
const KEYS = ['auditor', 'auditor2', 'owner', 'admin', 'reader', 'outsider'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let controlId = '';
let evidenceId = '';
let findingId = '';
let checklistItemId = '';
let controlB = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.comment.deleteMany({ where: { tenantId: t, parentId: { not: null } } });
        await prisma.comment.deleteMany({ where: { tenantId: t } });
        await prisma.finding.deleteMany({ where: { tenantId: t } });
        await prisma.evidence.deleteMany({ where: { tenantId: t } });
        await prisma.control.deleteMany({ where: { tenantId: t } });
        await prisma.auditChecklistItem.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    // By hash: the stored address is ciphertext, so a match on its text removes nobody.
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function person(key: string, tenantId: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    people[key] = user.id;
    ctx[key] = makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: user.id });
}

beforeAll(async () => {
    await clear();
    for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await person('auditor', A, Role.AUDITOR);
    await person('auditor2', A, Role.AUDITOR);
    await person('owner', A, Role.EDITOR);
    await person('admin', A, Role.ADMIN);
    await person('reader', A, Role.READER);
    await person('outsider', B, Role.ADMIN);

    controlId = (await prisma.control.create({ data: { tenantId: A, name: 'Leaver access', code: 'AC-7', ownerUserId: people.owner } })).id;
    evidenceId = (await prisma.evidence.create({ data: { tenantId: A, title: 'Q3 leaver report', type: 'TEXT', ownerUserId: people.owner } as never })).id;
    findingId = (
        await prisma.finding.create({
            data: {
                tenantId: A,
                title: 'Leavers keep VPN',
                description: 'x',
                severity: 'HIGH',
                type: 'NONCONFORMITY',
                assigneeUserId: people.owner,
                raisedByUserId: people.auditor2,
            } as never,
        })
    ).id;
    const audit = await prisma.audit.create({ data: { tenantId: A, title: 'Q3 access audit' } });
    checklistItemId = (await prisma.auditChecklistItem.create({ data: { tenantId: A, auditId: audit.id, prompt: 'Leavers removed?' } })).id;
    controlB = (await prisma.control.create({ data: { tenantId: B, name: 'B control', code: 'B-1' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const notificationsOf = (userId: string) =>
    prisma.notification.findMany({ where: { tenantId: A, userId, type: 'COMMENT_ADDED' }, orderBy: { createdAt: 'asc' } });

describe('comments', () => {
    it('an Auditor comments on evidence; its owner is told, and nothing records the text', async () => {
        const body = 'Two leavers missing from the export — can you re-run it?';
        const c = await addComment(ctx.auditor, { targetType: 'EVIDENCE', targetId: evidenceId, body });
        expect(c).toMatchObject({ body, parentId: null, removed: false, canEdit: true, canRemove: true });

        const bells = await notificationsOf(people.owner);
        expect(bells).toHaveLength(1);
        expect(bells[0]).toMatchObject({ title: 'New comment', message: '"Q3 leaver report": new comment', linkUrl: `/t/${A}/evidence?ev=${evidenceId}` });
        // The commenter is never told about their own comment.
        expect(await notificationsOf(people.auditor)).toHaveLength(0);

        // Stored encrypted, never in the trail.
        const stored = await prisma.comment.findUniqueOrThrow({ where: { id: c.id } });
        expect(stored.body).not.toBe(body);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A } });
        expect(trail.some((r) => JSON.stringify(r).includes('leavers missing'))).toBe(false);
        expect(trail.some((r) => r.action === 'COMMENT_ADDED' && r.entityId === evidenceId)).toBe(true);
    }, 60_000);

    it('a reply to a reply goes into the thread, and tells the earlier commenters and the owners', async () => {
        const root = await addComment(ctx.auditor, { targetType: 'FINDING', targetId: findingId, body: 'Is this fixed?' });
        const reply = await addComment(ctx.owner, { targetType: 'FINDING', targetId: findingId, body: 'Yes, in October.', parentId: root.id });
        const replyToReply = await addComment(ctx.auditor, {
            targetType: 'FINDING',
            targetId: findingId,
            body: 'Thanks, attaching the ticket.',
            parentId: reply.id,
        });
        expect(replyToReply.parentId).toBe(root.id);

        const { threads } = await listComments(ctx.reader, { type: 'FINDING', id: findingId });
        expect(threads).toHaveLength(1);
        expect(threads[0].replies.map((r) => r.id)).toEqual([reply.id, replyToReply.id]);

        // The finding's raiser heard about every one; the assignee (owner) about
        // the two it did not write; the auditor about the owner's reply.
        expect((await notificationsOf(people.auditor2)).map((n) => n.title)).toEqual(['New comment', 'New reply', 'New reply']);
        expect((await notificationsOf(people.owner)).filter((n) => n.linkUrl?.includes(findingId))).toHaveLength(2);
        expect((await notificationsOf(people.auditor)).filter((n) => n.linkUrl?.includes(findingId))).toHaveLength(1);
    }, 60_000);

    it('only the author edits; the author or a moderator removes, and the replies stay', async () => {
        const root = await addComment(ctx.auditor, { targetType: 'CONTROL', targetId: controlId, body: 'Original' });
        const reply = await addComment(ctx.owner, { targetType: 'CONTROL', targetId: controlId, body: 'Answer', parentId: root.id });

        await expect(editComment(ctx.owner, root.id, { body: 'Hijack' })).rejects.toMatchObject({ status: 403 });
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: root.id } })).toBe(1);
        const edited = await editComment(ctx.auditor, root.id, { body: 'Original, clarified' });
        expect(edited.body).toBe('Original, clarified');
        expect(edited.editedAt).not.toBeNull();

        // Neither an editor nor another auditor removes somebody else's; an admin does.
        await expect(removeComment(ctx.auditor2, root.id)).rejects.toMatchObject({ status: 403 });
        const removed = await removeComment(ctx.admin, root.id);
        expect(removed).toMatchObject({ removed: true, body: null });
        await expect(editComment(ctx.auditor, root.id, { body: 'Back' })).rejects.toMatchObject({ status: 409 });

        const { threads } = await listComments(ctx.auditor, { type: 'CONTROL', id: controlId });
        const thread = threads.find((t) => t.id === root.id)!;
        expect(thread).toMatchObject({ removed: true, body: null });
        expect(thread.replies.map((r) => r.id)).toEqual([reply.id]);
        expect(await prisma.comment.findUniqueOrThrow({ where: { id: root.id } })).toMatchObject({ body: null, removedByUserId: people.admin });
    }, 60_000);

    it('a Reader reads but does not comment', async () => {
        await expect(addComment(ctx.reader, { targetType: 'CONTROL', targetId: controlId, body: 'Hi' })).rejects.toMatchObject({ status: 403 });
        const { canComment } = await listComments(ctx.reader, { type: 'CONTROL', id: controlId });
        expect(canComment).toBe(false);
    }, 60_000);

    it('a checklist item notifies nobody at first, and a reply tells the earlier commenter', async () => {
        const root = await addComment(ctx.auditor, { targetType: 'AUDIT_CHECKLIST_ITEM', targetId: checklistItemId, body: 'Sample of 25?' });
        const before = await prisma.notification.count({ where: { tenantId: A, linkUrl: { contains: 'audits' } } });
        expect(before).toBe(0);
        await addComment(ctx.auditor2, { targetType: 'AUDIT_CHECKLIST_ITEM', targetId: checklistItemId, body: '25 is fine.', parentId: root.id });
        const bells = await prisma.notification.findMany({ where: { tenantId: A, linkUrl: { contains: 'audits' } } });
        expect(bells.map((n) => n.userId)).toEqual([people.auditor]);
        expect(bells[0].message).toBe('"Q3 access audit": new reply');
    }, 60_000);

    it('the database refuses a comment on two items, a reply two deep, a reply on another item, and a removed comment with text', async () => {
        const root = await prisma.comment.create({ data: { tenantId: A, controlId, authorUserId: people.auditor, body: 'x' } });
        const reply = await prisma.comment.create({ data: { tenantId: A, controlId, authorUserId: people.auditor, body: 'y', parentId: root.id } });
        await expect(
            prisma.comment.create({ data: { tenantId: A, controlId, evidenceId, authorUserId: people.auditor, body: 'z' } }),
        ).rejects.toThrow();
        await expect(
            prisma.comment.create({ data: { tenantId: A, controlId, authorUserId: people.auditor, body: 'z', parentId: reply.id } }),
        ).rejects.toThrow(/COMMENT_REPLY_DEPTH/);
        await expect(
            prisma.comment.create({ data: { tenantId: A, evidenceId, authorUserId: people.auditor, body: 'z', parentId: root.id } }),
        ).rejects.toThrow(/COMMENT_REPLY_TARGET/);
        await expect(prisma.comment.update({ where: { id: root.id }, data: { removedAt: new Date() } })).rejects.toThrow();
        await expect(prisma.comment.update({ where: { id: root.id }, data: { controlId: null, evidenceId } })).rejects.toThrow(/COMMENT_IMMUTABLE/);
    }, 60_000);
});

describe('comments — tenant isolation', () => {
    it('tenant B can neither read, answer, edit nor remove tenant A’s comments', async () => {
        const c = await addComment(ctx.auditor, { targetType: 'CONTROL', targetId: controlId, body: 'A only' });

        await expect(listComments(ctx.outsider, { type: 'CONTROL', id: controlId })).rejects.toMatchObject({ status: 404 });
        await expect(
            addComment(ctx.outsider, { targetType: 'CONTROL', targetId: controlB, body: 'Reply across', parentId: c.id }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(addComment(ctx.outsider, { targetType: 'CONTROL', targetId: controlId, body: 'On A' })).rejects.toMatchObject({ status: 404 });
        await expect(editComment(ctx.outsider, c.id, { body: 'Mine now' })).rejects.toMatchObject({ status: 404 });
        await expect(removeComment(ctx.outsider, c.id)).rejects.toMatchObject({ status: 404 });

        // B's own item has only B's comments.
        await addComment(ctx.outsider, { targetType: 'CONTROL', targetId: controlB, body: 'B only' });
        const { threads } = await listComments(ctx.outsider, { type: 'CONTROL', id: controlB });
        expect(threads.map((t) => t.body)).toEqual(['B only']);
        expect(await prisma.comment.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ removedAt: null, editedAt: null });
    }, 60_000);
});
