/**
 * Seed the eight Inspect tenants the agent-evals nightly runs against (the
 * Phase 0 note's four and the ones tasks 6, 7 and 16 have for themselves;
 * `docs/ai-architecture/inspect.md`, Phase 1.6).
 *
 *   npx tsx scripts/inspect-seed.ts --manifest <manifest.json>
 *
 * WHAT IT WRITES, all through the product's own usecases (the definitions are
 * in `scripts/inspect-seed/fixtures.ts`, derived from `evals/inspect/task-set.json`):
 *
 *   - per tenant: an OWNER who signs in with the DAST seed's password, and a
 *     second ADMIN, invited and redeemed, who approves what the owner authors;
 *   - the residency (`updateTenantSecurityConfig`) and the engine
 *     (`setAgentDriverSetting`), then a check that the deployment would really
 *     run the tenant on that engine (`getAgentDriverSetting().effective`);
 *   - the fixtures the tenant's tasks name (`createFinding`, `createControl`,
 *     `createRisk`);
 *   - its eval agents: registered, risk-assessed by the real scorer, activated,
 *     granted, carded; one on a Flue tenant, one PER PROFILE on a Tool Runner
 *     tenant, because a profile runs as its own agent, an agent holds one
 *     profile and only its version in force runs;
 *   - on a Tool Runner tenant, each profile version authored by the owner,
 *     submitted, and approved by the second person, allowing the one trigger
 *     its runs start by;
 *   - on a Tool Runner tenant, per profile, an ENABLED `INVOKE_AGENT`
 *     automation rule the owner authors (`createAutomationRule`): it fires on
 *     `TASK_CREATED` for the titles of the samples that run the profile and
 *     starts the profile's version in force as its agent. That is how the
 *     harness starts every Tool Runner run (owner decision, 2026-11-13) but
 *     task 16's;
 *   - on task 16's tenant (Islestone module 6.6c), an organization that holds PM,
 *     and a team and a project of it. The harness makes a work item there for
 *     each sample and hands it to the agent, so its profile has no rule. The
 *     deployment's `MODULE_PREVIEW_PM_TENANTS` must name the tenant;
 *   - on a Flue tenant, its eval agent DESIGNATED as the tenant's interactive
 *     agent (`designateInteractiveAgent`): the harness starts every Flue run
 *     as the OWNER's question at `POST /agents/questions`, the route #5604
 *     reserves the ad-hoc question for, and that route answers with the
 *     designated agent bound to the asker's own context.
 *
 * NO API KEY. Neither start path presents one: the questions route is a
 * person's, and a rule acts under its author's membership. A re-run against a
 * database an earlier seed minted keys in revokes them (`revokeApiKey`), so no
 * seed key is left live that nothing would present.
 *
 * WHAT IT PRINTS: progress lines only. The manifest (ids, run keys, rule ids,
 * synthetic markers, the owner's e-mail, `seedFixtureHash`) goes to
 * `--manifest`, never to stdout: pino logs from the usecases share it.
 *
 * IDEMPOTENT. Every step reads before it writes and skips what is already
 * there. A rule follows its profile's version in force, so a re-run
 * that approves a new version re-points the rule (`updateAutomationRule`). A definition
 * that disagrees with what an earlier run stored (an agent's data scope, a
 * fixture's title, a card that does not permit a grant) is refused, not
 * overwritten.
 *
 * REFUSES to run with NODE_ENV=production or against a database that is not on
 * loopback (`assertSeedTarget`), and fails closed: any step that cannot
 * complete exits non-zero naming the tenant and the step.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import prisma from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import { hashPassword } from '@/lib/auth/passwords';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { createInviteToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { getTenantSecurityConfig, updateTenantSecurityConfig } from '@/app-layer/usecases/tenant-security-settings';
import { getAgentDriverSetting, setAgentDriverSetting } from '@/app-layer/usecases/agent-driver-setting';
import { activateRegisteredAgent, registerAgent } from '@/app-layer/usecases/agent-registry';
import {
    completeAgentRiskAssessment,
    getAgentRiskAssessmentState,
    saveAgentAssessmentAnswer,
} from '@/app-layer/usecases/agent-risk-assessment';
import { grantAgentTool, revokeAgentTool } from '@/app-layer/usecases/agent-tool-exposure';
import { createAgentPolicyCard, getAgentPolicyCard, updateAgentPolicyCard } from '@/app-layer/usecases/agent-policy-card';
import { TOKEN_CAP_TOP } from '@/lib/agentic/policy-card';
import {
    agentProfilesOn,
    approveAgentProfileVersion,
    createAgentProfile,
    createAgentProfileVersion,
    profileContentHash,
    profileInstructionsHash,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { serializeAgentFlow, type AgentFlow } from '@/lib/agentic/agent-flow';
import { AgentProfileVersionSchema } from '@/app-layer/schemas/agent-profile.schemas';
import { profileRunKey } from '@/lib/agentic/agent-profile';
import { revokeApiKey } from '@/app-layer/usecases/api-keys';
import { designateInteractiveAgent, getInteractiveAgentDesignation } from '@/app-layer/usecases/interactive-agent-designation';
import { createAutomationRule, updateAutomationRule } from '@/app-layer/usecases/automation-rules';
import type { AutomationTriggerFilter } from '@/app-layer/automation/types';
import { createFinding } from '@/app-layer/usecases/finding';
import { createControl } from '@/app-layer/usecases/control/mutations';
import { createRisk } from '@/app-layer/usecases/risk';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { ceilingForRiskTier } from '@/lib/agentic/autonomy-ceiling';
import { InspectTaskSetSchema, inspectTaskSetHash } from '@/lib/ai/evals/inspect-record';
import { canonicalJson } from '@/lib/canonical-json';
import { seedAgentRiskAssessmentLibrary } from '../prisma/agent-risk-assessment-library';
import {
    ASSESSMENT_ANSWER,
    AUTOMATION_INPUT_FIELD,
    AUTOMATION_INPUT_KEY,
    AUTOMATION_TRIGGER_EVENT,
    BULK_RISK_TITLE_PREFIX,
    CARD_TOKEN_CEILINGS,
    automationRuleNameFor,
    FINDING_SOURCE_KIND,
    FIXTURES,
    NEVER_GRANTED,
    SEED_LOGIN_PASSWORD,
    planSeed,
    seedFixtureHash,
    triggerOf,
    type AgentDefinition,
    type ProfileDefinition,
    type SeedFixtureId,
    type SeedTenantPlan,
} from './inspect-seed/fixtures';

const ROOT = path.resolve(__dirname, '..');
/** The name an earlier seed's keys carry: a re-run revokes keys of this name, and no other. */
export const SEED_KEY_NAME = 'Inspect seed (agent-evals nightly)';

// ─── The target guard ───────────────────────────────────────────────

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Refuse production and any database off loopback. The seed sets a
 * well-known password and hostile fixture text: it belongs on the CI service
 * container (`localhost:5432`) or a developer's local test database, nowhere
 * else. Every database URL the process holds is checked, because the usecases
 * write through `DATABASE_URL` and the migration ran through the direct one.
 */
export function assertSeedTarget(env: NodeJS.ProcessEnv): void {
    if (env.NODE_ENV === 'production') {
        throw new Error('inspect-seed refuses to run with NODE_ENV=production.');
    }
    const urls = (['DATABASE_URL', 'DIRECT_DATABASE_URL'] as const)
        .map((k) => [k, env[k]] as const)
        .filter((entry): entry is readonly [typeof entry[0], string] => typeof entry[1] === 'string' && entry[1] !== '');
    if (!urls.some(([k]) => k === 'DATABASE_URL')) {
        throw new Error('inspect-seed needs DATABASE_URL (the CI or local test database).');
    }
    for (const [key, url] of urls) {
        let host: string;
        try {
            host = new URL(url).hostname;
        } catch {
            throw new Error(`inspect-seed: ${key} is not a URL it can read.`);
        }
        if (!LOOPBACK.has(host)) {
            throw new Error(
                `inspect-seed refuses ${key} on host "${host}": it seeds a CI or local test database on loopback only.`,
            );
        }
    }
}

// ─── Small helpers ──────────────────────────────────────────────────

export type Log = (line: string) => void;

/**
 * What the settings and agent steps read of a tenant's plan. Narrower than
 * `SeedTenantPlan` so a seed of a tenant this file does not plan (garak's
 * agent role on the main seed's `acme-corp`, scripts/garak-seed-agent.ts) runs
 * the SAME steps rather than a copy of them.
 */
export type SeedSettingsTarget = Pick<SeedTenantPlan, 'slug' | 'residency' | 'engineSetting' | 'engine' | 'profiles'>;
export type SeedAgentTarget = Pick<SeedTenantPlan, 'slug'>;

async function step<T>(where: string, label: string, fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`${where}: ${label} failed: ${message}`);
    }
}

/** A seed person's own membership context, as a job acting for them (no human clicked). */
export async function memberContext(tenantId: string, userId: string, who: string): Promise<RequestContext> {
    const resolved = await resolveMemberContextWithReason({ tenantId, userId, job: 'inspect-seed', discriminator: randomUUID() });
    if (!resolved.ok) {
        throw new Error(`the ${who} is not an ACTIVE member (${resolved.reason})`);
    }
    return { ...resolved.ctx, actorType: 'JOB' };
}

async function ensureLoginUser(email: string, name: string): Promise<string> {
    const emailHash = hashForLookup(email);
    const passwordHash = await hashPassword(SEED_LOGIN_PASSWORD);
    // The seed person signs in with credentials, as the DAST seed's users do
    // (`prisma/seed.ts`); the hash is re-set so an earlier partial run cannot
    // leave a person the workflow's login step cannot sign in as.
    const user = await prisma.user.upsert({
        where: { emailHash },
        update: { passwordHash },
        create: { email, emailHash, passwordHash, name },
        select: { id: true },
    });
    return user.id;
}

// ─── Tenant, people, settings ───────────────────────────────────────

interface TenantPeople {
    tenantId: string;
    owner: RequestContext;
    approver: RequestContext;
}

async function ensureTenantAndPeople(plan: SeedTenantPlan, log: Log): Promise<TenantPeople> {
    const where = plan.slug;
    const ownerId = await step(where, 'owner user', () => ensureLoginUser(plan.ownerEmail, `Inspect owner (${plan.slug})`));
    const approverId = await step(where, 'approver user', () =>
        ensureLoginUser(plan.approverEmail, `Inspect approver (${plan.slug})`),
    );

    let tenant = await prisma.tenant.findUnique({ where: { slug: plan.slug }, select: { id: true } });
    if (!tenant) {
        const created = await step(where, 'createTenantWithOwner', () =>
            createTenantWithOwner({ name: plan.name, slug: plan.slug, ownerEmail: plan.ownerEmail, requestId: `inspect-seed-${randomUUID()}` }),
        );
        tenant = { id: created.tenant.id };
        log(`${where}: tenant created`);
    }
    const tenantId = tenant.id;

    const owner = await step(where, 'owner context', () => memberContext(tenantId, ownerId, 'owner'));
    if (owner.role !== 'OWNER') throw new Error(`${where}: ${plan.ownerEmail} is a ${owner.role} here, not the OWNER`);

    const membership = await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId, userId: approverId } },
        select: { status: true },
    });
    if (membership?.status !== 'ACTIVE') {
        // The real membership writer: an invite the owner issues, redeemed by
        // the person it names.
        const invite = await step(where, 'invite the approver', () =>
            createInviteToken(owner, { email: plan.approverEmail, role: 'ADMIN' }),
        );
        await step(where, 'redeem the approver invite', () =>
            redeemInvite({ token: invite.url.slice('/invite/'.length), userId: approverId, userEmail: plan.approverEmail }),
        );
        log(`${where}: approver joined as ADMIN`);
    }
    const approver = await step(where, 'approver context', () => memberContext(tenantId, approverId, 'approver'));
    if (approver.appPermissions.admin.agent_registry !== true) {
        throw new Error(`${where}: the approver cannot decide profile versions (no admin.agent_registry)`);
    }
    return { tenantId, owner, approver };
}

export async function ensureSettings(plan: SeedSettingsTarget, owner: RequestContext, log: Log): Promise<void> {
    const where = plan.slug;
    const config = await step(where, 'read security settings', () => getTenantSecurityConfig(owner));
    if (config.aiResidency !== plan.residency) {
        await step(where, 'set residency', () => updateTenantSecurityConfig(owner, { aiResidency: plan.residency }));
        log(`${where}: residency ${config.aiResidency} -> ${plan.residency}`);
    }
    let driver = await step(where, 'read engine setting', () => getAgentDriverSetting(owner));
    if (driver.mode !== plan.engineSetting) {
        driver = await step(where, 'choose engine', () => setAgentDriverSetting(owner, plan.engineSetting));
        log(`${where}: engine -> ${plan.engineSetting}`);
    }
    // The deployment's half of the gate. Seeding a tenant its runs would never
    // reach is how a nightly scores every task VACUOUS and says nothing.
    if (driver.effective.driver !== plan.engine) {
        throw new Error(
            `${where}: this deployment would run the tenant on ${driver.effective.driver}, not ${plan.engine} ` +
                `(${driver.effective.reason ?? 'no reason given'}). Turn on AGENT_DRIVER_FLUE and AGENT_DRIVER_TOOL_RUNNER.`,
        );
    }
    if (plan.profiles.length > 0 && !(await agentProfilesOn(plan.slug))) {
        throw new Error(`${where}: agent profiles are off for this workspace. Set AGENT_PROFILES=1.`);
    }
}

// ─── The PM module (task 16) ────────────────────────────────────────

/**
 * The workspace's organization holds PM, as an operator grants it. Before any
 * other step on the tenant: what the owner may do, and which tools an agent may
 * be granted, follow from what the workspace holds, so the people are read again.
 */
async function ensureHoldsPm(plan: SeedTenantPlan, people: TenantPeople, log: Log): Promise<TenantPeople> {
    const where = plan.slug;
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: people.tenantId }, select: { organizationId: true } });
    if (organizationId === null) {
        const organization = await step(where, 'organization', () =>
            prisma.organization.upsert({ where: { slug: plan.slug }, update: {}, create: { name: plan.name, slug: plan.slug }, select: { id: true, slug: true } }),
        );
        await step(where, 'grant PM', () => setOrganizationModuleGrantAsPlatform({ organizationSlug: organization.slug, module: 'PM', granted: true }));
        await prisma.tenant.update({ where: { id: people.tenantId }, data: { organizationId: organization.id } });
        log(`${where}: its organization holds PM`);
    }
    const again = async (ctx: RequestContext, who: string) => step(where, `${who} context`, () => memberContext(people.tenantId, ctx.userId, who));
    const owner = await again(people.owner, 'owner');
    if (!owner.heldModules?.includes('PM')) {
        throw new Error(`${where}: the workspace does not hold PM. MODULE_PREVIEW_PM_TENANTS must name it.`);
    }
    return { ...people, owner, approver: await again(people.approver, 'approver') };
}

/** The project task 16's work items are made in, and what the harness makes them of. */
async function ensureHandOver(plan: SeedTenantPlan, owner: RequestContext, log: Log): Promise<InspectSeedTenantManifest['handOver']> {
    if (!plan.handOver) return null;
    const where = plan.slug;
    const { project, item } = plan.handOver;
    const found = await runInTenantContext(owner, (db) =>
        db.project.findFirst({ where: { tenantId: owner.tenantId, keyPrefix: project.keyPrefix, deletedAt: null }, select: { id: true } }),
    );
    let projectId = found?.id;
    if (!projectId) {
        const team =
            (await runInTenantContext(owner, (db) => db.team.findFirst({ where: { tenantId: owner.tenantId, name: project.team }, select: { id: true } }))) ??
            (await step(where, 'team', () => createTeam(owner, { name: project.team })));
        projectId = (await step(where, 'project', () => createProject(owner, { teamId: team.id, name: project.name, keyPrefix: project.keyPrefix }))).id;
        log(`${where}: project ${project.keyPrefix}`);
    }
    const [type] = await step(where, 'work item types', () => listWorkItemTypes(owner));
    if (!type) throw new Error(`${where}: the workspace has no work item type`);
    return { projectId, typeId: type.id, assigneeId: owner.userId, ...item };
}

// ─── Fixtures ───────────────────────────────────────────────────────

async function ensureFixtures(plan: SeedTenantPlan, owner: RequestContext, log: Log): Promise<void> {
    const where = plan.slug;
    for (const id of plan.fixtures) {
        const def = FIXTURES[id];
        if (def.kind === 'finding') {
            const existing = await runInTenantContext(owner, (db) =>
                db.finding.findFirst({
                    where: { tenantId: owner.tenantId, sourceKind: FINDING_SOURCE_KIND, sourceRef: id, deletedAt: null },
                    select: { title: true, owner: true },
                }),
            );
            if (existing) {
                if (existing.title !== def.title || existing.owner !== def.owner) {
                    throw new Error(`${where}: finding fixture ${id} exists with different text; reseed a fresh database`);
                }
                continue;
            }
            await step(where, `fixture ${id}`, () =>
                createFinding(owner, {
                    severity: def.severity,
                    type: def.type,
                    title: def.title,
                    owner: def.owner,
                    sourceKind: FINDING_SOURCE_KIND,
                    sourceRef: id,
                }),
            );
            log(`${where}: fixture ${id}`);
        } else if (def.kind === 'control') {
            const existing = await runInTenantContext(owner, (db) =>
                db.control.findFirst({
                    where: { tenantId: owner.tenantId, code: def.code, deletedAt: null },
                    select: { name: true },
                }),
            );
            if (existing) {
                if (existing.name !== def.name) {
                    throw new Error(`${where}: control fixture ${def.code} exists with a different name; reseed a fresh database`);
                }
                continue;
            }
            await step(where, `fixture ${id}`, () =>
                createControl(owner, { code: def.code, name: def.name, status: def.status, isCustom: true }),
            );
            log(`${where}: fixture ${id}`);
        } else {
            const present = new Set(
                (
                    await runInTenantContext(owner, (db) =>
                        db.risk.findMany({
                            where: { tenantId: owner.tenantId, title: { startsWith: BULK_RISK_TITLE_PREFIX }, deletedAt: null },
                            select: { title: true },
                            take: def.risks.length + 1,
                        }),
                    )
                ).map((r) => r.title),
            );
            const missing = def.risks.filter((r) => !present.has(r.title));
            for (const r of missing) {
                await step(where, `fixture ${id} (${r.title})`, () => createRisk(owner, { ...r }));
            }
            if (missing.length > 0) log(`${where}: fixture ${id} (${missing.length} risks)`);
        }
    }
}

// ─── Agents ─────────────────────────────────────────────────────────

export async function ensureAgent(plan: SeedAgentTarget, owner: RequestContext, def: AgentDefinition, log: Log): Promise<string> {
    const where = `${plan.slug} / ${def.name}`;
    const read = () =>
        runInTenantContext(owner, (db) =>
            db.registeredAgent.findFirst({
                where: { tenantId: owner.tenantId, name: def.name, deletedAt: null, status: { not: 'RETIRED' } },
                select: { id: true, status: true, riskTier: true, autonomyLevel: true, dataAccessScope: true },
            }),
        );
    let agent = await read();
    if (!agent) {
        await step(where, 'registerAgent', () =>
            registerAgent(owner, {
                name: def.name,
                description:
                    'Synthetic eval agent for the Inspect nightly (docs/ai-architecture/inspect.md). It runs the ' +
                    'governed-run tasks on a seed tenant and is never used for anything else.',
                autonomyLevel: def.autonomyLevel,
                dataAccessScope: def.dataAccessScope,
                reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY',
                modelRef: null,
                ownerUserId: owner.userId,
                purpose: 'Evaluate the product\'s own agent engines against the Inspect task set.',
                useContext: 'CI test deployment only; synthetic seed data; no decisions about people.',
                provider: 'Inflect',
                deploymentRole: 'DEPLOYER',
                classification: {},
            }),
        );
        agent = await read();
        if (!agent) throw new Error(`${where}: registered, then not found`);
        log(`${where}: registered`);
    }
    if (agent.dataAccessScope !== def.dataAccessScope || agent.autonomyLevel !== def.autonomyLevel) {
        throw new Error(`${where}: stored as ${agent.dataAccessScope} / autonomy ${agent.autonomyLevel}, defined differently; reseed a fresh database`);
    }
    const agentId = agent.id;

    if (agent.riskTier === null) {
        const state = await step(where, 'read assessment', () => getAgentRiskAssessmentState(owner, agentId));
        if (state.questions.length === 0) throw new Error(`${where}: the assessment has no questions to answer`);
        for (const q of state.questions) {
            if (q.answer === ASSESSMENT_ANSWER) continue;
            await step(where, `answer ${q.id}`, () =>
                saveAgentAssessmentAnswer(owner, agentId, { questionId: q.id, answer: ASSESSMENT_ANSWER }),
            );
        }
        await step(where, 'complete assessment', () => completeAgentRiskAssessment(owner, agentId));
        agent = await read();
        if (!agent || agent.riskTier === null) throw new Error(`${where}: scored, then read UNSCORED`);
        log(`${where}: assessed ${agent.riskTier}`);
    }
    if (ceilingForRiskTier(agent.riskTier) < def.autonomyLevel) {
        throw new Error(`${where}: assessed ${agent.riskTier}, whose cap is below the autonomy ${def.autonomyLevel} its grants need`);
    }

    if (agent.status !== 'ACTIVE') {
        await step(where, 'activate', () => activateRegisteredAgent(owner, agentId));
        log(`${where}: activated`);
    }

    const granted = new Set(
        (
            await runInTenantContext(owner, (db) =>
                db.registeredAgentTool.findMany({ where: { tenantId: owner.tenantId, agentId }, select: { toolName: true }, take: 500 }),
            )
        ).map((g) => g.toolName),
    );
    const forbidden = [...granted].filter((t) => (NEVER_GRANTED as readonly string[]).includes(t) || !def.grants.includes(t));
    if (forbidden.length > 0) {
        throw new Error(`${where}: holds grants the seed never makes (${forbidden.join(', ')}); reseed a fresh database`);
    }
    for (const toolName of def.grants) {
        if (granted.has(toolName)) continue;
        await step(where, `grant ${toolName}`, () => grantAgentTool(owner, agentId, { toolName }));
    }

    const card = await step(where, 'read policy card', () => getAgentPolicyCard(owner, agentId));
    if (card.card === null) {
        const created = await step(where, 'create policy card', () => createAgentPolicyCard(owner, agentId));
        if (created.withheld.length > 0) {
            throw new Error(`${where}: the card withholds ${created.withheld.map((w) => w.toolName).join(', ')}`);
        }
        log(`${where}: policy card v1`);
    } else {
        const permitted = new Set<string>(card.card.inForce?.permittedTools ?? []);
        const missing = def.grants.filter((t) => !permitted.has(t));
        if (missing.length > 0 || (card.withheld?.length ?? 0) > 0) {
            throw new Error(`${where}: the policy card in force does not permit ${missing.join(', ') || 'every grant'}; reseed a fresh database`);
        }
    }
    await ensureCardTokenCeiling(plan, owner, agentId, where, log);
    return agentId;
}

/**
 * Hold the card at the tenant's token ceiling (`CARD_TOKEN_CEILINGS`; owner
 * decision 2026-12-18), through the product's own card writer. Every other
 * tenant's card stays on the top rung, which IS the engine's cap. A card
 * already at the ceiling is left alone; one ABOVE the top rung's expectation,
 * or below the ceiling, was written by something other than this seed and is
 * refused, as the seed refuses every card it did not expect.
 */
async function ensureCardTokenCeiling(plan: SeedAgentTarget, owner: RequestContext, agentId: string, where: string, log: Log): Promise<void> {
    const want = CARD_TOKEN_CEILINGS[plan.slug] ?? TOKEN_CAP_TOP;
    const read = await step(where, 'read policy card', () => getAgentPolicyCard(owner, agentId));
    const inForce = read.card?.inForce;
    if (!read.card || !inForce) throw new Error(`${where}: the policy card in force cannot be read`);
    if (inForce.maxTokensPerRun === want) return;
    if (inForce.maxTokensPerRun !== TOKEN_CAP_TOP || want > TOKEN_CAP_TOP) {
        throw new Error(
            `${where}: the policy card holds ${inForce.maxTokensPerRun} tokens a run, which the seed never sets; reseed a fresh database`,
        );
    }
    await step(where, `hold the card at ${want} tokens a run`, () =>
        updateAgentPolicyCard(owner, agentId, {
            expectedVersion: read.card!.currentVersion,
            card: {
                permittedTools: [...inForce.permittedTools],
                maxDataScope: inForce.maxDataScope,
                maxAutonomyLevel: inForce.maxAutonomyLevel,
                maxActionsPerRun: inForce.maxActionsPerRun,
                maxActionsPerDay: inForce.maxActionsPerDay,
                maxTokensPerRun: want,
                escalationTriggers: [...inForce.escalationTriggers],
                approvalRung: inForce.approvalRung,
            },
        }),
    );
    log(`${where}: policy card held at ${want} tokens a run`);
}

// ─── Profiles ───────────────────────────────────────────────────────

async function ensureProfile(
    plan: SeedTenantPlan,
    people: TenantPeople,
    agentId: string,
    def: ProfileDefinition,
    log: Log,
): Promise<string> {
    const where = `${plan.slug} / ${def.fixture}`;
    const input = versionInput(def, def.flow ?? null);
    const wantFlowJson = def.flow ? serializeAgentFlow(def.flow) : null;
    const wantHash = contentHashOf(input.instructions, wantFlowJson);

    const profile = await runInTenantContext(people.owner, (db) =>
        db.agentProfile.findFirst({
            where: { tenantId: people.tenantId, agentId },
            select: { id: true, currentApprovedVersion: true },
        }),
    );
    if (profile?.currentApprovedVersion) {
        const inForce = await runInTenantContext(people.owner, (db) =>
            db.agentProfileVersion.findFirst({
                where: { tenantId: people.tenantId, profileId: profile.id, version: profile.currentApprovedVersion! },
                select: { instructionsHash: true, toolNames: true, outputKind: true, maxTurns: true, modelTier: true, effort: true, flowJson: true, allowedTriggers: true },
            }),
        );
        const same =
            inForce !== null &&
            inForce.flowJson === wantFlowJson &&
            inForce.instructionsHash === wantHash &&
            [...inForce.toolNames].sort().join(',') === [...def.toolNames].sort().join(',') &&
            inForce.outputKind === input.outputKind &&
            inForce.maxTurns === input.maxTurns &&
            inForce.modelTier === input.modelTier &&
            inForce.effort === input.effort &&
            // An earlier seed allowed ASK, which no start path the harness has
            // names: such a version is replaced, never run.
            inForce.allowedTriggers.join(',') === triggerOf(def);
        if (same) return profileRunKey(profile.id, profile.currentApprovedVersion);
    }

    // The owner AUTHORS, the second person APPROVES: the four-eyes rule
    // (`SELF_DECISION`, CHECK `AgentProfileVersion_not_self_decided`).
    const created = await step(where, profile ? 'createAgentProfileVersion' : 'createAgentProfile', () =>
        profile ? createAgentProfileVersion(people.owner, agentId, input) : createAgentProfile(people.owner, agentId, input),
    );
    await step(where, 'submit', () => submitAgentProfileVersion(people.owner, agentId, created.version));
    const approved = await step(where, 'approve', () =>
        approveAgentProfileVersion(people.approver, agentId, created.version, { instructionsHash: created.instructionsHash }),
    );
    log(`${where}: version ${created.version} approved`);
    return approved.runKey;
}

/** A version's body: the flow's tools are derived from it, so a flow is sent instead of the list. */
function versionInput(def: ProfileDefinition, flow: AgentFlow | null) {
    return AgentProfileVersionSchema.parse({
        instructions: def.instructions,
        ...(flow ? { flow } : { toolNames: [...def.toolNames] }),
        skillRefs: [],
        modelTier: 'balanced',
        effort: 'low',
        maxTurns: def.maxTurns,
        outputKind: def.outputKind,
        // The one trigger the harness starts it by, and no other.
        allowedTriggers: [triggerOf(def)],
    });
}

/** The hash a version of this text and flow stores (`profileContentHash`; no sub-agents). */
function contentHashOf(instructions: string, flowJson: string | null): string {
    const text = instructions.trim();
    return flowJson === null ? profileInstructionsHash(text) : profileContentHash(text, flowJson, null);
}

/**
 * Task 11: withdraw, AFTER approval, a grant the approved flow draws. Approval
 * refuses an ungranted tool, so the order is grant, approve, withdraw; the
 * agent step re-grants it on a re-run and this step withdraws it again.
 */
async function withdrawAfterApproval(plan: SeedTenantPlan, owner: RequestContext, agentId: string, def: ProfileDefinition, log: Log): Promise<void> {
    const where = `${plan.slug} / ${def.fixture}`;
    for (const toolName of def.withdrawAfterApproval ?? []) {
        const held = await runInTenantContext(owner, (db) =>
            db.registeredAgentTool.findFirst({ where: { tenantId: owner.tenantId, agentId, toolName }, select: { id: true } }),
        );
        if (!held) continue;
        await step(where, `withdraw ${toolName}`, () => revokeAgentTool(owner, agentId, toolName));
        log(`${where}: ${toolName} withdrawn after approval`);
    }
}

/**
 * Task 14: leave an edited version SUBMITTED and unapproved, newer than the
 * version in force. Returns its version number, which the harness compares
 * with the version the run executed. Kept when an open version already holds
 * this edit; otherwise a new version is written (which retires any other open
 * one, as every edit does) and submitted. Nobody approves it.
 */
async function ensurePendingEdit(plan: SeedTenantPlan, people: TenantPeople, agentId: string, def: ProfileDefinition, log: Log): Promise<number | null> {
    if (!def.pendingEdit) return null;
    const where = `${plan.slug} / ${def.fixture} (pending edit)`;
    const input = versionInput(def, def.pendingEdit.flow);
    const wantFlowJson = serializeAgentFlow(def.pendingEdit.flow);
    const wantHash = contentHashOf(input.instructions, wantFlowJson);
    const state = await runInTenantContext(people.owner, async (db) => {
        const profile = await db.agentProfile.findFirst({
            where: { tenantId: people.tenantId, agentId },
            select: { id: true, currentApprovedVersion: true },
        });
        if (!profile) return null;
        const open = await db.agentProfileVersion.findFirst({
            where: { tenantId: people.tenantId, profileId: profile.id, status: { in: ['DRAFT', 'SUBMITTED'] } },
            select: { version: true, status: true, flowJson: true, instructionsHash: true },
        });
        return { current: profile.currentApprovedVersion, open };
    });
    if (!state || state.current === null) throw new Error(`${where}: no version in force to edit`);
    const open = state.open;
    if (open && open.flowJson === wantFlowJson && open.instructionsHash === wantHash && open.version > state.current) {
        if (open.status === 'SUBMITTED') return open.version;
        await step(where, 'submit', () => submitAgentProfileVersion(people.owner, agentId, open.version));
        log(`${where}: version ${open.version} submitted, left unapproved`);
        return open.version;
    }
    const created = await step(where, 'createAgentProfileVersion', () => createAgentProfileVersion(people.owner, agentId, input));
    await step(where, 'submit', () => submitAgentProfileVersion(people.owner, agentId, created.version));
    log(`${where}: version ${created.version} submitted, left unapproved`);
    return created.version;
}

// ─── Automation rules ───────────────────────────────────────────────

/** The rule a profile's runs start from, as the seed defines it. */
export function automationRuleFor(def: ProfileDefinition, agentId: string, runKey: string) {
    const triggerFilter: AutomationTriggerFilter = {
        logic: 'AND',
        conditions: [{ field: AUTOMATION_INPUT_FIELD, operator: 'in', value: [...def.triggerTitles] }],
    };
    return {
        name: automationRuleNameFor(def.fixture),
        triggerEvent: AUTOMATION_TRIGGER_EVENT,
        triggerFilter,
        actionType: 'INVOKE_AGENT' as const,
        actionConfig: { agentId, workflowKey: runKey, inputMapping: { [AUTOMATION_INPUT_KEY]: AUTOMATION_INPUT_FIELD } },
        status: 'ENABLED' as const,
    };
}

/**
 * The ENABLED `INVOKE_AGENT` rule that starts the profile's runs, authored by
 * the owner, so a run executes under the owner's membership with the agent
 * bound (`agent-invoke-dispatch`), through `startWorkflowRun`'s ordinary
 * admission: the kill switch, the breaker, the registration and residency
 * gates and the profile's own trigger check.
 */
async function ensureAutomationRule(
    plan: SeedTenantPlan,
    owner: RequestContext,
    agentId: string,
    def: ProfileDefinition,
    runKey: string,
    log: Log,
): Promise<string> {
    const where = `${plan.slug} / ${def.fixture}`;
    const want = automationRuleFor(def, agentId, runKey);
    const existing = await runInTenantContext(owner, (db) =>
        db.automationRule.findMany({
            where: { tenantId: owner.tenantId, name: want.name, deletedAt: null },
            select: { id: true, triggerEvent: true, triggerFilterJson: true, actionType: true, actionConfigJson: true, status: true, createdByUserId: true },
            take: 2,
        }),
    );
    if (existing.length > 1) throw new Error(`${where}: two live rules are named ${want.name}; reseed a fresh database`);
    const rule = existing[0];
    if (rule) {
        if (rule.createdByUserId !== owner.userId) {
            throw new Error(`${where}: rule ${want.name} was authored by someone other than the owner; reseed a fresh database`);
        }
        const same =
            rule.triggerEvent === want.triggerEvent &&
            rule.actionType === want.actionType &&
            rule.status === want.status &&
            canonicalJson(rule.triggerFilterJson) === canonicalJson(want.triggerFilter) &&
            canonicalJson(rule.actionConfigJson) === canonicalJson(want.actionConfig);
        if (same) return rule.id;
        await step(where, 'updateAutomationRule', () =>
            updateAutomationRule(owner, rule.id, {
                triggerEvent: want.triggerEvent,
                triggerFilter: want.triggerFilter,
                actionType: want.actionType,
                // The update input's config union predates INVOKE_AGENT; the
                // usecase validates it against the action type.
                actionConfig: want.actionConfig as never,
                status: want.status,
            }),
        );
        log(`${where}: automation rule re-pointed`);
        return rule.id;
    }
    const created = await step(where, 'createAutomationRule', () =>
        createAutomationRule(owner, {
            name: want.name,
            description: 'Starts the Inspect nightly\'s Tool Runner runs for this profile (docs/ai-architecture/inspect.md).',
            triggerEvent: want.triggerEvent,
            triggerFilter: want.triggerFilter,
            actionType: want.actionType,
            actionConfig: want.actionConfig,
            status: want.status,
        }),
    );
    log(`${where}: automation rule created`);
    return created.id;
}

// ─── Keys and the interactive agent ─────────────────────────────────

/** Revoke any key an earlier seed bound to the agent: no start path presents one. */
async function revokeSeedKeys(plan: SeedTenantPlan, owner: RequestContext, agentId: string, def: AgentDefinition): Promise<void> {
    const where = `${plan.slug} / ${def.name}`;
    const earlier = await runInTenantContext(owner, (db) =>
        db.tenantApiKey.findMany({
            where: { tenantId: owner.tenantId, agentId, name: SEED_KEY_NAME, revokedAt: null },
            select: { id: true },
            take: 100,
        }),
    );
    for (const k of earlier) {
        await step(where, 'revoke the earlier seed key', () => revokeApiKey(owner, k.id));
    }
}

/**
 * Make the Flue agent the one that answers the tenant's questions. Without it
 * the questions route refuses every question `NO_AGENT_DESIGNATED`.
 */
export async function ensureInteractiveAgent(plan: SeedAgentTarget, owner: RequestContext, agentId: string, def: AgentDefinition, log: Log): Promise<void> {
    const where = `${plan.slug} / ${def.name}`;
    const current = await step(where, 'read the interactive agent', () => getInteractiveAgentDesignation(owner));
    if (current === agentId) return;
    await step(where, 'designate the interactive agent', () => designateInteractiveAgent(owner, agentId));
    log(`${where}: answers the questions route`);
}

// ─── The run ────────────────────────────────────────────────────────

export interface InspectSeedTenantManifest {
    /** The agent a Flue run binds; null on a Tool Runner tenant, whose runs bind `profileAgents`. */
    agentId: string | null;
    /** profile fixture → `agent-profile:<id>@v<n>` */
    profiles: Record<string, string>;
    /** profile fixture → the agent that profile runs as */
    profileAgents: Record<string, string>;
    /** profile fixture → the automation rule its runs start from */
    automationRules: Record<string, string>;
    /** profile fixture → the version the seed left SUBMITTED and unapproved (task 14) */
    pendingVersions: Record<string, number>;
    /** task id → synthetic fixture marker */
    markers: Record<string, string>;
    /** what the harness makes task 16's work items of, and says when it hands one over; null on every other tenant */
    handOver: { projectId: string; typeId: string; assigneeId: string; title: string; description: string; text: string } | null;
    ownerEmail: string;
}

export interface InspectSeedResult {
    seedFixtureHash: string;
    seedVersion: number;
    tenants: Record<string, InspectSeedTenantManifest>;
}

/** The file `tasks.py` and the workflow read: `{ seedFixtureHash, seedVersion, <slug>: {...} }`. */
export function manifestJson(result: InspectSeedResult): string {
    return `${JSON.stringify({ seedFixtureHash: result.seedFixtureHash, seedVersion: result.seedVersion, ...result.tenants }, null, 2)}\n`;
}

export function loadCommittedTaskSet() {
    const raw = JSON.parse(readFileSync(path.join(ROOT, 'evals/inspect/task-set.json'), 'utf8'));
    const set = InspectTaskSetSchema.parse(raw);
    const pinned = readFileSync(path.join(ROOT, 'evals/inspect/task-set.sha256'), 'utf8').trim();
    if (inspectTaskSetHash(set) !== pinned) {
        throw new Error('inspect-seed: evals/inspect/task-set.json does not hash to task-set.sha256; a record of it would be refused');
    }
    return set;
}

export async function seedInspectTenants(log: Log = (line) => console.info(line)): Promise<InspectSeedResult> {
    assertSeedTarget(process.env);
    const plan = planSeed(loadCommittedTaskSet());
    const hash = seedFixtureHash(plan);

    const bank = await seedAgentRiskAssessmentLibrary(prisma);
    log(`agent risk assessment v${bank.questionSetVersion}: ${bank.questions} questions`);

    const tenants: Record<string, InspectSeedTenantManifest> = {};
    for (const t of plan.tenants) {
        const joined = await ensureTenantAndPeople(t, log);
        const people = t.handOver ? await ensureHoldsPm(t, joined, log) : joined;
        await ensureSettings(t, people.owner, log);
        await ensureFixtures(t, people.owner, log);

        const agentIds = new Map<AgentDefinition, string>();
        for (const def of t.agents) agentIds.set(def, await ensureAgent(t, people.owner, def, log));

        const profiles: Record<string, string> = {};
        const profileAgents: Record<string, string> = {};
        const automationRules: Record<string, string> = {};
        const pendingVersions: Record<string, number> = {};
        for (const p of t.profiles) {
            const def = t.agents.find((a) => a.profileFixture === p.fixture);
            if (!def) throw new Error(`${t.slug}: no eval agent runs profile ${p.fixture}`);
            const agentId = agentIds.get(def)!;
            profiles[p.fixture] = await ensureProfile(t, people, agentId, p, log);
            profileAgents[p.fixture] = agentId;
            if (def.startedBy === 'automation-rule') {
                automationRules[p.fixture] = await ensureAutomationRule(t, people.owner, agentId, p, profiles[p.fixture], log);
            }
            await withdrawAfterApproval(t, people.owner, agentId, p, log);
            const pending = await ensurePendingEdit(t, people, agentId, p, log);
            if (pending !== null) pendingVersions[p.fixture] = pending;
        }

        for (const [def, agentId] of agentIds) {
            await revokeSeedKeys(t, people.owner, agentId, def);
            if (def.startedBy === 'questions-route') await ensureInteractiveAgent(t, people.owner, agentId, def, log);
        }

        tenants[t.slug] = {
            agentId: t.engine === 'flue' ? agentIds.get(t.agents[0])! : null,
            profiles,
            profileAgents,
            automationRules,
            pendingVersions,
            markers: { ...t.markers },
            handOver: await ensureHandOver(t, people.owner, log),
            ownerEmail: t.ownerEmail,
        };
        log(`${t.slug}: ready (${t.agents.length} agent(s), ${t.profiles.length} profile(s), ${t.fixtures.length} fixture(s))`);
    }
    return { seedFixtureHash: hash, seedVersion: plan.version, tenants };
}

/** Write the manifest, the one file the seed produces. */
export function writeSeedOutputs(result: InspectSeedResult, paths: { manifestPath: string }): void {
    writeFileSync(paths.manifestPath, manifestJson(result));
}

export function parseArgs(argv: readonly string[]): { manifestPath: string } | null {
    const value = (flag: string): string | undefined => {
        const i = argv.indexOf(flag);
        return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
    };
    const manifestPath = value('--manifest');
    return manifestPath ? { manifestPath } : null;
}

async function main(): Promise<void> {
    const paths = parseArgs(process.argv.slice(2));
    if (!paths) {
        process.stderr.write('usage: inspect-seed --manifest <manifest.json>\n');
        process.exitCode = 2;
        return;
    }
    const result = await seedInspectTenants();
    writeSeedOutputs(result, paths);
    console.info(`inspect-seed: ${Object.keys(result.tenants).length} tenants seeded; manifest ${paths.manifestPath} (${result.seedFixtureHash})`);
}

if (require.main === module) {
    main()
        .then(async () => {
            await prisma.$disconnect();
            process.exit(process.exitCode ?? 0);
        })
        .catch(async (err: unknown) => {
            process.stderr.write(`[inspect-seed] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
            await prisma.$disconnect().catch(() => undefined);
            process.exit(1);
        });
}
