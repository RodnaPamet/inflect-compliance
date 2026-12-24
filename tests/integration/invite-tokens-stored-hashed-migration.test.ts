/**
 * The migration that turns the stored token of every invitation into its hash,
 * run from the migration file itself against a real database.
 *
 * The code looks a link up by the hash of its token, so a row the migration
 * missed, or hashed another way, is a link somebody was sent that no longer
 * opens. The SQL is read OUT OF the migration and executed, not re-typed:
 *
 *   - a workspace and an organization invitation stored with the raw token end
 *     as its hash, and the link already sent still opens and redeems;
 *   - an invitation already stored as a hash is not touched, so a second run
 *     changes nothing.
 */
import { readFileSync } from 'fs';
import * as path from 'path';
import { randomBytes, randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashInviteToken, mintInviteToken } from '@/lib/auth/invite-token';
import { hashForLookup } from '@/lib/security/encryption';
import { previewInviteByToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { previewOrgInviteByToken, redeemOrgInvite } from '@/app-layer/usecases/org-invites';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(30_000);

const MIGRATION = path.resolve(
    __dirname,
    '../../prisma/migrations/20261222100000_invite_tokens_stored_hashed/migration.sql',
);

/** The migration's statements, comments stripped: one per invitation table. */
function migrationStatements(): string[] {
    const statements = readFileSync(MIGRATION, 'utf8')
        .replace(/--[^\n]*/g, '')
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    expect(statements).toHaveLength(2);
    return statements;
}

describeFn('stored invitation tokens become their hashes (migration, real DB)', () => {
    const tag = `invmig-${randomUUID().slice(0, 8)}`;
    const email = `${tag}-invitee@example.com`;
    const inviterEmail = `${tag}-inviter@example.com`;
    const LATER = new Date(Date.now() + 86_400_000);
    let prisma: PrismaClient;
    let tenantId = '';
    let organizationId = '';
    let inviterId = '';
    let inviteeId = '';

    /** A token as the previous release stored it: the one in the link, raw. */
    const rawToken = () => randomBytes(32).toString('base64url');

    async function stored(table: 'TenantInvite' | 'OrgInvite', id: string): Promise<string> {
        const rows = await prisma.$queryRawUnsafe<Array<{ token: string }>>(
            `SELECT "token" FROM "${table}" WHERE id = $1`,
            id,
        );
        return rows[0].token;
    }

    async function migrate(): Promise<void> {
        for (const sql of migrationStatements()) await prisma.$executeRawUnsafe(sql);
    }

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        tenantId = (await prisma.tenant.create({ data: { name: tag, slug: tag } })).id;
        organizationId = (await prisma.organization.create({ data: { name: tag, slug: tag } })).id;
        const inviter = await prisma.user.create({
            data: { email: inviterEmail, emailHash: hashForLookup(inviterEmail), name: 'Inviter' },
        });
        const invitee = await prisma.user.create({
            data: { email, emailHash: hashForLookup(email), name: 'Invitee' },
        });
        inviterId = inviter.id;
        inviteeId = invitee.id;
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenantInvite.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, organizationId);
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: { in: [inviterId, inviteeId] } } });
        await prisma.$disconnect();
    });

    it('a workspace link sent before the migration still opens and redeems after it', async () => {
        const token = rawToken();
        const invite = await prisma.tenantInvite.create({
            data: { tenantId, email, role: 'EDITOR', tokenHash: token, invitedById: inviterId, expiresAt: LATER },
        });
        expect(await previewInviteByToken(token, email)).toBeNull();

        await migrate();

        expect(await stored('TenantInvite', invite.id)).toBe(hashInviteToken(token));
        expect(await previewInviteByToken(token, email)).toMatchObject({ matchesSession: true });
        await expect(redeemInvite({ token, userId: inviteeId, userEmail: email })).resolves.toMatchObject({
            tenantId,
            role: 'EDITOR',
        });
    });

    it('an organization link sent before the migration still opens and redeems after it', async () => {
        const token = rawToken();
        const invite = await prisma.orgInvite.create({
            data: {
                organizationId,
                email,
                role: 'ORG_READER',
                tokenHash: token,
                invitedById: inviterId,
                expiresAt: LATER,
            },
        });
        expect(await previewOrgInviteByToken(token, email)).toBeNull();

        await migrate();

        expect(await stored('OrgInvite', invite.id)).toBe(hashInviteToken(token));
        expect(await previewOrgInviteByToken(token, email)).not.toBeNull();
        await expect(redeemOrgInvite({ token, userId: inviteeId, userEmail: email })).resolves.toMatchObject({
            role: 'ORG_READER',
        });
    });

    it('an invitation already stored as a hash is not touched, however often it runs', async () => {
        const mine = mintInviteToken();
        const theirs = mintInviteToken();
        const workspace = await prisma.tenantInvite.create({
            data: {
                tenantId,
                email: `${tag}-hashed@example.com`,
                role: 'READER',
                tokenHash: mine.tokenHash,
                invitedById: inviterId,
                expiresAt: LATER,
            },
        });
        const organization = await prisma.orgInvite.create({
            data: {
                organizationId,
                email: `${tag}-hashed@example.com`,
                role: 'ORG_READER',
                tokenHash: theirs.tokenHash,
                invitedById: inviterId,
                expiresAt: LATER,
            },
        });

        await migrate();
        await migrate();

        expect(await stored('TenantInvite', workspace.id)).toBe(mine.tokenHash);
        expect(await stored('OrgInvite', organization.id)).toBe(theirs.tokenHash);
    });
});
