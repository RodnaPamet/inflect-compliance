/**
 * An invitation is redeemed only for an account that exists.
 *
 * A redemption claims the invitation in a commit of its own, so a leaked link
 * is spent even when the rest refuses. With a user id that names no `User` row
 * the claim used to stand and the membership then failed on its foreign key:
 * NextAuth hands the `signIn` callback the provider's subject for a new
 * person. Every redemption asks this BEFORE it claims anything.
 */
import { notFound } from '@/lib/errors/types';
import { prisma } from '@/lib/prisma';

export async function assertRedeemerExists(userId: string): Promise<void> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw notFound('The account accepting this invitation does not exist.');
}
