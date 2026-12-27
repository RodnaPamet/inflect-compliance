/**
 * The person a corpus tenant of the Ragas nightly is written and asked as: its
 * OWNER. The corpus stages create them, and the later stages resolve them as a
 * request of theirs would be (`docs/ai-architecture/ragas.md`).
 */
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import prisma from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

/** The corpus tenant's OWNER: who writes its records, and who asks the answer stage's questions. */
export function corpusOwnerEmail(slug: string): string {
    return `owner@${slug}.rag-eval.test`;
}

/** That owner's context, or why there is none. */
export async function corpusOwnerContext(
    tenant: { readonly id: string; readonly slug: string },
    job: string,
    discriminator: string,
): Promise<{ readonly ok: true; readonly ctx: RequestContext } | { readonly ok: false; readonly detail: string }> {
    const user = await prisma.user.findUnique({ where: { emailHash: hashForLookup(corpusOwnerEmail(tenant.slug)) }, select: { id: true } });
    if (!user) return { ok: false, detail: `the corpus tenant ${tenant.slug} has no corpus owner` };
    const resolved = await resolveMemberContextWithReason({ tenantId: tenant.id, userId: user.id, job, discriminator });
    return resolved.ok ? { ok: true, ctx: resolved.ctx } : { ok: false, detail: `the corpus owner is not an ACTIVE member (${resolved.reason})` };
}
