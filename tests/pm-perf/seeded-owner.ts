/** The seeded workspace's owner, as the perf run's reads are asked (`scripts/pm-seed-scale/seed.ts` writes both). */
import { resolveMemberContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

import { memberEmail, type Shape } from '../../scripts/pm-seed-scale/shapes';

export async function seededOwner(shape: Shape): Promise<{ ctx: RequestContext; ownerId: string }> {
    const tenant = await prisma.tenant.findUnique({ where: { slug: shape.slug }, select: { id: true } });
    if (!tenant) throw new Error(`pm-perf: ${shape.slug} is not seeded (run scripts/pm-seed-scale/seed.ts --shape ${shape.name})`);
    const owner = await prisma.user.findUnique({ where: { emailHash: hashForLookup(memberEmail(shape.slug, 0)) }, select: { id: true } });
    if (!owner) throw new Error(`pm-perf: ${shape.slug} has no owner`);
    const ctx = await resolveMemberContext({ tenantId: tenant.id, userId: owner.id, job: 'pm-perf' });
    if (!ctx) throw new Error(`pm-perf: the owner of ${shape.slug} does not resolve`);
    return { ctx, ownerId: owner.id };
}
