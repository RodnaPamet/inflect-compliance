/**
 * MCP propose-not-commit WRITE tools (Epic MCP Phase 3).
 *
 * These are the ONLY MCP tools that write — and they write a PENDING PROPOSAL,
 * never a real record. Each validates the proposed content against the target
 * create-schema and sanitises it (inside `createAgentProposal`), then queues an
 * `AgentProposal`. A human approves it before the real create-usecase runs.
 *
 * One exception, of Islestone's tools alone (module 6.3e): where the workspace's
 * Owner let this agent use this tool without an approval, the proposal just
 * queued may be made at once, for the person the agent works for.
 * `makeProposalAutomatically` asks every rule of that, of the row; this file
 * only reports what came of it.
 *
 * Gating, and there are now three independent terms:
 *
 *   • the `mcp:propose` capability scope (strictly more privileged than
 *     `mcp:read`) PLUS the domain read scope — the CREDENTIAL's authority to
 *     propose. A read-only key cannot propose;
 *   • deny-by-default tool exposure — the AGENT must be granted this tool;
 *   • the create permission the equivalent human route demands, evaluated
 *     against the PRINCIPAL. `propose_risks` needs `risks.create`, the same key
 *     `POST /api/t/:slug/risks` requires.
 *
 * The third term is the one that was missing, and its absence was the confused
 * deputy in the write direction: `createAgentProposal` makes no policy
 * assertion at all, so a key minted by a READER with `mcp:propose` + `risks:read`
 * could queue a risk its principal could not create — and a human approver, who
 * sees a legitimate-looking pending proposal, then creates it for them.
 * Propose-not-commit means the agent cannot commit; it never meant the agent
 * could propose anything it liked.
 *
 * Why the PRINCIPAL and not the intersected context: a propose key carries no
 * `<domain>:write` scope by design, so `scopesToPermissions` gives it
 * `risks.create: false` and the intersection would deny every propose call ever
 * made. The credential axis for proposing is `mcp:propose`; the human axis is
 * `risks.create`. See `src/lib/agentic/agent-authority.ts`.
 *
 * No propose tool imports a create/update/delete ENTITY usecase — it only calls
 * `createAgentProposal` (the queue). This is what the `mcp-propose-coverage`
 * ratchet locks.
 */
import { z } from 'zod';

import { badRequest } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { pinFromCard } from '@/lib/agentic/policy-card-pin';
import { proposalKindNoun } from '@/lib/agentic/proposal-labels';

/**
 * EVERY FIELD a propose result carries, and nothing else (#5548).
 *
 * The engines' guarded call does not run the injection scan on a propose
 * result, because this text is built entirely here — counts, proposal ids, the
 * proposal kind and a fixed sentence — and holds no tenant- or model-authored
 * text to steer the model with. That exemption is only safe while it stays
 * true, so the result is built from this list and a test pins it: a field
 * added here is a field somebody must show is ours before the scan's absence
 * covers it. Never put item content, a rationale or a refusal reason in it.
 */
export const PROPOSE_RESULT_FIELDS = [
    'proposed',
    'quarantined',
    'kind',
    'proposalIds',
    'quarantinedProposalIds',
    'message',
] as const;

/**
 * Two more, present only where the agent made something at once (Islestone
 * module 6.3e): how many, and their proposals' ids. Counts and ids too, so the
 * exemption above covers them.
 */
export const PROPOSE_MADE_FIELDS = ['made', 'madeProposalIds'] as const;

type ProposeResultBody = { [K in (typeof PROPOSE_RESULT_FIELDS)[number]]: number | string | string[] } & {
    [K in (typeof PROPOSE_MADE_FIELDS)[number]]?: number | string[];
};
import { MODULE_PROPOSALS_IMPLEMENTED, PROCESS_MAP_PROPOSALS_IMPLEMENTED } from '@/lib/agentic/proposal-kind-rollout';
import { moduleProposalKeys } from '@/lib/agentic/module-proposal-catalogue';
import { isModuleSkillPaused } from '@/lib/agentic/module-skill-brake';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { isOfferedProposal, MODULE_PROPOSAL_ACTIONS } from '@/lib/modules/agent-proposals';
import type { ModuleProposalAction } from '@/lib/modules/agent-proposal-types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import {
    createAgentProposal,
    parseProposalPayload,
    prepareAgentProposal,
    type AgentProposalKind,
    type PreparedAgentProposal,
} from '@/app-layer/usecases/agent-proposals';

import { makeProposalAutomatically } from '@/app-layer/usecases/agent-proposal-automatic';

import {
    authorizeToolCall,
    denyToolCall,
    isToolLoadable,
    resolveOfferedTool,
    type McpInvocation,
} from '../authorize';
import {
    RpcErrorCode,
    type McpElicitationContext,
    type McpInputRequiredResult,
    type McpToolDescriptor,
    type McpToolResult,
} from '../protocol';
import { resolveFindingControlRefs } from './control-ref';
import type { McpToolAuthorization } from './types';
import { PROPOSE_TOOL_ANNOTATIONS } from '../tool-annotations';
import { PROPOSE_OR_MAKE_OUTPUT_SCHEMA, PROPOSE_OUTPUT_SCHEMA } from '../tool-output-schemas';

export interface McpProposeTool {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    kind: AgentProposalKind;
    /** Domain read scope required in addition to the `mcp:propose` capability. */
    resourceScope: { resource: string; action: 'read' };
    /**
     * The create authorization the equivalent human route demands, evaluated
     * against the PRINCIPAL. Same `assertPermission` the human route's
     * `requirePermission` calls — see the header for why the basis differs from
     * a read tool's.
     */
    authorize: McpToolAuthorization;
    /**
     * A module's propose tool (Inflect Business P11.3c3; U25): the module and
     * action each of its proposals names (kind `MODULE`), and the record as
     * its result names it. Absent on the legacy product's tools. `automatic`:
     * the module lets an agent make this one by itself where an Owner turned it
     * on (6.3e; `makeProposalAutomatically`).
     */
    moduleAction?: { readonly module: GrantedModuleId; readonly action: string; readonly itemNoun: string; readonly automatic: boolean; readonly whileItWaits?: string };
}

/** Args every propose tool accepts: 1–20 candidate items + an optional rationale. */
const proposeArgs = z
    .object({
        items: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
        rationale: z.string().max(4000).optional(),
    })
    .strict();

/**
 * How many PENDING rows a propose call would queue — one per item.
 *
 * Lives here, beside `proposeArgs`, because the 1–20 rule is this module's and
 * `runProposeTool` below is what turns each item into a row. A caller charging
 * a proposal cap needs the same number, and a second copy of the rule is how a
 * cap ends up charging the wrong unit.
 *
 * Reads the RAW args, before validation, because the caller that needs the
 * count charges BEFORE the funnel runs — the point of charging early is that a
 * refusal means nothing was queued. An uncountable shape answers ONE rather
 * than zero: a malformed propose call is still a propose call, and free is the
 * only answer a cap cannot recover from. (It will then be refused by
 * `proposeArgs` inside the funnel, having cost one — which is the safe
 * direction to be wrong in.)
 */
export function proposedItemCount(rawArgs: unknown): number {
    const items = (rawArgs as { items?: unknown } | null | undefined)?.items;
    return Array.isArray(items) ? items.length : 1;
}

function proposeInputSchema(itemNoun: string, takesRationale = true): Record<string, unknown> {
    return {
        type: 'object',
        properties: {
            items: {
                type: 'array',
                minItems: 1,
                maxItems: 20,
                description: `The candidate ${itemNoun}(s) to propose. Each is validated against the ${itemNoun} create-schema; malformed items are rejected, never queued.`,
                items: { type: 'object' },
            },
            ...(takesRationale
                ? { rationale: { type: 'string', maxLength: 4000, description: 'The agent\'s reasoning (stored encrypted, shown to the human reviewer).' } }
                : {}),
        },
        required: ['items'],
        additionalProperties: false,
    };
}

export const PROPOSE_TOOLS: McpProposeTool[] = [
    {
        name: 'propose_risks',
        description:
            'Propose one or more candidate RISKS for human approval (NOT created). ' +
            'Each item uses the risk create shape (title required; description, ' +
            'category, impact 1-10, likelihood 1-10, …). Returns the pending ' +
            'proposal ids — a human approves them before any risk is created.',
        inputSchema: proposeInputSchema('risk'),
        kind: 'RISK',
        resourceScope: { resource: 'risks', action: 'read' },
        authorize: {
            keys: ['risks.create'],
            basis: 'principal',
            mirrors: 'POST /api/t/:slug/risks',
        },
    },
    {
        name: 'propose_controls',
        description:
            'Propose one or more candidate CONTROLS for human approval (NOT ' +
            'created). Each item uses the control create shape (name required; ' +
            'description, category, status, frequency, …). Returns pending proposal ids.',
        inputSchema: proposeInputSchema('control'),
        kind: 'CONTROL',
        resourceScope: { resource: 'controls', action: 'read' },
        authorize: {
            keys: ['controls.create'],
            basis: 'principal',
            mirrors: 'POST /api/t/:slug/controls',
        },
    },
    {
        name: 'draft_policy',
        description:
            'Draft one or more POLICIES for human approval (NOT published). Each ' +
            'item uses the policy create shape (title required; description, ' +
            'category, content markdown, …). Returns pending proposal ids.',
        inputSchema: proposeInputSchema('policy'),
        kind: 'POLICY',
        resourceScope: { resource: 'policies', action: 'read' },
        authorize: {
            keys: ['policies.create'],
            basis: 'principal',
            mirrors: 'POST /api/t/:slug/policies',
        },
    },
    {
        name: 'propose_finding',
        description:
            'Propose one or more candidate FINDINGS for human approval (NOT ' +
            'created). Each item uses the finding create shape (severity, type, ' +
            'title required; type is NONCONFORMITY, OBSERVATION or OPPORTUNITY; ' +
            'description, rootCause, …). To link a control, send its controlId, or ' +
            "controlRef: the control's code or name. A controlRef that matches several " +
            'controls is put to the user to choose where the client supports it, and ' +
            'otherwise refused with the candidates. Returns pending proposal ids.',
        inputSchema: proposeInputSchema('finding'),
        kind: 'FINDING',
        // The findings domain's READ scope, like every propose tool's: a
        // propose key must never carry `findings:write`, which would let it
        // create findings over REST. It was `audits:read` until #5409; the
        // keys minted for this tool with `audits:read` were given
        // `findings:read` by data migration before and with the move.
        resourceScope: { resource: 'findings', action: 'read' },
        // The key the human route takes and `createFinding` floors on (#4574,
        // #5369), so the tool never queues a proposal its principal could not
        // approve. It named `audits.view` + write while findings had no keys
        // of their own (#5393).
        authorize: {
            keys: ['findings.create'],
            basis: 'principal',
            mirrors: 'POST /api/t/:slug/findings',
        },
    },
    {
        // #5053. Each item is ONE WHOLE MAP; `createAgentProposal` validates it
        // against `ProposedProcessMapSchema` and stores it canonical. The item
        // schema stays free-form (`{ type: 'object' }`): an item schema that
        // declares `properties` is dropped from Flue and the in-app assistant
        // by the valibot conversion. The description is therefore the model's
        // only source for the shape. `processes:read` is the domain scope (a
        // propose key must never carry `processes:write`, which could PUT maps
        // over REST); the principal needs `processes.edit`, the key both human
        // map routes take.
        name: 'propose_process_map',
        description:
            'Propose one or more PROCESS MAPS for human approval (NOT created). ' +
            'Each item is one whole map: name (required, max 200 characters), ' +
            'description (optional, max 2000), nodes: [{ nodeKey, nodeType ' +
            "'processStep' or 'decision', label (max 200), subtitle (optional, " +
            'max 200) }] (1 to 40 steps; each nodeKey unique, letters, digits, ' +
            "'-' or '_' only, at most 40 characters, e.g. 'review' or 's1', never " +
            "'Step 1' or '1.1'), edges: [{ sourceKey, targetKey, labelOverride " +
            '(optional, max 200) }] naming nodeKeys (at most 80 arrows; label the branches ' +
            "of a decision, e.g. 'Approved'). Do not send positions, controls or " +
            'automation: a map is laid out automatically and created as a draft ' +
            'only after a human approves it. You cannot see existing process maps, ' +
            'so a proposal may duplicate one. Returns the pending proposal ids.',
        inputSchema: proposeInputSchema('process map'),
        kind: 'PROCESS_MAP',
        resourceScope: { resource: 'processes', action: 'read' },
        authorize: {
            keys: ['processes.edit'],
            basis: 'principal',
            mirrors: 'POST /api/t/:slug/processes + PUT /api/t/:slug/processes/:id (processes.edit)',
        },
    },
];

/** The tools of a module's offered proposal actions: one this release only reads makes no tool, here or anywhere. */
function proposeToolsOf(moduleId: GrantedModuleId): readonly McpProposeTool[] {
    return MODULE_PROPOSAL_ACTIONS[moduleId].filter(isOfferedProposal).map((a) => moduleProposeTool(moduleId, a));
}

/** A module proposal action, as the propose tool that queues it. */
function moduleProposeTool(moduleId: GrantedModuleId, a: ModuleProposalAction): McpProposeTool {
    return {
        name: a.toolName,
        description: a.description,
        inputSchema: proposeInputSchema(a.itemNoun, !a.withholdsRationale),
        kind: 'MODULE',
        resourceScope: { resource: a.resourceScope.resource, action: a.resourceScope.action },
        authorize: { keys: moduleProposalKeys(a), basis: 'principal', mirrors: a.mirrors },
        moduleAction: { module: moduleId, action: a.action, itemNoun: a.itemNoun, automatic: a.automatic !== undefined, ...(a.whileItWaits !== undefined && { whileItWaits: a.whileItWaits }) },
    };
}

/**
 * Each module's propose tools (Inflect Business P11.3c3; U25), one per
 * proposal action the module offers (`src/lib/modules/agent-proposals.ts`).
 * Kept apart from `PROPOSE_TOOLS`, which is the legacy product's set, as the
 * module read tools are kept apart from `READ_TOOLS`.
 */
export const MODULE_PROPOSE_TOOLS: Readonly<Record<GrantedModuleId, readonly McpProposeTool[]>> = {
    CRM: proposeToolsOf('CRM'),
    ERP: proposeToolsOf('ERP'),
    PM: proposeToolsOf('PM'),
};

/**
 * The module propose tools of the modules this request's workspace holds, and
 * no other: a workspace that does not hold a module cannot resolve its tool's
 * name, so a call is a protocol error rather than a refusal, exactly as for a
 * module's read tools (`moduleReadToolsFor`). Behind this the module's keys are
 * switched off where it is not held, so the funnel refuses the call too.
 *
 * Nor does the name of a tool that stands behind a skill whose evaluation record
 * does not pass (`behindSkill`): every list, call and definition of a propose
 * tool comes from here, so to all of them the tool is not of this build.
 */
export function moduleProposeToolsFor(
    held: readonly GrantedModuleId[] | null | undefined,
): readonly McpProposeTool[] {
    return (held ?? []).flatMap((id) => MODULE_PROPOSE_TOOLS[id] ?? []).filter((t) => toolMounted(t.name));
}

/** The legacy product's propose tools and the held modules' ones: the set a call resolves from. */
export function proposeToolsFor(held: readonly GrantedModuleId[] | null | undefined): readonly McpProposeTool[] {
    return [...PROPOSE_TOOLS, ...moduleProposeToolsFor(held)];
}

/**
 * Is this propose tool switched on in this release? The PROCESS_MAP brake
 * (`PROCESS_MAP_PROPOSALS_IMPLEMENTED`) withdraws `propose_process_map` from
 * every catalogue as well as refusing the kind, so setting it back to false
 * stops an agent being offered a tool whose every call would be refused.
 * Exported so the suites that walk every propose tool follow the brake rather
 * than pin it, and setting it back stays a one-line diff.
 */
export function proposeToolReleased(tool: Pick<McpProposeTool, 'kind'>): boolean {
    if (tool.kind === 'PROCESS_MAP') return PROCESS_MAP_PROPOSALS_IMPLEMENTED;
    // The MODULE brake withdraws every module's propose tools the same way.
    if (tool.kind === 'MODULE') return MODULE_PROPOSALS_IMPLEMENTED;
    return true;
}

/**
 * The propose tools this invocation could actually LOAD: the tools offered at
 * assembly, granted in the register AND permitted by the agent's policy card,
 * and only when the credential carries the propose capability. Same reasoning
 * as the read registry's filter: a catalogue of tools that will 403 turns
 * ordinary planning into a stream of `AUTHZ_DENIED` rows and buries the signal
 * they exist for.
 *
 * The PERMISSION is not probed here, only the capability and the exposure. A
 * propose tool's key is checked against the principal, and an agent whose
 * principal cannot create risks should still be told the tool exists — the
 * refusal, when it comes, is the interesting event and belongs in the trail.
 *
 * Returns the TOOLS rather than their wire descriptors, so a second consumer —
 * the Flue driver's tool adapter, which needs each tool's `authorize` and
 * `resourceScope` to narrow further — reads the offered set from the one place
 * that computes it. Exactly the split `loadableReadTools` has next door, and
 * for the same reason: a second filter chain elsewhere is the shape that lets
 * two catalogues of the same thing disagree.
 */
export function loadableProposeTools(inv: McpInvocation): readonly McpProposeTool[] {
    const scopes = inv.ctx.apiKeyScopes;
    const mayPropose =
        !scopes ||
        scopes.includes('*') ||
        scopes.includes('mcp:*') ||
        scopes.includes('mcp:propose');
    if (!mayPropose) return [];
    return proposeToolsFor(inv.ctx.heldModules).filter((t) => proposeToolReleased(t) && isToolLoadable(inv, t.name));
}

/** `tools/list` descriptors for the loadable propose surface. */
export function listProposeToolDescriptors(inv: McpInvocation): McpToolDescriptor[] {
    return loadableProposeTools(inv).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        // A propose call queues a proposal a person decides (#6115); one an agent may make by itself (6.3e) is as
        // little destructive, since it changes, assigns or adds and deletes nothing.
        annotations: { ...PROPOSE_TOOL_ANNOTATIONS },
        outputSchema: { ...(t.moduleAction?.automatic ? PROPOSE_OR_MAKE_OUTPUT_SCHEMA : PROPOSE_OUTPUT_SCHEMA) },
    }));
}

/**
 * Whether this workspace paused a module's tool, because people here refused most of what
 * it proposed. Read at each call, since a run may be older than the pause.
 */
async function isPausedHere(inv: McpInvocation, name: string): Promise<boolean> {
    const of = moduleProposeToolsFor(inv.ctx.heldModules).find((t) => t.name === name)?.moduleAction;
    return of !== undefined && isModuleSkillPaused(inv.ctx.tenantId, of.module, of.action);
}

/** Refuse a call of a paused tool, and say why it is. */
async function refusePaused(inv: McpInvocation, name: string): Promise<never> {
    return denyToolCall(inv.ctx, 'skill_paused', {
        tool: name,
        agentId: inv.governedAgentId,
        message:
            `"${name}" is paused in this workspace, because people here refused most of what it proposed. ` +
            'Nothing was queued. It works again once an owner or administrator allows it, so do not call it again now.',
    });
}

export class McpProposeToolNotFoundError extends Error {
    readonly rpcCode = RpcErrorCode.MethodNotFound;
    constructor(name: string) {
        super(`Unknown MCP propose tool: ${name}`);
        this.name = 'McpProposeToolNotFoundError';
    }
}

/**
 * Whether this name is a propose tool of this build, a module's included,
 * whichever modules the asking workspace holds: callers route on it, and a
 * module's tool in a workspace without the module must still reach the
 * propose path, where it does not resolve.
 */
export function isProposeTool(name: string): boolean {
    return proposeToolsFor(Object.keys(MODULE_PROPOSE_TOOLS) as GrantedModuleId[]).some((t) => t.name === name);
}

/**
 * Execute a propose tool: enforce the `mcp:propose` capability + domain scope,
 * validate args, then queue one PENDING `AgentProposal` per item via
 * `createAgentProposal` (which re-validates against the create-schema +
 * sanitises). NEVER creates the real entity. Returns the pending proposal ids.
 */
export async function runProposeTool(
    inv: McpInvocation,
    name: string,
    rawArgs: unknown,
    origin?: { runId: string; stepSeq: number },
): Promise<McpToolResult> {
    // With no elicitation context nothing can answer `input_required`: an
    // ambiguous `controlRef` is refused with its candidates instead.
    const result = await runProposeToolAskingUser(inv, name, rawArgs, undefined, origin);
    if ('resultType' in result) throw new Error('input_required without an elicitation context');
    return result;
}

/** What the agent reads when some of a call was made at once: what is done, what waits, and what was held back. */
function messageOfMade(noun: string, n: { made: number; queued: number; quarantined: number }): string {
    return [
        `Made ${n.made} ${noun}(s) at once, in the name of the person this work is for: this workspace lets this agent do so without an approval. Do not make them again.`,
        ...(n.queued > 0 ? [`${n.queued} more wait for a person in the tenant's agent-proposals review queue and are not made.`] : []),
        ...(n.quarantined > 0 ? [`${n.quarantined} were QUARANTINED by the content guard and are not made.`] : []),
    ].join(' ');
}

/**
 * `runProposeTool` for a caller that can put a question to the user: the
 * `/api/mcp` route, for a stateless request that declared form elicitation
 * (#6121). The only question asked is which control a `propose_finding` item's
 * `controlRef` names, when it is ambiguous; see `control-ref.ts`.
 */
export async function runProposeToolAskingUser(
    inv: McpInvocation,
    name: string,
    rawArgs: unknown,
    elicitation: McpElicitationContext | undefined,
    /**
     * WHICH STEP OF WHICH RUN is calling, when a run is.
     *
     * Optional because this seam has three callers and only one of them is
     * inside a workflow: the static driver's PROPOSE step has a run, the direct
     * MCP route (`/api/mcp`) does not, and an agent calling a propose tool
     * outside a run is a supported path rather than a gap. Forwarded verbatim
     * to `createAgentProposal`, whose `origin` field carries the full argument
     * for why absence here is an answer and not an omission.
     */
    origin?: { runId: string; stepSeq: number },
): Promise<McpToolResult | McpInputRequiredResult> {
    // 0. LOAD the tool through this invocation's pinned manifest rather than
    //    straight out of `PROPOSE_TOOLS` — the same door `runReadTool` uses, for
    //    the same reason. See `resolveOfferedTool` and `loadable-tools.ts`.
    //    A paused one is in no list, so whoever began after the pause was not
    //    offered it: it is loaded all the same, to be refused below by name.
    const paused = await isPausedHere(inv, name);
    const from = paused ? { ...inv, offeredTools: [...inv.offeredTools, name] } : inv;
    const tool = await resolveOfferedTool(from, proposeToolsFor(inv.ctx.heldModules), name);
    if (!tool) throw new McpProposeToolNotFoundError(name);
    // A withdrawn kind is not a tool of this release (the MODULE brake).
    if (!proposeToolReleased(tool)) throw new McpProposeToolNotFoundError(name);

    const ctx = inv.ctx;

    // 1. The one gate: exposure → the `mcp:propose` capability → the domain
    //    scope → the PRINCIPAL's create permission (the same `assertPermission`
    //    the human create route runs). Exactly one audit row on refusal.
    //
    //    The policy card's budgets are NOT spent here (#5304): `charge` spends
    //    them once every item has passed its schema and the content guards, so
    //    a batch refused by its own content is not charged an action.
    const charge = await authorizeToolCall(
        inv,
        { ...tool, capability: 'propose', capabilityClass: 'propose' },
        rawArgs,
        { deferCharge: true },
    );
    // Behind the gate: a caller who may not use the tool, or an agent that is stopped, is told that.
    if (paused) await refusePaused(inv, name);

    // 2. Validate the envelope.
    const parsed = proposeArgs.safeParse(rawArgs ?? {});
    if (!parsed.success) {
        throw badRequest(`Invalid arguments for "${name}": ${parsed.error.message}`);
    }

    // 3. Queue one proposal per item (createAgentProposal validates each item
    //    against the create-schema + sanitises + GUARDS + audits). Malformed →
    //    throws. An item the agentic output guard quarantines is written as a
    //    terminal QUARANTINED row and never enters the review queue.
    //
    //    ALL OR NOTHING (#5304). The loop used to write as it went, so a third
    //    item that failed its schema or a content guard failed the call after
    //    the first two were already PENDING; the agent saw a failure with no
    //    ids and resent all three, and reviewers got the first two twice. So
    //    every item is checked against its schema, then PREPARED (sanitised and
    //    guarded, once each, with the guards' own audit rows), before any is
    //    written, and a batch with an item refused at either step queues
    //    nothing and is not charged.
    // 2b. A finding item may name its control by code or name (#6121). Resolved
    //     through `search_controls` and its own gate; an ambiguous name is put
    //     to the user when the client can be asked, and refused with the
    //     candidates when it cannot. Nothing is charged or written before it.
    let items = parsed.data.items;
    if (tool.kind === 'FINDING' && items.some((item) => 'controlRef' in item)) {
        const refs = await resolveFindingControlRefs(inv, items, elicitation);
        if (refs.kind === 'input_required') return refs.result;
        items = refs.items;
    }
    items.forEach((item, index) => {
        try {
            parseProposalPayload(tool.kind, 'CREATE', item, tool.moduleAction);
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            throw badRequest(
                `Item ${index + 1} of ${items.length} for "${name}" is invalid, so none of the ${items.length} was proposed: ${reason}`,
            );
        }
    });
    const prepared: PreparedAgentProposal[] = [];
    try {
        for (const item of items) {
            prepared.push(
                await prepareAgentProposal(ctx, {
                    kind: tool.kind,
                    ...(tool.moduleAction
                        ? { moduleAction: { module: tool.moduleAction.module, action: tool.moduleAction.action } }
                        : {}),
                    payload: item,
                    rationale: parsed.data.rationale ?? null,
                    // The version that ALLOWED this call, taken from the invocation the
                    // gate above authorized — not re-read from the card here. A re-read
                    // would answer "what is in force now", which is a different claim
                    // and is not what this proposal executed under; between the gate and
                    // this line an operator can have edited the card.
                    policyCardVersion: pinFromCard(inv.policyCard?.inForce ?? null),
                    // The step that produced it, when a step did. Every item in this
                    // loop shares one origin — they came from one `buildItems` on one
                    // step — so a run's step can legitimately own several proposals,
                    // which is precisely why `stepSeq` carries no unique constraint.
                    origin,
                    // The assistant's own call: the row then names who asked.
                    ...(inv.askedInAssistant ? { askedInAssistant: true as const } : {}),
                }),
            );
        }
    } catch (err) {
        // The refusal stands, and nothing joins the review queue. An earlier
        // item the output guard QUARANTINED is still written, as it was before
        // the batch became all-or-nothing: that row, its audit entry, the bell
        // and the breaker count are the evidence of an injection attempt, and
        // they never reach a reviewer, so they cannot be reviewed twice.
        for (const evidence of prepared.filter((p) => p.quarantined)) {
            await createAgentProposal(ctx, evidence).catch((writeErr: unknown) => {
                logger.warn('a quarantined proposal from a refused batch was not recorded', {
                    component: 'mcp-propose',
                    tool: tool.name,
                    error: writeErr instanceof Error ? writeErr.message : 'non-Error thrown',
                });
            });
        }
        throw err;
    }

    // Every item passed: spend the policy card's budgets now. This can still
    // refuse (the daily budget), so it runs before anything is written.
    await charge();

    const queued: string[] = [];
    const quarantined: string[] = [];
    const made: string[] = [];
    for (const item of prepared) {
        const proposal = await createAgentProposal(ctx, item);
        if (proposal.status === 'QUARANTINED') quarantined.push(proposal.id);
        // An action an agent may make by itself (6.3e) is asked about as soon as
        // it is a proposal like any other; every other one waits, unasked.
        else if (tool.moduleAction?.automatic && (await makeProposalAutomatically(ctx, proposal.id)).made) made.push(proposal.id);
        else queued.push(proposal.id);
    }

    // The result reports the two counts SEPARATELY. It used to hard-code
    // `status: 'PENDING'` for the whole batch, which is now a claim the seam
    // cannot make — and reporting a quarantined item as pending would tell the
    // agent (and any human reading a run transcript) that a record is waiting
    // for review when nothing is.
    //
    // Rule ids are deliberately NOT returned. The count is what an honest
    // client needs; the ids are what an attacker would use to tune a payload,
    // and they are already in the audit trail where a responder can read them.
    // The noun is ours either way: the kind's, or the module action's own.
    const noun = tool.moduleAction?.itemNoun ?? proposalKindNoun(tool.kind);
    const said =
        made.length > 0
            ? messageOfMade(noun, { made: made.length, queued: queued.length, quarantined: quarantined.length })
            : quarantined.length === 0
              ? `Proposed ${queued.length} ${noun}(s), pending human approval in the tenant's agent-proposals review queue. Nothing was created.`
              : `Proposed ${queued.length} ${noun}(s) for human approval; ${quarantined.length} were QUARANTINED by the content guard and did NOT enter the review queue. Nothing was created.`;
    // The action's own fixed sentence about one that waits, where one does.
    const waits = queued.length > 0 ? tool.moduleAction?.whileItWaits : undefined;
    const message = waits === undefined ? said : `${said} ${waits}`;

    const answered: McpToolResult = {
        content: [
            {
                type: 'text',
                text: JSON.stringify(
                    {
                        // Typed by PROPOSE_RESULT_FIELDS: a key outside it is a
                        // compile error (#5548).
                        proposed: queued.length,
                        quarantined: quarantined.length,
                        kind: tool.kind,
                        proposalIds: queued,
                        quarantinedProposalIds: quarantined,
                        ...(made.length > 0 ? { made: made.length, madeProposalIds: made } : {}),
                        // NO scalar `status` (#3900). It was `'PENDING'`
                        // unconditionally, so a batch in which EVERY item was
                        // quarantined reported itself as pending human review
                        // when nothing was waiting — on the external-agent
                        // surface, where the reader is a machine taking the
                        // obvious field at its word.
                        //
                        // The comment above already said this was fixed. The
                        // `message` was; the structured field was left behind,
                        // and the structured field is the one that gets read.
                        //
                        // Not made conditional either: one status for a BATCH
                        // is the category error — "for the whole batch" is
                        // exactly the claim this seam cannot make, and no
                        // scalar can express the mixed case. The two counts and
                        // the two id arrays say everything, including that one.
                        // A client reading `status` now gets `undefined`
                        // instead of a confident wrong value, which is the
                        // trade the metric reporters make for the same reason.
                        message,
                    } satisfies ProposeResultBody,
                    null,
                    2,
                ),
            },
        ],
    };
    // The same body as an object, which `PROPOSE_OUTPUT_SCHEMA` describes (#6116).
    return { ...answered, structuredContent: JSON.parse(answered.content[0].text) as Record<string, unknown> };
}
