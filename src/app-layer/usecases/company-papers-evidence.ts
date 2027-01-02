/**
 * What evidence on a company paper may not carry (Inflect Business P38): an
 * employee's sick note, or anybody's personal number (ЕГН). Every writer of
 * evidence that can land on a task asks this, in its own transaction, before it
 * writes: an upload, a replaced file, a link, an edited record and a link from
 * the task to a record that exists already.
 *
 * It reads the words that come with the evidence and never the file, which the
 * page says. The refusal names the kind, never the text.
 */
import { privateTextIn } from '@/lib/company-papers/private-text';
import { parsePaperKey } from '@/lib/company-papers/standing';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import type { RequestContext } from '../types';

export async function assertPaperEvidenceNamesNobody(
    db: PrismaTx,
    ctx: RequestContext,
    taskId: string | null | undefined,
    texts: ReadonlyArray<string | null | undefined>,
    /** A record being changed: it may also be linked to a paper's task. */
    evidenceId?: string,
): Promise<void> {
    if (!taskId && !evidenceId) return;
    const kind = privateTextIn(texts);
    if (!kind) return;
    const links = evidenceId
        ? await db.taskLink.findMany({ where: { tenantId: ctx.tenantId, entityType: 'EVIDENCE', entityId: evidenceId }, select: { taskId: true }, take: 500 })
        : [];
    const papers = await db.task.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...(taskId ? [taskId] : []), ...links.map((l) => l.taskId)] } },
        select: { createKey: true },
        take: 501,
    });
    if (!papers.some((task) => parsePaperKey(task.createKey))) return;
    if (kind === 'PERSONAL_NUMBER') {
        throw badRequest('This evidence names a personal number (ЕГН). Everybody who can read evidence would see it. Take the number out and try again.', {
            reason: 'COMPANY_PAPER_PERSONAL_NUMBER',
        });
    }
    throw badRequest('This looks like an employee’s medical paper. Keep it in the employment record, not with the company papers.', {
        reason: 'COMPANY_PAPER_MEDICAL',
    });
}

/** The same for a record that exists already, when a task is linked to it. */
export async function assertLinkedPaperEvidenceNamesNobody(db: PrismaTx, ctx: RequestContext, taskId: string, evidenceId: string): Promise<void> {
    const evidence = await db.evidence.findFirst({
        where: { id: evidenceId, tenantId: ctx.tenantId },
        select: { type: true, title: true, fileName: true, description: true, folder: true, category: true, content: true },
    });
    if (!evidence) return;
    // A file's content is the key it is stored under, not words.
    const body = evidence.type === 'FILE' ? null : evidence.content;
    await assertPaperEvidenceNamesNobody(db, ctx, taskId, [evidence.title, evidence.fileName, evidence.description, evidence.folder, evidence.category, body]);
}
