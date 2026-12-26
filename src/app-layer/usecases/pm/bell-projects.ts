/**
 * Which projects a stored bell speaks of, and the bells of somebody who no longer
 * sees one of them (Islestone module 8.4b; Islestone's roadmap 8.4, same licensor).
 *
 * A bell keeps the words it was rung with, and Platform's own bell shows them as they
 * stand: it cannot ask the module again. So a project that becomes private, or a
 * person who leaves one, is answered in two places:
 *
 *   - the module's Inbox and the daily digest ask each bell's record again on every
 *     read. For most kinds the record itself is read; for the rest, and for the act
 *     below, {@link projectsOfBells} says which projects the bell speaks of;
 *   - {@link finishBellsOfProject} marks every such bell of the people who lost the
 *     project Done, which takes it out of Platform's bell too. Nothing calls it before
 *     8.4d, whose act on a project's people and whose clean-up job do.
 */
import { bellSubject, bellSubjectsNamed, type StoredBell } from '@/app-layer/domain/pm/bell-key';
import { PmInboxRepository } from '@/app-layer/repositories/pm/PmInboxRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext } from '@/lib/pm/db-context';

/** The bells one transaction of the act goes through. */
const BELLS_PER_PAGE = 500;

/**
 * The projects each of these bells speaks of, by the bell's key. A bell that is not
 * in the answer speaks of none (a person's week, a connection to Slack), or of a
 * record that is gone.
 */
export async function projectsOfBells(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, bells: readonly StoredBell[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const named = bells.flatMap((bell) => {
        const subjects = bellSubjectsNamed(bell);
        return bell.dedupeKey && subjects.length > 0 ? [{ key: bell.dedupeKey, subjects }] : [];
    });
    const found = await PmInboxRepository.projectsOfSubjects(db, ctx, named.flatMap((n) => n.subjects));
    return new Map(
        named.flatMap(({ key, subjects }) => {
            const projectIds = new Set(subjects.flatMap((s) => found.get(`${s.kind}:${s.id}`) ?? []));
            return projectIds.size > 0 ? [[key, projectIds] as const] : [];
        }),
    );
}

/**
 * Mark Done, and so read, every bell of these people that speaks of the project, a
 * bounded page at a time, each page its own transaction, and tell their open tabs to
 * count again. Answers how many it marked. Asked again, it finds none: a run that
 * stopped half way is simply run again. `ctx` is the workspace's system user's, or
 * whoever changed the project's people.
 */
export async function finishBellsOfProject(ctx: RequestContext, projectId: string, userIds: readonly string[], now: Date = new Date()): Promise<number> {
    let finished = 0;
    for (let after: string | null = null; ; ) {
        const from: string | null = after;
        // guardrail-allow: n+1 — one bounded page of bells a pass, its projects in one read.
        const page = await runInPmContext(ctx, async (db) => {
            const bells = await PmInboxRepository.keptBellsOf(db, ctx, userIds, from, BELLS_PER_PAGE);
            const projects = await projectsOfBells(db, ctx, bells);
            const about = bells.filter((b) => b.dedupeKey !== null && projects.get(b.dedupeKey)?.has(projectId));
            return { read: bells.length, last: bells.at(-1)?.id ?? null, finished: await PmInboxRepository.finish(db, ctx, about, now) };
        });
        finished += page.finished;
        if (page.read < BELLS_PER_PAGE || page.last === null) return finished;
        after = page.last;
    }
}

/** Whether the module's Inbox and digest read the bell's own record: the project of any other is asked with {@link projectsOfBells}. */
export function asksItsRecord(bell: StoredBell): boolean {
    const about = bellSubject(bell)?.about;
    return about === 'workItem' || about === 'page' || about === 'checklistRecord' || about === 'statusReport';
}
