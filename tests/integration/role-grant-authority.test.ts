/**
 * Nobody hands out authority they do not hold — against a real database.
 *
 * A custom role may give an administrator LESS than the built-in Admin has.
 * Every way of giving somebody a built-in role is then a grant that person may
 * be unable to make: clearing a custom role (which puts the built-in role back
 * in force), deleting one its carriers fall back from, a role change, an
 * invitation, an access-review MODIFY (when it is recorded and when it is
 * carried out), an Entra group mapping, and an API key's scopes. Each is
 * refused here with the keys named, and leaves the row as it was; the same act
 * by an Admin whose role is not narrowed still works.
 *
 * No teardown deletes: per-run slugs, and `resetDatabase` truncates.
 */
import { randomUUID } from 'crypto';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { getPermissionsForRole, parsePermissionsJson, type PermissionSet } from '@/lib/permissions';
import { CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER } from '@/lib/custom-role-grant-refusal';
import type { PrismaClient, Role } from '@prisma/client';

import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { assignCustomRole, createCustomRole, deleteCustomRole } from '@/app-layer/usecases/custom-roles';
import {
    updateTenantMemberRole,
    updateTenantMemberRoleAndCustomRole,
} from '@/app-layer/usecases/tenant-admin';
import { createInviteToken } from '@/app-layer/usecases/tenant-invites';
import {
    createEntraGroupMapping,
    updateEntraGroupMapping,
} from '@/app-layer/usecases/entra-group-mappings';
import { closeAccessReview, createAccessReview, submitDecision } from '@/app-layer/usecases/access-review';
import { createApiKey } from '@/app-layer/usecases/api-keys';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

/** Admin, without single sign-on: every other key of the built-in role kept. */
const NARROWED_ADMIN_JSON = (() => {
    const full = getPermissionsForRole('ADMIN');
    return { ...full, admin: { ...full.admin, sso: false } };
})();

/** The built-in Reader, plus one key of `domain`. */
function readerWith(domain: 'evidence' | 'controls', key: string) {
    const reader = getPermissionsForRole('READER');
    return { ...reader, [domain]: { ...reader[domain], [key]: true } };
}

const refused = { status: 403, details: { reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER, exceeded: ['admin.sso'] } };

describeFn('nobody hands out authority they do not hold (real DB)', () => {
    let prisma: PrismaClient;
    const stamp = Date.now();

    beforeAll(async () => {
        process.env.STORAGE_PROVIDER = 'local';
        process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
        const { resetStorageProvider } = await import('@/lib/storage');
        resetStorageProvider();
        prisma = prismaTestClient();
        await prisma.$connect();
    });

    afterAll(async () => {
        await prisma.$disconnect();
    });

    type Ctx = ReturnType<typeof makeRequestContext>;

    async function member(
        tenantId: string,
        role: Role,
        opts: { customRoleId?: string; appPermissions?: PermissionSet; status?: 'ACTIVE' | 'DEACTIVATED' } = {},
    ) {
        const email = `grant-${randomUUID().slice(0, 12)}-${stamp}@example.com`;
        const user = await prisma.user.create({ data: { email, name: role }, select: { id: true } });
        const row = await prisma.tenantMembership.create({
            data: {
                tenantId,
                userId: user.id,
                role,
                status: opts.status ?? 'ACTIVE',
                customRoleId: opts.customRoleId ?? null,
            },
            select: { id: true },
        });
        const ctx: Ctx = makeRequestContext(role, {
            userId: user.id,
            tenantId,
            appPermissions: opts.appPermissions ?? getPermissionsForRole(role),
        });
        return { userId: user.id, membershipId: row.id, email, ctx };
    }

    /** A tenant with its OWNER, an ordinary ADMIN, and an ADMIN whose custom role withholds `admin.sso`. */
    async function workspace(suffix: string) {
        const made = await createTenantWithOwner({
            name: `Role grants ${suffix}`,
            slug: `role-grants-${suffix}-${stamp}`,
            ownerEmail: `role-grants-owner-${suffix}-${stamp}@example.com`,
            requestId: `req-${suffix}`,
        });
        const tenantId = made.tenant.id;
        const owner: Ctx = makeRequestContext('OWNER', { userId: made.ownerUserId, tenantId });
        const narrowedRole = await createCustomRole(owner, {
            name: `Admin without SSO ${suffix}`,
            baseRole: 'ADMIN',
            permissionsJson: NARROWED_ADMIN_JSON,
        });
        const admin = await member(tenantId, 'ADMIN');
        const narrowed = await member(tenantId, 'ADMIN', {
            customRoleId: narrowedRole.id,
            appPermissions: parsePermissionsJson(NARROWED_ADMIN_JSON, 'ADMIN'),
        });
        return { tenantId, owner, admin, narrowed, narrowedRoleId: narrowedRole.id };
    }

    const membership = (id: string) =>
        prisma.tenantMembership.findUniqueOrThrow({ where: { id }, select: { role: true, customRoleId: true } });

    it('a custom role is cleared only by somebody who holds what the built-in role gives back', async () => {
        const w = await workspace('clear');

        // One's own, alone and with a role in the same save.
        await expect(assignCustomRole(w.narrowed.ctx, w.narrowed.membershipId, null)).rejects.toMatchObject(refused);
        await expect(
            updateTenantMemberRoleAndCustomRole(w.narrowed.ctx, {
                membershipId: w.narrowed.membershipId,
                role: 'ADMIN',
                customRoleId: null,
            }),
        ).rejects.toMatchObject(refused);
        // And anybody else's.
        const peer = await member(w.tenantId, 'ADMIN', { customRoleId: w.narrowedRoleId });
        await expect(assignCustomRole(w.narrowed.ctx, peer.membershipId, null)).rejects.toMatchObject(refused);
        expect(await membership(w.narrowed.membershipId)).toEqual({ role: 'ADMIN', customRoleId: w.narrowedRoleId });
        expect(await membership(peer.membershipId)).toEqual({ role: 'ADMIN', customRoleId: w.narrowedRoleId });

        // A clear that gives back nothing they lack is theirs to make.
        const readerRole = await createCustomRole(w.owner, {
            name: `Reader who uploads ${stamp}`,
            baseRole: 'READER',
            permissionsJson: readerWith('evidence', 'upload'),
        });
        const reader = await member(w.tenantId, 'READER', { customRoleId: readerRole.id });
        await assignCustomRole(w.narrowed.ctx, reader.membershipId, null);
        expect(await membership(reader.membershipId)).toEqual({ role: 'READER', customRoleId: null });

        // An ordinary ADMIN clears both.
        await assignCustomRole(w.admin.ctx, peer.membershipId, null);
        await assignCustomRole(w.admin.ctx, w.narrowed.membershipId, null);
        expect(await membership(w.narrowed.membershipId)).toEqual({ role: 'ADMIN', customRoleId: null });
    });

    it('a custom role is deleted only by somebody who holds what its carriers fall back to', async () => {
        const w = await workspace('delete');
        await expect(deleteCustomRole(w.narrowed.ctx, w.narrowedRoleId)).rejects.toMatchObject(refused);
        expect(
            await prisma.tenantCustomRole.findUniqueOrThrow({
                where: { id: w.narrowedRoleId },
                select: { isActive: true },
            }),
        ).toEqual({ isActive: true });
        expect(await membership(w.narrowed.membershipId)).toEqual({ role: 'ADMIN', customRoleId: w.narrowedRoleId });

        // Nobody carries this one, so deleting it gives nobody anything.
        const unused = await createCustomRole(w.owner, {
            name: `Unused ${stamp}`,
            baseRole: 'ADMIN',
            permissionsJson: NARROWED_ADMIN_JSON,
        });
        await expect(deleteCustomRole(w.narrowed.ctx, unused.id)).resolves.toMatchObject({ membersCleared: 0 });

        await expect(deleteCustomRole(w.admin.ctx, w.narrowedRoleId)).resolves.toMatchObject({ membersCleared: 1 });
        expect(await membership(w.narrowed.membershipId)).toEqual({ role: 'ADMIN', customRoleId: null });
    });

    it('a member is moved into a built-in role only by somebody who holds what the move adds', async () => {
        const w = await workspace('role');
        const editor = await member(w.tenantId, 'EDITOR');
        await expect(
            updateTenantMemberRole(w.narrowed.ctx, { membershipId: editor.membershipId, role: 'ADMIN' }),
        ).rejects.toMatchObject(refused);
        await expect(
            updateTenantMemberRoleAndCustomRole(w.narrowed.ctx, {
                membershipId: editor.membershipId,
                role: 'ADMIN',
                customRoleId: w.narrowedRoleId,
            }),
        ).rejects.toMatchObject(refused);
        expect(await membership(editor.membershipId)).toEqual({ role: 'EDITOR', customRoleId: null });

        // Taking authority away is not a grant, whoever does it.
        await updateTenantMemberRole(w.narrowed.ctx, { membershipId: w.admin.membershipId, role: 'EDITOR' });
        await updateTenantMemberRole(w.narrowed.ctx, { membershipId: editor.membershipId, role: 'READER' });
        expect(await membership(w.admin.membershipId)).toMatchObject({ role: 'EDITOR' });
        expect(await membership(editor.membershipId)).toMatchObject({ role: 'READER' });
    });

    it('an invitation carries only a role its sender holds, and only a custom role they could assign', async () => {
        const w = await workspace('invite');
        const address = `grant-invitee-${stamp}@example.com`;
        await expect(createInviteToken(w.narrowed.ctx, { email: address, role: 'ADMIN' })).rejects.toMatchObject(refused);
        expect(await prisma.tenantInvite.count({ where: { tenantId: w.tenantId } })).toBe(0);
        await expect(createInviteToken(w.narrowed.ctx, { email: address, role: 'AUDITOR' })).resolves.toMatchObject({
            invite: { role: 'AUDITOR' },
        });
        await expect(createInviteToken(w.admin.ctx, { email: address, role: 'ADMIN' })).resolves.toMatchObject({
            invite: { role: 'ADMIN' },
        });

        // Somebody who left keeps the custom role on their inactive membership,
        // and redeeming an invitation puts it back in force.
        const wider = await createCustomRole(w.owner, {
            name: `Reader who writes controls ${stamp}`,
            baseRole: 'READER',
            permissionsJson: readerWith('controls', 'create'),
        });
        const left = await member(w.tenantId, 'READER', { customRoleId: wider.id, status: 'DEACTIVATED' });
        const held = w.admin.ctx.appPermissions;
        const withoutControls = {
            ...w.admin.ctx,
            appPermissions: { ...held, controls: { ...held.controls, create: false } },
        };
        await expect(
            createInviteToken(withoutControls, { email: left.email, role: 'READER' }),
        ).rejects.toMatchObject({
            status: 403,
            details: { reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER, exceeded: ['controls.create'] },
        });
        await expect(createInviteToken(w.admin.ctx, { email: left.email, role: 'READER' })).resolves.toMatchObject({
            invite: { role: 'READER' },
        });
    });

    it('an access-review MODIFY is recorded and carried out only by somebody who holds what it adds', async () => {
        const w = await workspace('review');
        const editor = await member(w.tenantId, 'EDITOR');
        const second = await member(w.tenantId, 'EDITOR');
        const { accessReviewId } = await createAccessReview(w.owner, {
            name: `grants ${stamp}`,
            scope: 'CUSTOM',
            reviewerUserId: w.narrowed.userId,
            customMembershipIds: [editor.membershipId, second.membershipId],
        });
        const rows = await prisma.accessReviewDecision.findMany({
            where: { accessReviewId },
            select: { id: true, subjectUserId: true },
        });
        const decisionOf = (userId: string) => rows.find((r) => r.subjectUserId === userId)!.id;

        await expect(
            submitDecision(w.narrowed.ctx, decisionOf(editor.userId), { decision: 'MODIFY', modifiedToRole: 'ADMIN' }),
        ).rejects.toMatchObject(refused);
        expect(
            await prisma.accessReviewDecision.findUniqueOrThrow({
                where: { id: decisionOf(editor.userId) },
                select: { decision: true },
            }),
        ).toEqual({ decision: null });
        const refusals = (action: string) =>
            prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action }, select: { userId: true, detailsJson: true } });
        expect(await refusals('ACCESS_REVIEW_DECISION_REFUSED')).toEqual([
            {
                userId: w.narrowed.userId,
                detailsJson: expect.objectContaining({ after: { reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER } }),
            },
        ]);

        // A narrowing stays the reviewer's to record.
        await submitDecision(w.narrowed.ctx, decisionOf(second.userId), { decision: 'MODIFY', modifiedToRole: 'READER' });

        // Recorded by somebody who holds it, it is still not theirs to carry out.
        await submitDecision(w.owner, decisionOf(editor.userId), { decision: 'MODIFY', modifiedToRole: 'ADMIN' });
        await expect(closeAccessReview(w.narrowed.ctx, accessReviewId)).rejects.toMatchObject({
            status: 403,
            details: { reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER, decisionIds: [decisionOf(editor.userId)] },
        });
        expect(await refusals('ACCESS_REVIEW_CLOSE_REFUSED')).toHaveLength(1);
        expect(await membership(editor.membershipId)).toMatchObject({ role: 'EDITOR' });
        expect(await membership(second.membershipId)).toMatchObject({ role: 'EDITOR' });

        await closeAccessReview(w.admin.ctx, accessReviewId);
        expect(await membership(editor.membershipId)).toMatchObject({ role: 'ADMIN' });
        expect(await membership(second.membershipId)).toMatchObject({ role: 'READER' });
    });

    it('an access-review MODIFY that takes a custom role away counts what the built-in role gives back', async () => {
        const w = await workspace('review-clear');
        const peer = await member(w.tenantId, 'ADMIN', { customRoleId: w.narrowedRoleId });
        const { accessReviewId } = await createAccessReview(w.owner, {
            name: `grants clear ${stamp}`,
            scope: 'CUSTOM',
            reviewerUserId: w.narrowed.userId,
            customMembershipIds: [peer.membershipId],
        });
        const { id } = await prisma.accessReviewDecision.findFirstOrThrow({
            where: { accessReviewId },
            select: { id: true },
        });
        await expect(
            submitDecision(w.narrowed.ctx, id, { decision: 'MODIFY', modifiedToRole: 'ADMIN' }),
        ).rejects.toMatchObject(refused);
        await submitDecision(w.admin.ctx, id, { decision: 'MODIFY', modifiedToRole: 'ADMIN' });
        await expect(closeAccessReview(w.narrowed.ctx, accessReviewId)).rejects.toMatchObject({
            details: { reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER, decisionIds: [id] },
        });
        expect(await membership(peer.membershipId)).toEqual({ role: 'ADMIN', customRoleId: w.narrowedRoleId });
    });

    it('an Entra group is mapped to a role, or raised to it, only by somebody who holds it', async () => {
        const w = await workspace('entra');
        await expect(
            createEntraGroupMapping(w.narrowed.ctx, { aadGroupId: randomUUID(), role: 'ADMIN' }),
        ).rejects.toMatchObject(refused);
        const mine = await createEntraGroupMapping(w.narrowed.ctx, { aadGroupId: randomUUID(), role: 'EDITOR', priority: 5 });
        await expect(updateEntraGroupMapping(w.narrowed.ctx, mine.id, { role: 'ADMIN' })).rejects.toMatchObject(refused);
        await expect(updateEntraGroupMapping(w.narrowed.ctx, mine.id, { role: 'READER' })).resolves.toMatchObject({
            role: 'READER',
        });

        // Raising an existing mapping puts its role in front of people another
        // mapping decided; renaming or lowering it gives nobody anything.
        const admins = await createEntraGroupMapping(w.admin.ctx, { aadGroupId: randomUUID(), role: 'ADMIN', priority: 5 });
        await expect(
            updateEntraGroupMapping(w.narrowed.ctx, admins.id, { role: 'ADMIN', priority: 6 }),
        ).rejects.toMatchObject(refused);
        await expect(
            updateEntraGroupMapping(w.narrowed.ctx, admins.id, { aadGroupName: 'Admins', role: 'ADMIN', priority: 4 }),
        ).resolves.toMatchObject({ priority: 4, aadGroupName: 'Admins' });
        await expect(updateEntraGroupMapping(w.narrowed.ctx, admins.id, { role: 'EDITOR' })).resolves.toMatchObject({
            role: 'EDITOR',
        });
    });

    it('an API key carries only permissions its creator holds', async () => {
        const w = await workspace('key-scopes');
        const keys = () => prisma.tenantApiKey.count({ where: { tenantId: w.tenantId } });
        await expect(createApiKey(w.narrowed.ctx, { name: 'All', scopes: ['*'] })).rejects.toMatchObject(refused);
        await expect(createApiKey(w.narrowed.ctx, { name: 'Admin', scopes: ['admin:write'] })).rejects.toMatchObject(
            refused,
        );
        expect(await keys()).toBe(0);
        await expect(
            createApiKey(w.narrowed.ctx, { name: 'Risks', scopes: ['risks:read', 'mcp:read'] }),
        ).resolves.toMatchObject({ name: 'Risks' });
        await expect(createApiKey(w.admin.ctx, { name: 'All', scopes: ['*'] })).resolves.toMatchObject({ name: 'All' });
    });

    it.each([
        ['another API key', { apiKeyId: 'key-1', apiKeyScopes: ['admin:write'], actorType: 'API_KEY' as const }],
        ['an agent', { agentId: 'agent-1' }],
        ['a background job', { actorType: 'JOB' as const }],
    ])('an API key is not created by %s: refused, and on the record', async (who, credential) => {
        const w = await workspace(`key-${who.replace(/\W+/g, '-').toLowerCase()}`);
        await expect(
            createApiKey({ ...w.owner, ...credential }, { name: 'Child', scopes: ['risks:read'] }),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
        expect(await prisma.tenantApiKey.count({ where: { tenantId: w.tenantId } })).toBe(0);
        const denials = await prisma.auditLog.findMany({
            where: { tenantId: w.tenantId, action: 'AUTHZ_DENIED' },
            select: { entity: true, detailsJson: true },
        });
        expect(denials).toEqual([
            {
                entity: 'TenantApiKey',
                detailsJson: expect.objectContaining({ category: 'access', reason: 'NOT_A_PERSON' }),
            },
        ]);
    });
});
