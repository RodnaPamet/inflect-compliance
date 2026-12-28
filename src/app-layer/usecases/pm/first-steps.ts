/**
 * A workspace's first steps on My Work (Islestone module 8.2): a project, an
 * item, people, an import, a view. A step is done when the thing exists,
 * whoever made it.
 *
 * They are shown to one person until they close them or all of theirs are done,
 * and then never again: that end is a row of theirs (`FirstStepsEnd`), read
 * first and alone, so a person past their first steps costs My Work one read by
 * primary key and nothing about the workspace is asked.
 *
 * The page's other content does not depend on this. A failure here is logged and
 * the steps are left out.
 */
import { assertCanCloseFirstSteps, firstStepsFor, mayMakeSampleProject } from '@/app-layer/policies/pm/first-steps';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { FirstStepsRepository } from '@/app-layer/repositories/pm/FirstStepsRepository';
import type { RequestContext } from '@/app-layer/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { FirstStepsData } from '@/lib/pm/first-steps/types';

import { pmGate } from './policy';

/** The steps to show this person, or null: none is theirs to take, or they are past them. */
export async function readFirstSteps(ctx: RequestContext): Promise<FirstStepsData | null> {
    const offered = firstStepsFor(ctx);
    if (offered.length === 0) return null;
    try {
        await pmGate(ctx);
        const standing = await runInPmReadContext(ctx, async (db) =>
            (await FirstStepsRepository.hasEnded(db, ctx)) ? null : FirstStepsRepository.standing(db, ctx, await visibleProjects(ctx, db)),
        );
        if (!standing) return null;
        if (offered.every((id) => standing[id])) {
            await runInPmContext(ctx, (db) => FirstStepsRepository.end(db, ctx));
            return null;
        }
        return {
            steps: offered.map((id) => ({ id, done: standing[id] })),
            offerSample: mayMakeSampleProject(ctx),
            sampleKeyPrefix: standing.sampleKeyPrefix,
        };
    } catch (err) {
        logger.warn('pm.first_steps.unread', { component: 'pm-first-steps', err: err instanceof Error ? err : new Error(String(err)) });
        return null;
    }
}

/** The person closes the steps, for good. Their own screen and nobody's record, so it is not audited. */
export async function closeFirstSteps(ctx: RequestContext): Promise<void> {
    await assertCanCloseFirstSteps(ctx);
    await runInPmContext(ctx, (db) => FirstStepsRepository.end(db, ctx));
}
