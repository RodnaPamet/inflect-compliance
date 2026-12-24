/**
 * Add test users with different roles to the first tenant.
 * Usage: npx tsx scripts/add-test-user.ts
 *
 * Their password is well known, so it refuses production and any database off
 * loopback.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPassword } from '@/lib/auth/passwords';
import { hashForLookup } from '@/lib/security/encryption';
import { assertLoopbackDatabase } from './lib/write-target';

assertLoopbackDatabase('add-test-user', process.env);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL ?? '' }) });

async function main() {
    const tenant = await prisma.tenant.findFirst();
    if (!tenant) { console.error('No tenant found. Run prisma db seed first.'); return; }

    const users = [
        { email: 'editor@acme.com', name: 'Editor User', role: 'EDITOR' as const },
        { email: 'reader@acme.com', name: 'Reader User', role: 'READER' as const },
        { email: 'auditor@acme.com', name: 'Auditor User', role: 'AUDITOR' as const },
    ];

    // Match the prod BCRYPT_COST (see src/lib/auth/passwords.ts). Keeping
    // the seed cost in lockstep avoids a rehash-on-verify storm the first
    // time a test user logs in after a fresh seed.
    const passwordHash = await hashPassword('password123');

    for (const u of users) {
        // Create or find user
        let user = await prisma.user.findUnique({ where: { emailHash: hashForLookup(u.email) } });
        if (!user) {
            user = await prisma.user.create({
                data: { email: u.email, name: u.name, passwordHash },
            });
        }

        // Create or find membership
        const existing = await prisma.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
        });
        if (!existing) {
            await prisma.tenantMembership.create({
                data: { tenantId: tenant.id, userId: user.id, role: u.role, acceptedAt: new Date() },
            });
        }

        console.log(`✅ ${u.email} → ${u.role} in ${tenant.name}`);
    }
}

main().catch(console.error).finally(() => prisma.$disconnect());
