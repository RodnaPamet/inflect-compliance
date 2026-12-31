/**
 * The PM scale seed's accounts that sign in. One, the heavy workspace's owner, whom the
 * latency harness (`scripts/pm-perf/run.mjs`, Islestone module A41b) measures as; or, in
 * the shape of many small workspaces, the first few members of each, who are the people of
 * a launch day (`scripts/pm-perf/launch.mjs`). The password is a throwaway value on a
 * throwaway database; no other seeded member has one.
 */
import { hashPassword } from '@/lib/auth/passwords';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

import { memberEmail, workspaceSlugs, type Shape } from './shapes';

export const PM_PERF_PASSWORD = 'pm-perf-disposable-2027'; // pragma: allowlist secret

export async function ensureMembersSignIn(shape: Shape): Promise<void> {
    const people = shape.signIn === undefined ? [memberEmail(shape.slug, 0)] : workspaceSlugs(shape).flatMap((slug) => Array.from({ length: shape.signIn! }, (_, i) => memberEmail(slug, i)));
    const emailHash = { in: people.map((email) => hashForLookup(email)) };
    const seeded = await prisma.user.count({ where: { emailHash } });
    if (seeded !== people.length) throw new Error(`pm-seed-scale: ${seeded} of the ${people.length} people who sign in are seeded`);
    // One hash for all of them: they share the password, and each hash takes a good part of a second.
    await prisma.user.updateMany({ where: { emailHash, passwordHash: null }, data: { passwordHash: await hashPassword(PM_PERF_PASSWORD), emailVerified: new Date() } });
}
