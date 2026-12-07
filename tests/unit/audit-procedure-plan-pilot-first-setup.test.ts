/**
 * The audit pilot's first set-up of a procedure plan, for the owner it named
 * (owner decision, 2026-12-07). Each condition is read, and each failing one
 * leaves the ordinary owner-only rule in charge.
 */
import { pilotMayFirstSetUpProcedurePlan } from '@/app-layer/usecases/audit-procedure-plans';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';

const AGENT = 'agent-auditor';
const OWNER = 'u-second-line';
const config = { procedure: 'iam.leaver_timeliness', auditorAgentId: AGENT, parameters: { leaverWindowHours: 24 } };

function dbWith(agent: { isAuditor: boolean; ownerUserId: string } | null) {
    const findFirst = jest.fn().mockResolvedValue(agent);
    return { db: { registeredAgent: { findFirst } } as unknown as PrismaTx, findFirst };
}

const caller = () => makeRequestContext('OWNER', { userId: 'u-caller' });
const freshPlan = { automationConfig: null, ownerUserId: OWNER };

describe('pilotMayFirstSetUpProcedurePlan', () => {
    it('admits the first set-up of a plan owned by the auditor’s owner', async () => {
        const { db, findFirst } = dbWith({ isAuditor: true, ownerUserId: OWNER });
        await expect(pilotMayFirstSetUpProcedurePlan(db, caller(), freshPlan, config)).resolves.toBe(true);
        expect(findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: AGENT, deletedAt: null }) }),
        );
    });

    it('refuses a plan that already carries a procedure: a change is the owner’s', async () => {
        const { db, findFirst } = dbWith({ isAuditor: true, ownerUserId: OWNER });
        const plan = { automationConfig: config, ownerUserId: OWNER };
        await expect(pilotMayFirstSetUpProcedurePlan(db, caller(), plan, config)).resolves.toBe(false);
        expect(findFirst).not.toHaveBeenCalled();
    });

    it('refuses a plan owned by anybody but the auditor’s owner', async () => {
        const { db } = dbWith({ isAuditor: true, ownerUserId: OWNER });
        await expect(
            pilotMayFirstSetUpProcedurePlan(db, caller(), { automationConfig: null, ownerUserId: 'u-caller' }, config),
        ).resolves.toBe(false);
        await expect(
            pilotMayFirstSetUpProcedurePlan(db, caller(), { automationConfig: null, ownerUserId: null }, config),
        ).resolves.toBe(false);
    });

    it('refuses an agent that is not an auditor, or is not in the register', async () => {
        await expect(
            pilotMayFirstSetUpProcedurePlan(dbWith({ isAuditor: false, ownerUserId: OWNER }).db, caller(), freshPlan, config),
        ).resolves.toBe(false);
        await expect(pilotMayFirstSetUpProcedurePlan(dbWith(null).db, caller(), freshPlan, config)).resolves.toBe(false);
    });

    it('refuses a config that names no auditor', async () => {
        const { db } = dbWith({ isAuditor: true, ownerUserId: OWNER });
        await expect(pilotMayFirstSetUpProcedurePlan(db, caller(), freshPlan, { automationType: 'x' })).resolves.toBe(false);
        await expect(pilotMayFirstSetUpProcedurePlan(db, caller(), freshPlan, { procedure: 'iam.leaver_timeliness' })).resolves.toBe(false);
    });

    it('refuses an API key, an agent and a job, as the owner-only rule does', async () => {
        const { db } = dbWith({ isAuditor: true, ownerUserId: OWNER });
        for (const ctx of [
            makeRequestContext('OWNER', { userId: 'u-caller', apiKeyId: 'k1' }),
            makeRequestContext('OWNER', { userId: 'u-caller', agentId: 'a1' }),
            makeRequestContext('OWNER', { userId: 'u-caller', actorType: 'JOB' }),
        ]) {
            await expect(pilotMayFirstSetUpProcedurePlan(db, ctx, freshPlan, config)).resolves.toBe(false);
        }
    });
});
