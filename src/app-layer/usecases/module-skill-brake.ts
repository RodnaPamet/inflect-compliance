/**
 * WHAT PEOPLE DID WITH WHAT A MODULE'S AI PROPOSED, skill by skill, and the brake that
 * follows from it (Islestone module, plan of phase 9, H7).
 *
 * A skill is one proposing action of a module or one question it asks a model
 * (`src/lib/agentic/module-skill-brake.ts`, which also holds the numbers and what every
 * door asks). Three acts:
 *
 *   - `readModuleSkills`: the counts, for the administrators' page and for the pass.
 *   - `pausePoorModuleSkills`: once a day, in every workspace that holds a module, a skill
 *     that people there mostly refused is paused in that workspace alone.
 *   - `liftModuleSkillPause`: an Owner or Admin lets it propose again, and the count of
 *     that skill begins afresh from that moment.
 *
 * WHAT COUNTS. What was proposed in the window, by what became of it. A refusal is a word
 * on the skill only if the person could have approved: what ran out of time is `EXPIRED`,
 * and what nobody could have made any more is marked `overtaken` when it is refused, so
 * both are proposed and neither is refused. Nor is what an earlier release refused: it did
 * not ask, and left no mark (NULL). Left out altogether: what the guard held back,
 * what an agent carried out by itself, and an answer that nobody was shown.
 */
import { Prisma } from '@prisma/client';

import { buildSystemContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { announceModuleSkillPaused, writeModuleSkillPaused } from '@/app-layer/notifications/module-skill-paused';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { MODULE_PROPOSAL_ACTION_ENTRIES, type ModuleProposalActionEntry } from '@/lib/agentic/module-proposal-catalogue';
import { isPoorSkill, MODULE_SKILL_BRAKE } from '@/lib/agentic/module-skill-brake';
import { utc } from '@/lib/agentic/run-budgets-policy';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_QUESTIONS } from '@/lib/modules/questions';
import { logger } from '@/lib/observability/logger';
import { listWorkspacesHoldingModule } from '@/lib/server/module-grants.server';

const ANSWER_FEATURE = 'module-answer:';

export interface ModuleSkillCounts {
    readonly proposed: number;
    readonly approved: number;
    /** Approved with changes. Only a question's draft can be: a proposal is approved or refused as it stands. */
    readonly edited: number;
    readonly refused: number;
    readonly waiting: number;
}

export interface ModuleSkillRow extends ModuleSkillCounts {
    readonly module: GrantedModuleId;
    /** The action (`work_item`) or the question's name (`pm-status-report`). */
    readonly skill: string;
    readonly kind: 'ACTION' | 'QUESTION';
    /** Since when it is paused here, and what the pass counted then; null while it may propose. */
    readonly paused: { readonly at: Date; readonly decided: number; readonly refused: number } | null;
}

const NOTHING: ModuleSkillCounts = { proposed: 0, approved: 0, edited: 0, refused: 0, waiting: 0 };

/** What of `module` proposes in this release. A name of another release is counted by that one. */
function skillsOf(module: GrantedModuleId): Pick<ModuleSkillRow, 'module' | 'skill' | 'kind'>[] {
    const actions = (MODULE_PROPOSAL_ACTION_ENTRIES as readonly ModuleProposalActionEntry[]).filter((a) => a.module === module && a.offered !== false);
    return [
        ...actions.map((a) => ({ module, skill: a.action, kind: 'ACTION' as const })),
        ...MODULE_QUESTIONS[module].map((q) => ({ module, skill: q.name, kind: 'QUESTION' as const })),
    ];
}

/** Every skill of `modules` in this workspace, with its last 30 days, or its days since it was let propose again. */
export async function readModuleSkills(db: PrismaTx, tenantId: string, modules: readonly GrantedModuleId[], now: Date): Promise<ModuleSkillRow[]> {
    const skills = modules.flatMap(skillsOf);
    if (skills.length === 0) return [];
    const since = new Date(now.getTime() - MODULE_SKILL_BRAKE.windowDays * 86_400_000);
    const questions = skills.filter((s) => s.kind === 'QUESTION').map((s) => ANSWER_FEATURE + s.skill);
    const counted = await db.$queryRaw<Array<ModuleSkillCounts & { skill: string; module: GrantedModuleId | null }>>(Prisma.sql`
        SELECT o."module", o."skill",
               COUNT(*)::int AS "proposed",
               COUNT(*) FILTER (WHERE o."outcome" = 'ACCEPTED')::int AS "approved",
               COUNT(*) FILTER (WHERE o."outcome" = 'EDITED')::int AS "edited",
               COUNT(*) FILTER (WHERE o."outcome" = 'REJECTED')::int AS "refused",
               COUNT(*) FILTER (WHERE o."outcome" = 'PENDING')::int AS "waiting"
          FROM (SELECT p."sourceModule"::text AS "module", p."moduleAction" AS "skill", p."createdAt",
                       CASE WHEN (p."status" = 'REJECTED' AND p."overtaken" IS DISTINCT FROM false) OR (p."status" = 'PENDING' AND p."expiresAt" <= ${utc(now)}) THEN 'NONE' ELSE p."status"::text END AS "outcome"
                  FROM "AgentProposal" p
                 WHERE p."tenantId" = ${tenantId} AND p."createdAt" >= ${utc(since)}
                   AND p."sourceModule" IS NOT NULL AND p."status" NOT IN ('QUARANTINED', 'AUTOMATIC')
                UNION ALL
                -- A question's name begins with its module's, so it needs none beside it.
                SELECT NULL, substr(l."feature", ${ANSWER_FEATURE.length + 1}::int), l."createdAt", l."humanOutcome"::text
                  FROM "AiDecisionLog" l
                 WHERE l."tenantId" = ${tenantId} AND l."createdAt" >= ${utc(since)}
                   AND l."feature" = ANY(${questions}) AND l."humanOutcome" <> 'AUTONOMOUS') o
         WHERE NOT EXISTS (SELECT 1 FROM "ModuleSkillPause" s
                            WHERE s."tenantId" = ${tenantId} AND s."skill" = o."skill" AND s."liftedAt" > o."createdAt"
                              AND s."module"::text = COALESCE(o."module", s."module"::text))
         GROUP BY 1, 2`);
    const open = await db.moduleSkillPause.findMany({
        where: { tenantId, liftedAt: null },
        select: { module: true, skill: true, pausedAt: true, decided: true, refused: true },
        take: 100,
    });
    return skills.map((s) => {
        const counts = counted.find((c) => c.skill === s.skill && (c.module ?? s.module) === s.module) ?? NOTHING;
        const pause = open.find((p) => p.module === s.module && p.skill === s.skill);
        return { ...counts, ...s, paused: pause ? { at: pause.pausedAt, decided: pause.decided, refused: pause.refused } : null };
    });
}

export interface ModuleSkillPassResult {
    readonly workspaces: number;
    readonly paused: number;
    /** Workspaces whose pass threw. The next day's asks them again. */
    readonly failed: number;
}

/**
 * The daily pass. Each workspace is a transaction of its own, so one that fails leaves the
 * others as they are, and two passes at once take turns at a workspace: the second counts
 * after the first has written and finds the skill paused.
 */
export async function pausePoorModuleSkills({ tenantId, now = new Date() }: { readonly tenantId?: string; readonly now?: Date } = {}): Promise<ModuleSkillPassResult> {
    const holding = new Map<string, GrantedModuleId[]>();
    for (const moduleId of GRANTED_MODULES) {
        if (skillsOf(moduleId).length === 0) continue;
        // guardrail-allow: n+1 — one bounded read for each of the three modules.
        const { tenantIds, truncated } = await listWorkspacesHoldingModule(moduleId);
        if (truncated) logger.warn('module-skill-brake.truncated', { component: 'jobs', moduleId });
        for (const id of tenantIds) if (tenantId === undefined || id === tenantId) holding.set(id, [...(holding.get(id) ?? []), moduleId]);
    }
    let paused = 0;
    let failed = 0;
    for (const [id, modules] of holding) {
        try {
            // guardrail-allow: n+1 — a transaction for each workspace: row-level security counts one at a time.
            paused += await pauseIn(id, modules, now);
        } catch (err) {
            failed += 1;
            logger.error('module-skill-brake.failed', { component: 'jobs', tenantId: id, error: err instanceof Error ? err.name : 'unknown' });
        }
    }
    return { workspaces: holding.size, paused, failed };
}

async function pauseIn(tenantId: string, modules: readonly GrantedModuleId[], now: Date): Promise<number> {
    const ctx = buildSystemContext({ tenantId, job: 'module-skill-brake' });
    const { paused, written } = await runInTenantContext(ctx, async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`module-skill-brake:${tenantId}`}))`;
        const poor = (await readModuleSkills(db, tenantId, modules, now)).filter((s) => s.paused === null && isPoorSkill(decidedOf(s)));
        if (poor.length === 0) return { paused: 0, written: [] };
        const rows = await db.moduleSkillPause.createManyAndReturn({
            data: poor.map((s) => ({ tenantId, module: s.module, skill: s.skill, pausedAt: now, ...decidedOf(s) })),
        });
        const bells = await writeModuleSkillPaused(db, tenantId, rows);
        for (const row of rows) {
            // guardrail-allow: n+1 — one audit row for each skill paused, a handful at most.
            await logEvent(db, ctx, {
                action: 'MODULE_SKILL_PAUSED',
                entityType: 'ModuleSkillPause',
                entityId: row.id,
                detailsJson: {
                    category: 'access',
                    entityName: 'ModuleSkillPause',
                    operation: 'create',
                    summary: `The ${row.module} skill ${row.skill} was paused: ${row.refused} of ${row.decided} proposals decided were refused`,
                    after: { module: row.module, skill: row.skill, decided: row.decided, refused: row.refused },
                },
            });
        }
        return { paused: rows.length, written: bells };
    });
    announceModuleSkillPaused(tenantId, written);
    return paused;
}

const decidedOf = (s: ModuleSkillCounts) => ({ decided: s.approved + s.edited + s.refused, refused: s.refused });

/** Whether this reader may let a paused skill propose again: a person who manages the workspace. */
export const mayLiftModuleSkill = (ctx: RequestContext): boolean => isPersonContext(ctx) && ctx.appPermissions?.admin?.manage === true;

/** Let a paused skill propose again here. Its count begins afresh, so the same refusals do not pause it tomorrow. */
export async function liftModuleSkillPause(ctx: RequestContext, { module, skill }: { readonly module: GrantedModuleId; readonly skill: string }): Promise<void> {
    if (!mayLiftModuleSkill(ctx)) {
        throw forbidden('Only an owner or administrator can let a paused AI skill propose again.', { reason: 'MODULE_SKILL_NEEDS_ADMIN' });
    }
    await runInTenantContext(ctx, async (db) => {
        const [lifted] = await db.moduleSkillPause.updateManyAndReturn({
            where: { tenantId: ctx.tenantId, module, skill, liftedAt: null },
            data: { liftedAt: new Date(), liftedByUserId: ctx.userId },
        });
        if (!lifted) throw new ConflictError('This skill is not paused any more. Reload the page.', { reason: 'MODULE_SKILL_NOT_PAUSED' });
        await logEvent(db, ctx, {
            action: 'MODULE_SKILL_RESUMED',
            entityType: 'ModuleSkillPause',
            entityId: lifted.id,
            detailsJson: {
                category: 'access',
                entityName: 'ModuleSkillPause',
                operation: 'update',
                summary: `The ${module} skill ${skill} may propose again`,
                after: { module, skill, pausedAt: lifted.pausedAt.toISOString() },
            },
        });
    });
}
