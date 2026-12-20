/**
 * The server half of the agent switches (#4557): read the deployment's three
 * states, and the organization's row only when they leave the decision open.
 *
 * Split from `agent-switches.ts` so the rule stays free of server imports and
 * the org page can hold it. Everything here touches Prisma or `env`.
 *
 * ═══ ONE READER PER SWITCH ═══
 *
 * Every surface that asks "is the profile surface on here?" or "is the Tool
 * Runner available here?" goes through these two functions: the profile route
 * gate, the profile usecases, the agent page, the run path's driver
 * resolution, the Agent engines page and its checklist. A surface that read the
 * environment by itself would report a switch the organization turned on as
 * off, or the reverse.
 *
 * The organization's row is read by the TENANT's own id or slug, so a request
 * never names the organization whose choice applies to it.
 *
 * ═══ AND THE MANAGED AGENTS SWITCH, WHICH THE WORKSPACE DECIDES (#5964) ═══
 *
 * `managedAgentsDecisionFor` is the one reader of `AGENT_MANAGED_AGENTS` and
 * of `TenantSecuritySettings.managedAgentsEnabled`: the run gate, the
 * integrations surface (listing, saving and testing the `anthropic-workspace`
 * connection), the Agent engines page and the switch's own section all ask it.
 * `tests/guards/managed-agents-switch-single-reader.test.ts` refuses a direct
 * read of the variable anywhere else in `src/`.
 *
 * ═══ AND THE CODE-EXECUTION SWITCH, WHICH THE WORKSPACE DECIDES TOO ═══
 *
 * `codeExecutionDecisionFor` (agent code execution, Step 4) is the one reader
 * of `AGENT_CODE_EXECUTION` and of `TenantSecuritySettings.codeExecutionEnabled`,
 * with the same three states and the same rule (`resolveWorkspaceAgentSwitch`).
 * The grant, the profile save and approval, admission, the Tool Runner's offer
 * and the `run_code` arm all ask it
 * (`tests/guards/code-execution-switch-single-writer.test.ts`).
 */
import prisma from '@/lib/prisma';
import { env } from '@/env';
import { getBillingMode } from '@/lib/billing/billing-mode';
import { planIncludes, type Plan } from '@/lib/billing/entitlements';

import {
    needsOrganization,
    readDeploymentSwitch,
    resolveAgentSwitch,
    resolveCodeExecutionSwitch,
    resolveWorkspaceAgentSwitch,
    slugIsAllowlisted,
    type AgentSwitchDecision,
    type CodeExecutionDecision,
    type DeploymentSwitch,
    type WorkspaceAgentSwitchDecision,
} from './agent-switches';

type TenantRef = { readonly tenantId: string } | { readonly tenantSlug: string };

/**
 * The organization's stored choice for one switch, or `null` when the
 * workspace belongs to no organization (or does not exist: a slug that names
 * no workspace has no organization to decide for it).
 */
async function organizationChoice(
    tenant: TenantRef,
    column: 'agentProfilesEnabled' | 'agentToolRunnerEnabled',
): Promise<boolean | null> {
    const where = 'tenantId' in tenant ? { id: tenant.tenantId } : { slug: tenant.tenantSlug };
    const row = await prisma.tenant.findUnique({
        where,
        select: { organization: { select: { agentProfilesEnabled: true, agentToolRunnerEnabled: true } } },
    });
    const org = row?.organization ?? null;
    return org === null ? null : org[column] === true;
}

/**
 * Is the agent profile surface on for this workspace, and why?
 *
 * No slug (a context that carries none) is never allowlisted and names no
 * organization, so the answer fails closed.
 */
export async function agentProfilesDecisionFor(
    tenantSlug: string | null | undefined,
): Promise<AgentSwitchDecision> {
    const deployment = readDeploymentSwitch(env.AGENT_PROFILES);
    const allowlisted = slugIsAllowlisted(env.AGENT_PROFILES_TENANTS, tenantSlug);
    const hasSlug = typeof tenantSlug === 'string' && tenantSlug.trim() !== '';
    const organization =
        needsOrganization(deployment, allowlisted) && hasSlug
            ? await organizationChoice({ tenantSlug: tenantSlug.trim() }, 'agentProfilesEnabled')
            : null;
    return resolveAgentSwitch({ deployment, allowlisted, organization });
}

/** The same question, as a boolean. */
export async function agentProfilesOnFor(tenantSlug: string | null | undefined): Promise<boolean> {
    return (await agentProfilesDecisionFor(tenantSlug)).on;
}

/**
 * Is the Tool Runner engine available to this workspace, and why?
 *
 * "Available" is the operator's half of the engine gate, which an organization
 * may now hold instead. The workspace's owner still chooses the engine on the
 * Agent engines page; this only decides whether that choice can take effect.
 */
export async function toolRunnerDecisionFor(tenant: TenantRef): Promise<AgentSwitchDecision> {
    const deployment = readDeploymentSwitch(env.AGENT_DRIVER_TOOL_RUNNER);
    const organization = needsOrganization(deployment)
        ? await organizationChoice(tenant, 'agentToolRunnerEnabled')
        : null;
    return resolveAgentSwitch({ deployment, organization });
}

/**
 * The operator's override of the Managed Agents switch, as one of the three
 * states (#5964). For a caller that must decide before it knows the tenant
 * (`resolveDriverForTenant`'s short-circuit): `OFF` is off for every workspace,
 * so nothing tenant-specific needs reading.
 */
export function managedAgentsDeployment(): DeploymentSwitch {
    return readDeploymentSwitch(env.AGENT_MANAGED_AGENTS);
}

/**
 * The workspace owner's stored toggle (#5964). A workspace with no settings
 * row, or a slug that names no workspace, has not turned it on.
 */
async function workspaceManagedAgentsChoice(tenant: TenantRef): Promise<boolean> {
    const where = 'tenantId' in tenant ? { tenantId: tenant.tenantId } : { tenant: { slug: tenant.tenantSlug } };
    const row = await prisma.tenantSecuritySettings.findFirst({ where, select: { managedAgentsEnabled: true } });
    return row?.managedAgentsEnabled === true;
}

/**
 * Is the Managed Agents engine on for this workspace, and why (#5964)?
 *
 * The operator's `AGENT_MANAGED_AGENTS` decides when it is set (`1`/`true` on
 * for every workspace, any other value off for every workspace); unset, the
 * workspace owner's toggle on Admin → AI features decides. Read on every call,
 * so a toggle takes effect on the next request, with no restart.
 *
 * Off means: no new Managed Agents run starts, a queued or paused one does not
 * continue, and the `anthropic-workspace` card, save and Test are refused for
 * the workspace. The connection, the engine choice and what Inflect created at
 * Anthropic are kept, and the clean-ups never ask this.
 */
export async function managedAgentsDecisionFor(tenant: TenantRef): Promise<WorkspaceAgentSwitchDecision> {
    const deployment = managedAgentsDeployment();
    const workspace = deployment === 'UNSET' ? await workspaceManagedAgentsChoice(tenant) : false;
    return resolveWorkspaceAgentSwitch({ deployment, workspace });
}

/** The same question, as a boolean. */
export async function managedAgentsOnFor(tenant: TenantRef): Promise<boolean> {
    return (await managedAgentsDecisionFor(tenant)).on;
}

/**
 * The operator's override of the code-execution switch, as one of the three
 * states (agent code execution, Step 4).
 */
export function codeExecutionDeployment(): DeploymentSwitch {
    return readDeploymentSwitch(env.AGENT_CODE_EXECUTION);
}

/**
 * The workspace owner's stored toggle (Step 4). A workspace with no settings
 * row, or a slug that names no workspace, has not turned it on.
 */
async function workspaceCodeExecutionChoice(tenant: TenantRef): Promise<boolean> {
    const where = 'tenantId' in tenant ? { tenantId: tenant.tenantId } : { tenant: { slug: tenant.tenantSlug } };
    const row = await prisma.tenantSecuritySettings.findFirst({ where, select: { codeExecutionEnabled: true } });
    return row?.codeExecutionEnabled === true;
}

/**
 * Does this workspace's plan include agent code execution (owner decision
 * D-CX-7, 2026-12-20: PRO and ENTERPRISE)? Self-hosted resolves to ENTERPRISE
 * with no query, as `getEffectivePlan` does; a SaaS workspace with no billing
 * account is FREE. Read by tenant id or slug, because the switch's callers hold
 * a tenant reference rather than a request context; `BillingAccount` is global
 * (not under RLS), as `getEffectivePlan`'s own note says.
 */
async function workspacePlanIncludesCodeExecution(tenant: TenantRef): Promise<boolean> {
    if (getBillingMode() === 'SELFHOSTED') return planIncludes('ENTERPRISE', 'codeExecution');
    const where = 'tenantId' in tenant ? { tenantId: tenant.tenantId } : { tenant: { slug: tenant.tenantSlug } };
    const row = await prisma.billingAccount.findFirst({ where, select: { plan: true } });
    return planIncludes((row?.plan ?? 'FREE') as Plan, 'codeExecution');
}

/**
 * May this workspace's agents run code (`run_code`), and why (agent code
 * execution, Step 4: keys 1 and 2 of "Who may use it"; Step 6: the plan)?
 *
 * The operator's `AGENT_CODE_EXECUTION` decides when it is set (`1`/`true` on
 * for every workspace, any other value off for every workspace); unset, the
 * workspace owner's toggle on Admin → AI features decides. Read on every call,
 * so a toggle takes effect on the next grant, save, start or `run_code` call.
 *
 * Off means: `run_code` is granted to no agent, no profile version naming it
 * is saved, approved or started, a run is not offered it, and every call is
 * refused `CODE_EXECUTION_OFF`. Grants and versions already made are kept.
 * Off also when the workspace's plan does not include the capability
 * (`PLAN_EXCLUDES`, D-CX-7). The brake (`code-execution/brake.ts`) is the
 * deployment's own rollback: on here is necessary, never sufficient.
 *
 * The one reader of the variable and of
 * `TenantSecuritySettings.codeExecutionEnabled`
 * (`tests/guards/code-execution-switch-single-writer.test.ts`).
 */
export async function codeExecutionDecisionFor(tenant: TenantRef): Promise<CodeExecutionDecision> {
    const deployment = codeExecutionDeployment();
    // The veto reads nothing more; the plan is read before the toggle.
    if (deployment === 'OFF') return resolveCodeExecutionSwitch({ deployment, planIncludes: false, workspace: false });
    const plan = await workspacePlanIncludesCodeExecution(tenant);
    const workspace = deployment === 'UNSET' && plan ? await workspaceCodeExecutionChoice(tenant) : false;
    return resolveCodeExecutionSwitch({ deployment, planIncludes: plan, workspace });
}

/** Whether this workspace's plan includes agent code execution, for the owner's switch. */
export async function codeExecutionPlanIncludes(tenant: TenantRef): Promise<boolean> {
    return workspacePlanIncludesCodeExecution(tenant);
}
