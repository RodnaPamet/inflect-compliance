/**
 * For the suites of what writes by itself (a rule, an agent, an email, an
 * import): run `act` with the knowledge index open, and ask which texts were
 * marked (Islestone module 6.5b2).
 */
import type { PrismaClient } from '@prisma/client';

export async function withKnowledgeOpen<T>(act: () => Promise<T>): Promise<T> {
    const saved = process.env.PM_KNOWLEDGE;
    process.env.PM_KNOWLEDGE = '1';
    try {
        return await act();
    } finally {
        if (saved === undefined) delete process.env.PM_KNOWLEDGE;
        else process.env.PM_KNOWLEDGE = saved;
    }
}

/** Of these items, pages and comments, those whose own text is due. */
export async function dueOf(prisma: PrismaClient, ...ids: string[]): Promise<string[]> {
    const rows = await prisma.knowledgeSource.findMany({
        where: { dueAt: { not: null }, OR: [{ commentId: { in: ids } }, { commentId: null, workItemId: { in: ids } }, { commentId: null, pageId: { in: ids } }] },
        select: { workItemId: true, pageId: true, commentId: true },
    });
    return rows.map((r) => (r.commentId ?? r.workItemId ?? r.pageId)!).sort();
}
