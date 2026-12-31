/**
 * Agent tool exposure — usecase. Granting an agent a tool, and taking it back.
 *
 * ## Why this is a privileged action with its own key
 *
 * A grant is the difference between an agent that can read the risk register and
 * one that cannot. `admin.agent_registry` decides WHETHER an agent may act at
 * all; `admin.agent_tool_exposure` decides WHAT it may reach. The second flag
 * moves whenever somebody wires up an automation, and folding it into the first
 * would have made every routine "let it read tasks too" carry the authority to
 * admit an agent nobody had scored. The route enforces the key, so a denial
 * writes a hash-chained `AUTHZ_DENIED` row — a usecase throw records nothing,
 * which is the whole of Epic D.3.
 *
 * ## Five refusals, and why each is here rather than in the database
 *
 *   • UNKNOWN TOOL. Validated against the live catalogue
 *     (`src/lib/mcp/tool-catalogue.ts`) rather than a DB enum, because a tool is
 *     a piece of code that ships with a deploy and an `ALTER TYPE` mid-rolling-
 *     deploy is the failure the `@@map("WorkItem*")` pins already record. A
 *     grant naming a tool that later DISAPPEARS is inert, which is the right
 *     direction — nothing can call a tool that is gone.
 *   • AGENT NOT IN THIS TENANT. The composite FK makes a cross-tenant grant
 *     unrepresentable, but Postgres runs FK checks as the table owner and so
 *     bypasses row security: the constraint would be satisfied by another
 *     tenant's agent id. Resolved INSIDE the tenant transaction instead, the
 *     same fix `createApiKey` needed for its agent binding.
 *   • RETIRED AGENT. Granting a tool to an agent whose file is closed is a
 *     configuration error that would otherwise sit in the register looking
 *     deliberate. SUSPENDED is deliberately still grantable: suspension is a
 *     reversible kill switch, and an operator preparing an agent to come back
 *     should not have to un-suspend it first to fix its tool list.
 *   • A TOOL THE ASSESSED TIER CANNOT REACH. See `assertGrantWithinTier` below.
 *     The granted-tool count is NOT a scorer input, so a grant cannot be
 *     answered by re-scoring the agent the way an axis widening is — the rung
 *     the tool requires, against the rung the tier permits, is what bounds it.
 *   • A TOOL THAT REACHES FURTHER THAN THE AGENT'S DECLARED DATA AXIS. See
 *     `assertGrantWithinDeclaredDataScope` below. Same shape, second axis.
 */
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { EXTERNAL_TOOL_PREFIX, isExternalToolName } from '@/lib/mcp/external-tool-name';
import { a2aSendConnectionId, a2aSendToolName } from '@/lib/agentic/a2a/send-tool';
import { A2A_PEER_PROVIDER_ID } from '@/app-layer/integrations/providers/a2a-peer-provider';
import {
    isKnownMcpTool,
    isModuleProposeTool,
    isRunBoundTool,
    mcpToolCapabilityClass,
    moduleOfMcpTool,
    MCP_RUN_BOUND_TOOL_NAMES,
    MCP_TOOL_NAMES,
    RUN_CODE_TOOL,
} from '@/lib/mcp/tool-catalogue';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { codeExecutionDecisionFor } from '@/lib/agentic/agent-switches-policy';
import { assertCodeExecutionOn } from '@/lib/agentic/code-execution/switch';
import { baseDataScopeForTool } from '@/lib/mcp/tool-data-scope';
import {
    AUTONOMY_REQUIRED_BY_CAPABILITY,
    ceilingForRiskTier,
    resolveAutonomyCeiling,
    riskTierCeilingFor,
    requiredAutonomyFor,
    DENY_CEILING,
} from '@/lib/agentic/autonomy-ceiling';
import { dataScopeWithinCard } from '@/lib/agentic/policy-card';
import { isAgentRetiredDbRefusal } from '@/lib/agentic/agent-retirement';
import type { AgentDataAccessScope } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';

import { assertCanRead } from '../policies/common';
import { assertAgentGovernanceWrite } from '../policies/agent-governance.policies';
import { logEvent } from '../events/audit';
import { RegisteredAgentToolRepository } from '../repositories/RegisteredAgentToolRepository';
import { reassessAgentAfterChangeInTx } from './agent-risk-assessment';
import { automaticObstacles, automaticToolNames } from './agent-tool-automatic';
import { assertGrantWithinAuditorRemit } from './auditor-remit';
// PURE DATA, and that is why this import is safe here: `runtime-tools.ts`
// holds no value import of `@flue/runtime`, which is ESM-only and would not
// load in this Prisma-reaching graph. Same discipline as
// `refused-capabilities.ts`.
import { FLUE_RUNTIME_TOOLS, type RuntimeToolCondition } from '@/lib/agentic/flue/runtime-tools';
// The Tool Runner engine's twin (Step 2d), pure data for the same reason.
import { TOOL_RUNNER_SUPPLIED_TOOLS } from '@/lib/agentic/tool-runner/supplied-tools';
import { AgentToolGrantSchema } from '../schemas/agent-registry.schemas';
import type { RequestContext } from '../types';

/** The engines that supply tools of their own, and the list each reports. */
const ENGINE_SUPPLIED_TOOLS = [
    { engine: 'flue', tools: FLUE_RUNTIME_TOOLS },
    { engine: 'tool-runner', tools: TOOL_RUNNER_SUPPLIED_TOOLS },
] as const;

/**
 * Every engine's own tools, ONE ROW PER NAME, naming the engines that supply it
 * (Step 2d). `activate_skill` is supplied by Flue's runtime and by the Tool
 * Runner engine alike, under the same condition; its row carries both
 * engines' sentences, because what bounds it is said by each engine.
 */
export function engineSuppliedTools(): Array<{
    name: string;
    appearsWhen: RuntimeToolCondition;
    boundedBy: string;
    engines: string[];
}> {
    const rows = new Map<string, { name: string; appearsWhen: RuntimeToolCondition; boundedBy: string; engines: string[] }>();
    for (const { engine, tools } of ENGINE_SUPPLIED_TOOLS) {
        for (const t of tools) {
            const row = rows.get(t.name);
            if (!row) {
                rows.set(t.name, { name: t.name, appearsWhen: t.appearsWhen, boundedBy: t.boundedBy, engines: [engine] });
                continue;
            }
            // The wider condition wins: a row must never say a tool arrives
            // less often than one engine hands it over.
            if (t.appearsWhen === 'always') row.appearsWhen = 'always';
            row.boundedBy = `${row.boundedBy} ${t.boundedBy}`;
            row.engines.push(engine);
        }
    }
    return [...rows.values()];
}

/**
 * Resolve the agent inside the tenant transaction. See the header for why the
 * foreign key is not allowed to be the check.
 */
async function assertAgentGrantable(db: PrismaTx, ctx: RequestContext, agentId: string) {
    const agent = await db.registeredAgent.findFirst({
        where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
        // `dataAccessScope` is selected because it BOUNDS a grant, not merely
        // because it describes the agent — see
        // `assertGrantWithinDeclaredDataScope`.
        // `autonomyLevel` is selected because the EFFECTIVE ceiling is the
        // minimum of it and the tier cap — `assertGrantWithinTier` below checks
        // only the tier, so this is the term that makes a grant inert without
        // any refusal having been possible at grant time.
        select: {
            id: true,
            status: true,
            riskTier: true,
            dataAccessScope: true,
            autonomyLevel: true,
            // An auditor holds only read tools and `propose_finding` (#3676).
            isAuditor: true,
        },
    });
    // Same shape whether absent or foreign, so a caller learns nothing about
    // another tenant's id space.
    if (!agent) throw notFound('Registered agent not found');
    if (agent.status === 'RETIRED') {
        // Permanent since #3698: retirement dropped every grant the agent held
        // and cannot be undone, so there is nothing to list and nothing to
        // grant. The trail of what it could reach is the retirement's audit row.
        throw badRequest(RETIRED_AGENT_TOOLS_MESSAGE);
    }
    return agent;
}

const RETIRED_AGENT_TOOLS_MESSAGE =
    'This agent is retired. Retirement is permanent and takes away what the ' +
    'agent may reach, so there is nothing here to list or change.';

export async function listAgentTools(ctx: RequestContext, agentId: string) {
    assertCanRead(ctx);
    // `run_code` is grantable only while this workspace lets its agents run
    // code (agent code execution, Step 4). Read before the transaction: the
    // decision reads the deployment and the settings row on its own client.
    const codeExecution = await codeExecutionDecisionFor({ tenantId: ctx.tenantId });
    return runInTenantContext(ctx, async (db) => {
        const agent = await assertAgentGrantable(db, ctx, agentId);
        const tools = await RegisteredAgentToolRepository.listForAgent(db, ctx, agentId);

        // ── EXTERNAL TOOLS ARE GRANTABLE ONCE BASELINED, AND NOT BEFORE ─────
        //
        // Read from the PIN TABLE, never from a live `tools/list`. Two reasons,
        // and the second is the point:
        //
        //   · a catalogue fetch here would put a third party's uptime in the
        //     path of this page, and a dead server would empty the list rather
        //     than report itself.
        //   · grantability would otherwise mean "whatever that server
        //     advertises right now" — a set its operator can change between two
        //     page loads. A pin is a definition somebody here looked at and
        //     accepted, which is the only version of "available" an operator
        //     can be held to.
        //
        // So the ordering is load-bearing: baseline, then grant. An unbaselined
        // external tool is not offered, and a grant cannot be made for it.
        const externalPins = await db.mcpToolManifestPin.findMany({
            where: {
                tenantId: ctx.tenantId,
                toolName: { startsWith: EXTERNAL_TOOL_PREFIX },
            },
            // Bounded, and above any catalogue an operator could review: the
            // cap on one connection's catalogue is 250.
            take: 1000,
            orderBy: { toolName: 'asc' },
            select: { toolName: true },
        });
        // ── AND THE A2A SENDS, GRANTABLE ONCE THE PEER IS PINNED (#3679) ────
        //
        // The send tool's definition is Inflect's own; what a person must have
        // reviewed is the PEER'S CARD. So a send is grantable for an `a2a-peer`
        // connection whose peer carries a pin a person approved — the A2A
        // counterpart of "baseline, then grant". The live card is compared at
        // every assembly and every send; this is only what may be granted.
        const a2aSends = await grantableA2aSendTools(db, ctx);
        const available = [
            // A module's tools only where the workspace holds the module
            // (P11.3c): the offer never includes them elsewhere, and neither
            // does the grant (`grantAgentTool`).
            ...MCP_TOOL_NAMES.filter((n) => moduleToolHeld(ctx, n) && !closedProposeTool(n)),
            // A tool an engine binds to a run: `run_code` only while the
            // code-execution switch is on (`grantAgentTool` refuses it
            // otherwise); `recall_memory` always (agent memory, Step 5): a grant
            // gives nothing until a profile version that recalls names it, and
            // the workspace's memory switch is asked at every call.
            ...MCP_RUN_BOUND_TOOL_NAMES.filter((n) => n !== RUN_CODE_TOOL || codeExecution.on),
            ...externalPins.map((p) => p.toolName).filter((n) => a2aSendConnectionId(n) === null),
            ...a2aSends,
        ];

        // ── WHICH GRANTS THE CEILING ACTUALLY PERMITS ───────────────────────
        //
        // `assertGrantWithinTier` refuses an over-tier grant when it is MADE.
        // That is not the same as no over-ceiling grant existing, for three
        // reasons, and each produces a row that looks like authority and is
        // refused on every call:
        //
        //   · AN UNSCORED AGENT IS DELIBERATELY NOT REFUSED. Preparing a DRAFT
        //     agent's tool list before assessing it is an ordinary workflow, so
        //     every grant is allowed and every one of them is currently
        //     unreachable (`DENY_CEILING`).
        //   · THE TIER CAN BE RE-ASSESSED DOWNWARD LATER. The check runs at
        //     grant time only; a re-score narrows the cap under grants already
        //     written.
        //   · THE REGISTERED AUTONOMY IS NEVER CHECKED AT ALL. That refusal
        //     compares against `ceilingForRiskTier` alone, while every call
        //     goes through `resolveAutonomyCeiling`, which ALSO mins in
        //     `agent.autonomyLevel`. An agent registered at rung 2 under a tier
        //     that caps at 6 can be granted a rung-4 tool with no complaint,
        //     and the boundary refuses it forever.
        //
        // Composed from the same helpers the boundary uses rather than
        // re-derived here: re-deriving one term is how a surface comes to
        // disagree with the gate it is describing.
        const ceiling = resolveAutonomyCeiling({
            riskTierCeiling: riskTierCeilingFor(agent),
            agentAutonomy: agent.autonomyLevel,
            // NULL, stated rather than omitted — the field is required-but-
            // nullable precisely so a caller has to say which it means. There
            // is no credential in this question: the register page asks what is
            // true of the AGENT, and a key narrows further per call.
            keyMax: null,
        });

        // Which of these an Owner may let the agent use without an approval
        // (Islestone module 6.3e), and which of its own rules ask for one all the
        // same. Asked only of an agent that holds such a tool.
        const automaticTools = automaticToolNames(ctx);
        const holdsOne = tools.some((grant) => automaticTools.includes(grant.toolName));

        return {
            agentId,
            granted: tools,
            automatic: { tools: automaticTools, obstacles: holdsOne ? await automaticObstacles(db, ctx, agentId) : [] },
            /** The full catalogue, so a UI can offer what is not yet granted. */
            available,
            /**
             * The AGENT's effective ceiling — the minimum of its registered
             * autonomy and its tier cap.
             *
             * NOT the per-call ceiling. A credential carries its own maximum
             * and `resolveAutonomyCeiling` mins that in too, so a tool within
             * this ceiling can still be refused for a particular API key. This
             * number is the one that is true of the AGENT regardless of who
             * calls it, which is the question a register page answers.
             */
            autonomyCeiling: ceiling,
            /**
             * The rung each catalogue tool requires, so a UI can compare
             * without importing the capability tables or re-deriving the
             * default-by-class rule.
             */
            requiredAutonomy: Object.fromEntries(
                available.map((name) => [
                    name,
                    requiredAutonomyFor(mcpToolCapabilityClass(name)),
                ]),
            ) as Record<string, number>,
            /**
             * WHAT THE RUNTIME HANDS A RUN THAT NOBODY GRANTED (#3569).
             *
             * This list's whole claim is an intersection — `RegisteredAgentTool`
             * allowlist ∩ API-key resource scopes ∩ autonomy ceiling, and a tool
             * absent from it is unreachable however widely the credential is
             * scoped. Measured, that claim is true of the tools THIS product
             * supplies and silent about the ones the agent runtime supplies: a
             * Flue run bound with `tools: []` still reaches the model with
             * `task`, and with `activate_skill` once it mounts a skill.
             *
             * Silent is the problem this field fixes, and the fix is to SAY so
             * rather than to change anything — the owner's decision of
             * 2026-10-15. Neither tool widens reach today, each carries the
             * sentence explaining why, and an operator asking what an agent can
             * reach now gets the same list the model gets.
             *
             * REPORTED SEPARATELY from `granted` and `available`, never merged
             * into them. A single list mixing the two would answer the question
             * with a true set and a false implication: that the register
             * decided every entry on it. The three fields answer three
             * different questions — what was granted, what could be, and what
             * arrives regardless.
             *
             * EVERY ENGINE's own tools (Step 2d), one row per name with the
             * engines that supply it: the Tool Runner engine hands a run that
             * mounts skills its own `activate_skill`, and a run of this agent
             * may be on either engine.
             *
             * NOT conditioned on whether this agent has a Flue run today. The
             * statement is about what a run OF THIS AGENT would be handed, and
             * a field that appeared only after the first run would be absent
             * exactly when somebody is deciding whether to allow one.
             */
            runtimeProvided: engineSuppliedTools(),
        };
    });
}

/**
 * ── A GRANT THE TIER COULD NEVER EXERCISE IS REFUSED ────────────────
 *
 * A granted tool is NOT an input to the risk score. `scoreAgentRisk` reads four
 * declared axes and the questionnaire; `RegisteredAgentTool` appears in none of
 * them, which is why widening the tool list — unlike widening an axis — cannot
 * be answered by re-scoring the agent. There is nothing to recompute.
 *
 * What bounds a grant instead is the rung. Every tool call goes through
 * `min(key max, registered autonomy, tier cap)` on every request, and each tool
 * declares the rung it requires. So the assessed tier already decides HOW FAR a
 * grant can reach; the grant only decides WHICH tools within that reach. That
 * is what makes granting safe without a re-score — the tier is not being
 * bypassed, it is being spent.
 *
 * This refusal closes the remaining gap, which is a configuration error rather
 * than an escalation: granting a PROPOSE tool to an agent capped at READ writes
 * a row that looks deliberate in the register and refuses at the boundary
 * forever. Same shape as the RETIRED refusal above and as
 * `assertRaiseWithinTier` in the register usecase — the error arrives where the
 * operator is asking for the thing.
 *
 * An UNSCORED agent is deliberately NOT refused here. Its ceiling is
 * `DENY_CEILING`, so on this rule every grant would fail — and preparing a
 * DRAFT agent's tool list before assessing it is an ordinary, correct workflow.
 * Activation is where the score is demanded; making the register's own
 * preparation the outage is the failure mode this subsystem keeps naming.
 */
function assertGrantWithinTier(
    agent: { riskTier: Parameters<typeof ceilingForRiskTier>[0] },
    toolName: string,
): void {
    if (agent.riskTier === null || agent.riskTier === undefined) return;

    const cap = ceilingForRiskTier(agent.riskTier);
    const required = AUTONOMY_REQUIRED_BY_CAPABILITY[mcpToolCapabilityClass(toolName)];
    if (cap !== DENY_CEILING && required <= cap) return;

    throw badRequest(
        `"${toolName}" needs autonomy ${required}, and this agent's assessed risk ` +
            `tier (${agent.riskTier}) caps it at ${cap}. Granting it would write a ` +
            `permission the tool boundary refuses on every call. Re-assess the agent ` +
            `— reducing its data access or making its actions reversible is what ` +
            `lowers the tier, and the tier is what lifts the cap.`,
    );
}

/**
 * ── AND THE SAME RULE ON THE DATA AXIS ──────────────────────────────
 *
 * `assertGrantWithinTier` above bounds a grant on AUTONOMY. Nothing bounded it
 * on DATA, and the register declares both. So an agent registered as
 * `READ_METADATA` could be granted `list_risks` — which reads tenant data on
 * every call, whatever its arguments — and the grant sat in the register looking
 * deliberate. Two things then went wrong, one at a time:
 *
 *   • THE DECLARATION WAS FALSE, AND THE SCORE WAS COMPUTED FROM IT.
 *     `dataAccessScope` is a weighted scorer input with its own tier floor. An
 *     agent that actually reads tenant data while declaring metadata is scored
 *     as the agent it is not, and comes out at a tier that buys it a higher
 *     autonomy cap. This refusal is the only thing standing between the two
 *     numbers.
 *   • THE POLICY CARD SEEDS ITS DATA CEILING FROM THIS AXIS. So the first card
 *     created for such an agent permitted a tool the card itself refuses on
 *     every call, and the agent went dark. That contradiction is now also
 *     handled where cards are made (`seedPolicyCardValue` withholds it), but a
 *     contradiction is better prevented than reported: this is the seam where
 *     an operator is asking for the thing, and where "raise the declaration" is
 *     still a live option rather than a repair.
 *
 * The BASE rung, never the maximum — the same choice `withholdingReasonForTool`
 * makes and for the same reason. `get_framework_status` bases at
 * `READ_METADATA` and only reaches tenant data with a `frameworkKey`, so a
 * metadata agent may hold it: the tool works and the wider ARGUMENT is refused
 * at the boundary. Only a base above the declaration makes the grant inert.
 *
 * UNLIKE the tier rule, this one applies to an UNSCORED agent too. That is not
 * an inconsistency: the tier is absent until somebody scores it, and refusing
 * every grant on an absent tier would make preparing a DRAFT agent impossible.
 * The data axis is DECLARED at registration and is never absent, so there is
 * nothing to wait for — and an unscored agent is precisely the one whose
 * declaration is about to be scored.
 */
function assertGrantWithinDeclaredDataScope(
    agent: { dataAccessScope: AgentDataAccessScope },
    toolName: string,
): void {
    const floor = baseDataScopeForTool(toolName);
    // Ordinal, via the ladder both the card and the boundary read. An
    // unrecognised rung on either side refuses — `dataScopeWithinCard` states
    // that fail direction, and a grant is the wrong place to guess.
    if (dataScopeWithinCard(floor, agent.dataAccessScope)) return;

    throw badRequest(
        `"${toolName}" reaches ${floor} on every call, and this agent is registered ` +
            `as reaching ${agent.dataAccessScope}. Granting it would write a permission ` +
            `the agent's own policy card refuses on every call, and would leave the ` +
            `risk score standing on a declaration the grant contradicts. Raise the ` +
            `agent's data-access scope — that re-scores it on the spot, which is the ` +
            `point — or grant a tool that stays within ${agent.dataAccessScope}.`,
    );
}

/**
 * Whether a tool is either the legacy product's or one of a module this
 * workspace holds (Inflect Business P11.3c). A module tool where the module is
 * not held is never offered (`moduleReadToolsFor`) and its key is switched off
 * (`withHeldModules`), so a grant of it would be authority nobody can reach.
 */
function moduleToolHeld(ctx: RequestContext, toolName: string): boolean {
    const moduleId = moduleOfMcpTool(toolName);
    return moduleId === null || (ctx.heldModules ?? []).includes(moduleId);
}

/**
 * A module's proposing tool whose skill has no passing evaluation record
 * (`behindSkill`, Islestone module 6.6e): no agent may be given it until there
 * is one. A search by meaning may be granted ahead of its record, as before: a
 * persona names one and gets it when it opens.
 */
function closedProposeTool(toolName: string): boolean {
    return isModuleProposeTool(toolName) && !toolMounted(toolName);
}

export async function grantAgentTool(ctx: RequestContext, agentId: string, input: unknown) {
    assertAgentGovernanceWrite(ctx, 'agent_tool_exposure');
    const { toolName } = AgentToolGrantSchema.parse(input);
    if (!moduleToolHeld(ctx, toolName)) {
        const moduleId = moduleOfMcpTool(toolName);
        throw badRequest(
            `"${toolName}" is a tool of the ${moduleId} module, which this workspace does not hold. A module's tools are granted only where the module is.`,
            { reason: 'MODULE_NOT_HELD' },
        );
    }
    if (closedProposeTool(toolName)) {
        throw badRequest(
            `"${toolName}" is granted once a model has passed the evaluation of the skill it stands behind, and none has yet.`,
            { reason: 'SKILL_NOT_EVALUATED' },
        );
    }
    // `run_code` (agent code execution, Step 4, key 3): grantable only while
    // the deployment and this workspace let its agents run code, refused by
    // name otherwise (`CODE_EXECUTION_OFF`). Revoking it is always allowed.
    // The rest of a grant's rules (the auditor remit, the tier, the data
    // axis) apply to it below as to any read tool.
    if (toolName === RUN_CODE_TOOL) await assertCodeExecutionOn({ tenantId: ctx.tenantId });

    return runInTenantContext(ctx, async (db) => {
        // ── WHAT IS GRANTABLE ───────────────────────────────────────────────
        //
        // A built-in name is grantable because this build defines it. An
        // EXTERNAL name is grantable only when a pin is on file, and the pin is
        // the whole authority: it means somebody here read that tool's
        // definition and accepted it. Without one there is nothing to grant
        // against — the description the agent would be handed is text no human
        // in this workspace has seen.
        //
        // Checked inside the tenant context because the answer is per-tenant,
        // and the prefix test runs FIRST so a nonsense name costs no query.
        if (!isKnownMcpTool(toolName) && !isRunBoundTool(toolName)) {
            if (!isExternalToolName(toolName)) {
                throw badRequest(`Unknown MCP tool "${toolName}".`);
            }
            if (a2aSendConnectionId(toolName) !== null) {
                // A send to an A2A peer (#3679): grantable only while its
                // connection names a peer a person has pinned. A manifest pin
                // on the name is NOT enough — the tool's definition is ours,
                // and the text that needed a person's review is the card.
                const grantable = await grantableA2aSendTools(db, ctx);
                if (!grantable.includes(toolName)) {
                    throw badRequest(
                        `"${toolName}" is not a send to a pinned A2A peer. Register the peer, approve `
                            + 'its card, and connect it as an a2a-peer integration before granting it.',
                    );
                }
            } else {
                const pinned = await db.mcpToolManifestPin.findUnique({
                    where: { tenantId_toolName: { tenantId: ctx.tenantId, toolName } },
                    select: { id: true },
                });
                if (!pinned) {
                    throw badRequest(
                        `"${toolName}" has no approved definition on file. Review the ` +
                            'server\'s catalogue and accept the tool definition before ' +
                            'granting it.',
                    );
                }
            }
        }

        const agent = await assertAgentGrantable(db, ctx, agentId);
        assertGrantWithinAuditorRemit(agent, toolName);
        assertGrantWithinTier(agent, toolName);
        assertGrantWithinDeclaredDataScope(agent, toolName);
        // `assertAgentGrantable` read the status unlocked, so a retirement can
        // commit between that read and this write. The insert trigger
        // `registered_agent_tool_agent_not_retired` takes FOR SHARE on the agent
        // row and refuses once it reads RETIRED, so the grant cannot land behind
        // the retirement's delete of every grant (#3698). Same answer as above.
        let granted;
        try {
            granted = await RegisteredAgentToolRepository.grant(db, ctx, agentId, toolName);
        } catch (err) {
            if (isAgentRetiredDbRefusal(err)) throw badRequest(RETIRED_AGENT_TOOLS_MESSAGE);
            throw err;
        }

        await logEvent(db, ctx, {
            action: 'AGENT_TOOL_GRANTED',
            entityType: 'RegisteredAgent',
            entityId: agentId,
            detailsJson: {
                category: 'access',
                entityName: 'RegisteredAgentTool',
                operation: 'create',
                summary: `Granted MCP tool "${toolName}" to agent ${agentId}`,
                after: { toolName, agentId },
            },
        });

        // A grant is one of the assessment's staleness triggers — the agent can
        // now reach something it could not when somebody scored it. Re-evaluated
        // in THIS transaction so the note commits with the grant that caused it,
        // and so the register never shows a fresh assessment beside a tool it
        // never saw.
        //
        // It fires on grant TIME — any grant newer than the scoring (#5304) —
        // so a swap that leaves the count unchanged is caught as well.
        //
        // It WARNS; it does not block, and here the warning is the whole of the
        // remedy available: the tools are not a scorer input, so unlike an
        // axis widening there is no tier to recompute (the reconcile below will
        // find the axes unchanged and re-score nothing). The rung check above is
        // what bounds the grant; this records that the ANSWERS — "is every tool
        // this agent holds within its reviewed blast radius" — were given before
        // it held this one.
        const staleness = await reassessAgentAfterChangeInTx(db, ctx, agentId);

        return { agentId, toolName, grantedAt: granted.createdAt, staleness };
    });
}

export async function revokeAgentTool(ctx: RequestContext, agentId: string, toolName: string) {
    assertAgentGovernanceWrite(ctx, 'agent_tool_exposure');
    return runInTenantContext(ctx, async (db) => {
        // No `assertAgentGrantable` here, deliberately: revoking must work on a
        // RETIRED agent too. Taking authority away is never the move to refuse
        // — the same reason `suspendRegisteredAgent` carries no precondition.
        const count = await RegisteredAgentToolRepository.revoke(db, ctx, agentId, toolName);
        if (count === 0) throw notFound('That tool is not granted to this agent');

        await logEvent(db, ctx, {
            action: 'AGENT_TOOL_REVOKED',
            entityType: 'RegisteredAgent',
            entityId: agentId,
            detailsJson: {
                category: 'access',
                entityName: 'RegisteredAgentTool',
                operation: 'delete',
                summary: `Revoked MCP tool "${toolName}" from agent ${agentId}`,
                before: { toolName, agentId },
            },
        });

        return { agentId, toolName, revoked: true };
    });
}

/**
 * The A2A send tools this tenant can grant: one per `a2a-peer` connection whose
 * peer is not retired and carries a pin a person approved (#3679). Bounded: a
 * tenant connects a handful of peers.
 */
async function grantableA2aSendTools(db: PrismaTx, ctx: RequestContext): Promise<string[]> {
    const connections = await db.integrationConnection.findMany({
        where: { tenantId: ctx.tenantId, provider: A2A_PEER_PROVIDER_ID },
        select: { id: true, configJson: true },
        take: 200,
    });
    const peerIds = connections
        .map((c) => ((c.configJson ?? {}) as { peerId?: unknown }).peerId)
        .filter((v): v is string => typeof v === 'string' && v !== '');
    if (peerIds.length === 0) return [];
    const pinned = await db.peerAgent.findMany({
        where: { tenantId: ctx.tenantId, id: { in: peerIds }, status: { not: 'RETIRED' }, pinRevision: { gte: 1 } },
        select: { id: true },
        take: 200,
    });
    const pinnedIds = new Set(pinned.map((p) => p.id));
    return connections
        .filter((c) => pinnedIds.has(String(((c.configJson ?? {}) as { peerId?: unknown }).peerId)))
        .map((c) => a2aSendToolName(c.id));
}
