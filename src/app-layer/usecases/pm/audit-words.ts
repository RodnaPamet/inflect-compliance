/**
 * The words an entry of the audit log may say of a project's records (Islestone
 * module 8.4c).
 *
 * The audit log is the workspace's. Its administrators and Auditors, an export and a
 * stream to another system read every entry whole, whatever somebody's role in this
 * module is. So an entry about a private project, or about anything in one, names keys
 * and ids alone: who did what to which record can still be told, and what the record is
 * called is seen by opening it, which asks who sees the project.
 *
 * Every write of the module that puts a name, a title or an address into its entry asks
 * here first, with the project the entry is about, and says each of them through what it
 * is answered (`say(page.title)`). `tests/guards/pm-audit-words.test.ts` finds one that
 * does not.
 *
 * An entry is never changed. One written while its project was open keeps the names it
 * was written with, also after the project is made private, and the page where a project
 * is made private says so (8.4d).
 */
import { openProjects, seesProject } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

/** What stands in an entry in place of a name. */
export const UNSAID = '[private]';

/** The words themselves, or {@link UNSAID} in their place. Nothing stays nothing. */
export type AuditWords = <Words extends string | null | undefined>(words: Words) => Words | typeof UNSAID;

const inFull: AuditWords = (words) => words;
const unsaid: AuditWords = (words) => (words ? UNSAID : words);

/** For entries about records of several projects, each entry about one: the words of each project's. */
export async function auditWordsByProject(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, projectIds: readonly (string | null)[]): Promise<(projectId: string | null) => AuditWords> {
    const named = [...new Set(projectIds.filter((id) => id !== null))];
    if (named.length === 0) return () => inFull;
    const open = await openProjects(db, ctx.tenantId, named);
    return (projectId) => (projectId === null || seesProject(open, projectId) ? inFull : unsaid);
}

/** For an entry about one project, or about a move between two, where one private project is enough to say no name; null for what is the workspace's. */
export async function auditWords(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, about: string | null | readonly (string | null)[]): Promise<AuditWords> {
    const projectIds = about === null || typeof about === 'string' ? [about] : about;
    const wordsOf = await auditWordsByProject(db, ctx, projectIds);
    return projectIds.every((id) => wordsOf(id) === inFull) ? inFull : unsaid;
}
