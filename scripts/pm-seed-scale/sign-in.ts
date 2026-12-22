/**
 * The PM scale seed's one account that signs in (Islestone module A41b): the
 * heavy workspace's owner, whom the latency harness (`scripts/pm-perf/run.mjs`)
 * measures as. The password is a throwaway value on a throwaway database; no
 * other seeded member has one.
 */
import { hashPassword } from '@/lib/auth/passwords';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

import { memberEmail } from './shapes';

export const PM_PERF_PASSWORD = 'pm-perf-disposable-2027'; // pragma: allowlist secret

export async function ensureOwnerSignsIn(slug: string): Promise<void> {
    const emailHash = hashForLookup(memberEmail(slug, 0));
    const owner = await prisma.user.findUniqueOrThrow({ where: { emailHash }, select: { id: true, passwordHash: true } });
    if (owner.passwordHash) return;
    await prisma.user.update({ where: { id: owner.id }, data: { passwordHash: await hashPassword(PM_PERF_PASSWORD), emailVerified: new Date() } });
}
