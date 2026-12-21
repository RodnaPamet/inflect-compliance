/**
 * THE CODE-EXECUTION SWITCH, THE WORKSPACE'S HALF (agent code execution,
 * Step 4: `docs/agent-code-execution-design.md`, "Who may use it", key 2), and
 * the one writer of `TenantSecuritySettings.codeExecutionEnabled`.
 *
 * An OWNER lets this workspace's agents run code, or stops them, on Admin → AI
 * features. The route's PUT carries a literal
 * `requirePermission('admin.tenant_lifecycle')`, and this usecase asks the same
 * key again and asks that the caller is a PERSON in their own session: an API
 * key, an agent and a job are refused, whatever they hold. Every change is
 * audited (`CODE_EXECUTION_SWITCH_CHANGED`, category `access`) with the
 * operator's override and the effective answer before and after, so the trail
 * can tell a toggle that took effect from one the deployment overrode.
 *
 * The write is accepted in every deployment state, as the Managed Agents
 * switch's is: with `AGENT_CODE_EXECUTION` set the operator decides and the
 * toggle is not read, and the section says so; the stored choice takes effect
 * the moment the operator unsets the variable. Otherwise it takes effect at
 * once: `codeExecutionDecisionFor` reads it on every call.
 *
 * OFF STOPS USE AND KEEPS THE SET-UP. Turning it off writes this one column:
 * `run_code` grants and the profile versions that name it stay, so turning it
 * back on lets them work again. While it is off a new grant, a version naming
 * the tool (save, approval, start) and every call are refused
 * `CODE_EXECUTION_OFF`.
 *
 * ON IS NECESSARY, NEVER SUFFICIENT. An agent also needs the register's grant,
 * an approved profile version naming the tool on an engine that runs code
 * (`RUNS_CODE`), a plan that includes the capability (D-CX-7: PRO and
 * ENTERPRISE; turning it on is refused `CODE_EXECUTION_NOT_ENTITLED` on any
 * other), and the brake `CODE_EXECUTION_ACTIVE`, the deployment's rollback.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import type { CodeExecutionBasis, DeploymentSwitch } from '@/lib/agentic/agent-switches';
import {
    codeExecutionDecisionFor,
    codeExecutionDeployment,
    codeExecutionPlanIncludes,
} from '@/lib/agentic/agent-switches-policy';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';

/** What the section shows. */
export interface CodeExecutionSwitchSetting {
    /** The workspace owner's stored toggle. Read only while `deployment` is `UNSET`. */
    readonly enabled: boolean;
    /** The operator's `AGENT_CODE_EXECUTION`, as one of the three states. */
    readonly deployment: DeploymentSwitch;
    /** Whether this workspace's plan includes the capability (D-CX-7: PRO and ENTERPRISE). */
    readonly planIncludes: boolean;
    /** Whether code execution is on for this workspace now, and who decided. */
    readonly effective: { readonly on: boolean; readonly basis: CodeExecutionBasis };
}

/** OWNER-tier, and a person in their own session. */
function assertOwnerPerson(ctx: RequestContext): void {
    if (!ctx.appPermissions?.admin?.tenant_lifecycle) {
        throw forbidden('Only an owner can turn agent code execution on or off for this workspace.', {
            reason: 'CODE_EXECUTION_SWITCH_IS_OWNER_TIER',
        });
    }
    // A key, an agent or a job never decides this, whatever it holds. A
    // context with no actor type is a signed-in person's (`logEvent` reads it
    // as USER).
    if (ctx.apiKeyId || ctx.agentId || (ctx.actorType !== undefined && ctx.actorType !== 'USER')) {
        throw forbidden(
            'Whether this workspace\'s agents may run code is decided by a person in their own session, never by an '
                + 'API key, an agent or a scheduled job.',
            { reason: 'CODE_EXECUTION_SWITCH_NOT_A_PERSON' },
        );
    }
}

async function readSetting(ctx: RequestContext): Promise<CodeExecutionSwitchSetting> {
    const row = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { codeExecutionEnabled: true } }),
    );
    const [decision, planIncludes] = await Promise.all([
        codeExecutionDecisionFor({ tenantId: ctx.tenantId }),
        codeExecutionPlanIncludes({ tenantId: ctx.tenantId }),
    ]);
    return {
        enabled: row?.codeExecutionEnabled === true,
        deployment: codeExecutionDeployment(),
        planIncludes,
        effective: { on: decision.on, basis: decision.basis },
    };
}

/**
 * The setting, for the section. The route reads it under `admin.view`, so every
 * admin sees whether code execution is on and who decided; only an owner can
 * change it.
 */
export async function getCodeExecutionSwitch(ctx: RequestContext): Promise<CodeExecutionSwitchSetting> {
    return readSetting(ctx);
}

/** Turn agent code execution on or off for this workspace. */
export async function setCodeExecutionSwitch(ctx: RequestContext, enabled: boolean): Promise<CodeExecutionSwitchSetting> {
    assertOwnerPerson(ctx);
    const before = await readSetting(ctx);
    if (before.enabled === enabled) return before;
    /*
        A plan that does not include the capability (D-CX-7) refuses turning it
        ON, as the hosted Managed Agents opt-in refuses an unentitled workspace:
        a stored "on" that no plan honours would read as a promise. Turning it
        OFF is always allowed, so a workspace that moved to a smaller plan can
        still clear its choice.
    */
    if (enabled && !before.planIncludes) {
        throw new ConflictError(
            'Agent code execution is not included in this workspace\'s plan. The Pro and Enterprise plans include it.',
            { reason: 'CODE_EXECUTION_NOT_ENTITLED' },
        );
    }

    await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.upsert({
            where: { tenantId: ctx.tenantId },
            // UPSERT: a workspace nobody has configured has no settings row.
            create: { tenantId: ctx.tenantId, codeExecutionEnabled: enabled },
            update: { codeExecutionEnabled: enabled },
        }),
    );
    const after = await readSetting(ctx);

    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'CODE_EXECUTION_SWITCH_CHANGED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: enabled
                ? 'Turned agent code execution on for this workspace'
                : 'Turned agent code execution off for this workspace',
            // `access`, as the Managed Agents switch is: this decides whether
            // this workspace's agents may run code at all.
            detailsJson: {
                category: 'access',
                operation: enabled ? 'grant' : 'revoke',
                summary: enabled ? 'Agent code execution: turned on' : 'Agent code execution: turned off',
            },
            // The operator's override at the moment of the decision, and the
            // effective answer either side of it: a toggle the deployment
            // overrides changes the stored choice and nothing that runs.
            metadata: {
                from: before.enabled,
                to: enabled,
                deployment: before.deployment,
                effectiveBefore: before.effective.on,
                effectiveBasisBefore: before.effective.basis,
                effectiveAfter: after.effective.on,
                effectiveBasisAfter: after.effective.basis,
            },
        }),
    );

    logger.info('code execution switch changed', {
        component: 'agentic',
        tenantId: ctx.tenantId,
        enabled,
        deployment: before.deployment,
    });
    return after;
}
