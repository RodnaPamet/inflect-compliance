/**
 * The agent POLICY CARD — usecase. Creating one, and widening or narrowing it.
 *
 * ## What a card is for
 *
 * 1/10 registered the agent, 2/10 bounded its credential, 3/10 scored it. All
 * three produce RECORDS, and a record does not stop anything. A policy card is
 * the same governance written so that a machine reads it at the tool boundary
 * before the tool runs — permitted tools, a data rung, an autonomy rung, a
 * per-run and a per-day action budget, which refusals to escalate on, and how
 * many humans must sign what the agent proposes.
 *
 * ## Five refusals, and why each is here rather than at the boundary
 *
 *   • A RETIRED AGENT (#3698). Retirement freezes the card at the version in
 *     force: no create and no edit is written for an agent that can no longer
 *     act, and the history stays readable. See `assertCardNotFrozen`.
 *
 *   • UNSCORED AGENT. `defaultPolicyCardForRiskTier` already says what a card
 *     opens at for an unassessed agent — nothing, on every axis — and its
 *     `assessmentRequired` flag exists precisely so this usecase can refuse to
 *     save it. A card full of zeroes is indistinguishable, in the register, from
 *     a card somebody deliberately narrowed, and the operator's next question
 *     ("why is this agent refusing everything?") has a different answer in each
 *     case. Refusing the save keeps the two apart.
 *
 *   • A DECLARATION THE BOUNDARY WOULD REFUSE ON EVERY CALL. A card permitting
 *     `propose_risks` while capping autonomy at 1, or permitting a tool that
 *     reads tenant data while capping the data rung at metadata, is a
 *     configuration error that sits in the register looking deliberate. Same
 *     shape as `assertGrantWithinTier` in the tool-exposure usecase and
 *     `assertRaiseWithinTier` in the register: the error arrives where the
 *     operator is asking for the thing, not six hours later in an audit row.
 *
 *   • A WIDENING OF MORE THAN ONE RUNG. `checkLadderStep` — see `policy-card.ts`
 *     for why the shape is the identity write ladder's and why narrowing is
 *     never restricted.
 *
 *   • A WIDENING PAST A BOUND SET ELSEWHERE — the assessed tier's autonomy cap
 *     (`assertAutonomyRaiseWithinTier`) and the register's own data-access
 *     declaration (`assertDataScopeRaiseWithinDeclaration`). The two bounds are
 *     not symmetric at the boundary: autonomy is clamped there on every call,
 *     while the register's data axis is read at SEED time and nowhere else, so
 *     a card widened past it is a widening the boundary HONOURS. Both refusals
 *     judge the MOVE rather than the resulting value, because a card already
 *     above either bound is reached by a re-assessment or a narrowed
 *     declaration rather than by an edit, and a gate judging the value there
 *     refuses the narrowings that would have repaired it. Each function says
 *     the rest.
 *
 * ## Why there is no update-in-place
 *
 * Every edit APPENDS a version and moves the head. The version table refuses
 * UPDATE at two levels (no `app_user` privilege, plus a trigger), because the
 * next prompt pins the version in force onto every `WorkflowRun` and
 * `AgentProposal` — and a pinned version that can still be edited reconstructs
 * today's rules wearing last quarter's number, which is worse evidence than
 * none.
 */
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, conflict, notFound } from '@/lib/errors/types';
import { isAgentRetiredDbRefusal } from '@/lib/agentic/agent-retirement';
import { parseExternalToolName } from '@/lib/mcp/external-tool-name';
import { DENY_CEILING, ceilingForRiskTier } from '@/lib/agentic/autonomy-ceiling';
import {
    checkLadderStep,
    dataScopeWithinCard,
    isActionCap,
    isTokenCap,
    narrowApprovalRung,
    narrowEscalationTriggers,
    TOKEN_CAP_LADDER,
    type AgentPolicyCardValue,
} from '@/lib/agentic/policy-card';
import {
    seedPolicyCardValue,
    withholdingReasonForTool,
} from '@/lib/agentic/policy-card-evaluation';
import type { PrismaTx } from '@/lib/db-context';

import { assertCanRead } from '../policies/common';
import {
    assertAgentGovernanceWrite,
    meetsAgentGovernanceWrite,
} from '../policies/agent-governance.policies';
import { logEvent } from '../events/audit';
import {
    AgentPolicyCardRepository,
    type VersionInput,
} from '../repositories/AgentPolicyCardRepository';
import { RegisteredAgentToolRepository } from '../repositories/RegisteredAgentToolRepository';
import { PolicyCardUpdateSchema } from '../schemas/agent-policy-card.schemas';
import type { RequestContext } from '../types';

/**
 * Resolve the agent inside the tenant transaction.
 *
 * The composite FK makes a cross-tenant card unrepresentable, but Postgres runs
 * FK checks as the table owner and so bypasses row security: the constraint
 * would be satisfied by another tenant's agent id. Resolved here instead — the
 * same fix `grantAgentTool` and `createApiKey` both needed.
 */
async function assertAgentCardable(db: PrismaTx, ctx: RequestContext, agentId: string) {
    const agent = await db.registeredAgent.findFirst({
        where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, status: true, riskTier: true, dataAccessScope: true },
    });
    // Same shape whether absent or foreign, so a caller learns nothing about
    // another tenant's id space.
    if (!agent) throw notFound('Registered agent not found');
    return agent;
}

/**
 * A RETIRED agent's card is FROZEN (#3698): no further version can be written.
 *
 * Retirement takes the agent's authority apart — keys revoked, grants dropped,
 * open proposals expired — and the card is the one piece of it that is a
 * DECLARATION rather than a grant, so it is kept, readable, at the version in
 * force when the agent was retired. A version written afterwards would be a
 * policy for an agent that can no longer act, and the next person reading the
 * card's history would take it for one that governed something.
 *
 * Asserted on the two WRITE paths only, never inside `assertAgentCardable`:
 * that helper is shared with `getAgentPolicyCard`, and the history must stay
 * readable. The trigger `agent_policy_card_version_agent_not_retired` refuses the
 * same insert from any writer, and `asFrozenCardRefusal` maps its message back
 * to this error for the race where the agent is retired between the read here
 * and the write.
 */
const FROZEN_CARD_MESSAGE =
    'This agent is retired, so its policy card is frozen: no further version can be ' +
    'written. Its history stays readable.';

function assertCardNotFrozen(agent: { status: string }) {
    if (agent.status === 'RETIRED') throw conflict(FROZEN_CARD_MESSAGE);
}

/** The trigger's refusal, as the error the usecase would have raised; anything else untouched. */
function asFrozenCardRefusal(err: unknown): unknown {
    return isAgentRetiredDbRefusal(err) ? conflict(FROZEN_CARD_MESSAGE) : err;
}

/**
 * The card, the version in force, and the whole version history.
 *
 * ## Both branches carry the two ceilings the EDITOR is bounded by
 *
 * `riskTier` and `dataAccessScope` are the agent's, not the card's, and they
 * are what `assertAutonomyRaiseWithinTier` and
 * `assertDataScopeRaiseWithinDeclaration` refuse against. Withholding them made
 * the tab offer rungs the PUT then refused — and the refusal is an English
 * sentence rendered verbatim into a Bulgarian UI, at the one moment the
 * operator is asking for the thing. `agent` is already resolved by
 * `assertAgentCardable`, so this is two fields and no extra query.
 *
 * On the no-card branch they say the same about the SEED: the preview is
 * already derived from both, and returning them lets the surface name the
 * ceilings rather than only their consequences.
 */
export async function getAgentPolicyCard(ctx: RequestContext, agentId: string) {
    assertCanRead(ctx);
    return runInTenantContext(ctx, async (db) => {
        const agent = await assertAgentCardable(db, ctx, agentId);
        const card = await AgentPolicyCardRepository.findForAgent(db, ctx, agentId);
        // Both branches disclose what the grants and the card disagree about,
        // so the read is hoisted rather than duplicated inside each.
        const granted = await RegisteredAgentToolRepository.listForAgent(db, ctx, agentId);
        if (!card) {
            /**
             * What creating one would produce, so the surface offering the
             * button can show the answer rather than a blank form. Derived from
             * the same function that would write it — never a second preview
             * that can disagree with the real thing.
             */
            const seeded = seedPolicyCardValue({
                riskTier: agent.riskTier,
                dataAccessScope: agent.dataAccessScope,
                grantedTools: granted.map((t) => t.toolName),
            });
            return {
                agentId,
                card: null,
                riskTier: agent.riskTier,
                dataAccessScope: agent.dataAccessScope,
                wouldSeed: seeded.value,
                /**
                 * Granted tools the seeded card would NOT permit, and the
                 * ceiling each ran into. Shown BEFORE the button is pressed:
                 * "creating this card will not permit 2 of the 3 tools you
                 * granted" is a question an operator can still answer, and the
                 * same fact arriving as a runtime refusal is one they cannot.
                 */
                wouldWithhold: seeded.withheld,
                assessmentRequired: agent.riskTier === null,
            };
        }

        const inForce = await AgentPolicyCardRepository.findVersion(
            db,
            ctx,
            card.id,
            card.currentVersion,
        );
        return {
            agentId,
            card: { ...card, inForce },
            riskTier: agent.riskTier,
            dataAccessScope: agent.dataAccessScope,
            versions: await withActorNames(
                db,
                await AgentPolicyCardRepository.listVersions(db, ctx, card.id),
            ),
            /**
             * Granted tools the card IN FORCE cannot EXERCISE — the same
             * disclosure `wouldWithhold` makes on the other branch, evaluated
             * against the card that actually exists. Not "does not permit":
             * `withholdingReasonForTool` never reads `permittedTools`, and its
             * three reasons are all ceilings (`AUTONOMY_ABOVE_CARD`,
             * `DATA_SCOPE_ABOVE_CARD`, `NOT_IN_CATALOGUE`). The copy on the
             * panel says the same thing for the same reason.
             *
             * It used to be answered exactly once, before the card existed, and
             * the fact does not expire with the preview: the grant still stands
             * and the tool is still refused on every call. Afterwards the only
             * record was the `AGENT_POLICY_CARD_CREATED` audit row, which
             * answers "why is this agent not calling the tool we granted it"
             * for whoever thinks to look there — and says nothing to the person
             * reading the card. Recomputed rather than read back from that row
             * because grants and the card BOTH move afterwards; the row is what
             * was true at v1.
             *
             * NULL, not `[]`, when the version in force cannot be read: the
             * evaluation needs a card to evaluate against, and an empty list
             * would say "nothing is withheld" about a card nobody can read.
             * The head-names-a-missing-version state is already rendered as its
             * own error.
             */
            withheld: inForce ? withheldAgainst(inForce, granted) : null,
            /**
             * The agent's granted EXTERNAL tools (a tool server's tools, A2A
             * sends), which the editor offers beside the built-in catalogue. A
             * card may permit one only if the agent holds the grant
             * (`assertAddedExternalToolsGranted`), and the build's static list
             * cannot name them, so the editor learns them here. Sent only to a
             * caller who may edit the card: grants otherwise sit behind
             * `admin.agent_tool_exposure`, and a reader is shown no editor.
             */
            permittableExternalTools: meetsAgentGovernanceWrite(ctx, 'agent_policy_card')
                ? await externalToolsOffered(db, ctx, granted)
                : null,
            assessmentRequired: false,
        };
    });
}

/**
 * The agent's granted external tools, each labelled with its connection's name
 * so the editor can say which server or peer a tool reaches. A grant whose
 * connection is gone is still listed, under its bare name: the grant row stands
 * and the operator should see it.
 */
async function externalToolsOffered(
    db: PrismaTx,
    ctx: RequestContext,
    granted: readonly { toolName: string }[],
): Promise<Array<{ name: string; label: string }>> {
    const external = granted
        .map((g) => ({ name: g.toolName, ref: parseExternalToolName(g.toolName) }))
        .filter((g): g is { name: string; ref: NonNullable<typeof g.ref> } => g.ref !== null);
    if (external.length === 0) return [];
    const connections = await db.integrationConnection.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...new Set(external.map((g) => g.ref.connectionId))] } },
        select: { id: true, name: true },
        take: 100,
    });
    const nameOf = new Map(connections.map((c: { id: string; name: string }) => [c.id, c.name]));
    return external
        .map((g) => {
            const connection = nameOf.get(g.ref.connectionId);
            return { name: g.name, label: connection ? `${connection}: ${g.ref.toolName}` : g.ref.toolName };
        })
        .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * An edit may ADD an external tool only if the agent holds its grant.
 *
 * A built-in name is bounded by this build's catalogue; an external name
 * (`mcp__<connectionId>__<tool>`) is free text, so the grant is what bounds it.
 * Only the names this edit ADDS are asked: a stored name whose grant was
 * revoked since is never a reason to refuse an unrelated edit, and dropping one
 * is a narrowing, which is always free.
 */
function assertAddedExternalToolsGranted(
    current: AgentPolicyCardValue,
    next: AgentPolicyCardValue,
    granted: readonly { toolName: string }[],
): void {
    const grantedNames = new Set(granted.map((g) => g.toolName));
    for (const tool of next.permittedTools) {
        if (current.permittedTools.includes(tool)) continue;
        if (parseExternalToolName(tool) === null) continue;
        if (!grantedNames.has(tool)) {
            throw badRequest(
                `"${tool}" is not granted to this agent. A card can permit an external ` +
                    'tool only once the agent holds it: grant it on the Tools tab first.',
            );
        }
    }
}

/**
 * Granted tools this card cannot exercise, by the predicate the boundary uses.
 *
 * `withholdingReasonForTool` is the same function `assertDeclarationsExercisable`
 * throws on and `seedPolicyCardValue` filters with, so the disclosure cannot
 * come to disagree with either about what "withheld" means. It is evaluated
 * over the GRANTS, not over `permittedTools`: a card is refused at the write if
 * it permits a tool its own ceilings forbid, so the permitted list yields
 * nothing — the interesting set is the grants the card left behind.
 */
function withheldAgainst(
    inForce: Parameters<typeof fromRow>[0],
    granted: readonly { toolName: string }[],
) {
    const ceilings = fromRow(inForce);
    return granted
        .map((tool) => withholdingReasonForTool(tool.toolName, ceilings))
        .filter((withheld): withheld is NonNullable<typeof withheld> => withheld !== null);
}

/**
 * Attach the display name of whoever wrote each version.
 *
 * One batched lookup for the page, the shape `listScoreEvents` and
 * `attachOwnerUsers` already use — never a query per row. There is no
 * `@relation` on `createdByUserId` to include, and adding one would put an FK
 * on the append-only version table for the sake of a label.
 *
 * `User` is a GLOBAL table with no row security, so this query is bounded by
 * WHERE the ids came from rather than by RLS: they are read off version rows
 * the tenant context already filtered, so only actors who wrote in this tenant
 * can be named here.
 *
 * `name ?? email` is resolved SERVER-side into one string. The client renders a
 * name beside a timestamp and has no second thing to do with an address, and
 * shipping both would put an extra piece of PII on the wire for every version
 * row. A missing user resolves to `null` — an actor who has left is not the
 * same as a version nobody signed (`createdByUserId: null`), and the raw cuid
 * is not a name, so neither becomes one.
 */
async function withActorNames<T extends { createdByUserId: string | null }>(
    db: PrismaTx,
    versions: T[],
): Promise<(T & { createdByName: string | null })[]> {
    const ids = [
        ...new Set(versions.map((v) => v.createdByUserId).filter((id): id is string => id !== null)),
    ];
    const users = ids.length
        ? await db.user.findMany({
              where: { id: { in: ids } },
              select: { id: true, name: true, email: true },
          })
        : [];
    const nameById = new Map(users.map((u) => [u.id, u.name ?? u.email]));
    return versions.map((version) => ({
        ...version,
        createdByName:
            version.createdByUserId === null
                ? null
                : (nameById.get(version.createdByUserId) ?? null),
    }));
}

/**
 * Create the card, seeded from what is already true AND exercisable.
 *
 * The seed writes down the agent's CURRENT grants, the register's own
 * data-access declaration and the tier's autonomy cap and budgets — so creating
 * a card changes nothing about what the agent may do. It only pins it. A card
 * seeded empty would take a working agent dark the moment its governance
 * artefact was created, which is the one failure mode that would teach operators
 * not to create one.
 *
 * ## The seeded card goes through the SAME gate an edited one does
 *
 * It did not, and that was the defect: `assertDeclarationsExercisable` ran on
 * the edit path only, so a create could write a card permitting a tool its own
 * data ceiling refuses on every call — a card the edit path then rejected
 * VERBATIM as impossible to write. The agent stopped working and nothing said
 * so.
 *
 * The assertion below is therefore a no-op on a correct seed, and that is the
 * point. `seedPolicyCardValue` filters with the same predicate the assertion
 * throws on (`withholdingReasonForTool`), so the two cannot disagree about what
 * a valid card is; running the assertion anyway means a future seeder bug
 * surfaces as a refused create with a named tool rather than as a silently dark
 * agent. Anything it catches is OUR bug, not the operator's.
 *
 * The tier cap beside it is the one place the two paths legitimately differ:
 * `assertAutonomyRaiseWithinTier` judges a MOVE, and a create has nothing to
 * have moved from, so it is passed `current: null` and judges the value. Same
 * tripwire reasoning — the seed's autonomy IS the cap
 * (`defaultPolicyCardForRiskTier`), so only a seeder bug can trip it.
 */
export async function createAgentPolicyCard(ctx: RequestContext, agentId: string) {
    assertAgentGovernanceWrite(ctx, 'agent_policy_card');
    return runInTenantContext(ctx, async (db) => {
        const agent = await assertAgentCardable(db, ctx, agentId);
        assertCardNotFrozen(agent);
        if (agent.riskTier === null) {
            throw badRequest(
                'This agent has not been risk-assessed, so there is nothing to seed a ' +
                    'policy card from: its autonomy cap, its action budgets and its ' +
                    'approval rung all come from the assessed tier. Complete the agent ' +
                    'risk assessment first — a card of zeroes would be indistinguishable ' +
                    'from one somebody deliberately narrowed.',
            );
        }

        const existing = await AgentPolicyCardRepository.findForAgent(db, ctx, agentId);
        if (existing) {
            throw conflict('This agent already has a policy card. Edit it instead.');
        }

        const granted = await RegisteredAgentToolRepository.listForAgent(db, ctx, agentId);
        const { value, withheld } = seedPolicyCardValue({
            riskTier: agent.riskTier,
            dataAccessScope: agent.dataAccessScope,
            grantedTools: granted.map((t) => t.toolName),
        });
        // `current: null` — a create has no predecessor, so the tier cap is
        // judged on the VALUE here. See the function's docstring for why the
        // edit path judges the raise instead.
        assertAutonomyRaiseWithinTier(null, value, agent.riskTier);
        assertDeclarationsExercisable(value);

        const card = await AgentPolicyCardRepository.createWithFirstVersion(
            db,
            ctx,
            agentId,
            { ...toVersionInput(value), seededFromTier: agent.riskTier },
        ).catch((err: unknown) => {
            throw asFrozenCardRefusal(err);
        });

        // Hoisted out of the audit call below: a call inside a sink's arguments
        // is a position `local/no-raw-prompt-logging` cannot open, and so must
        // count as unjudged. Tool NAMES are identifiers, not content.
        const withheldNames = withheld.map((w) => w.toolName).join(', ');

        await logEvent(db, ctx, {
            action: 'AGENT_POLICY_CARD_CREATED',
            entityType: 'RegisteredAgent',
            entityId: agentId,
            detailsJson: {
                category: 'access',
                entityName: 'AgentPolicyCard',
                operation: 'create',
                summary:
                    `Created policy card v1 for agent ${agentId}, seeded from tier ` +
                    `${agent.riskTier}` +
                    (withheld.length === 0
                        ? ''
                        : `; ${withheld.length} granted tool(s) withheld as unexercisable ` +
                          `(${withheldNames})`),
                // The withheld list is in the audit row as well as the response,
                // because the response is read once by whoever pressed the
                // button and the row is what the next person asking "why is this
                // agent not calling the tool we granted it" can actually find.
                // Named one by one rather than spread. A spread puts whatever the
                // type happens to carry into permanent, hash-chained evidence, so a
                // field added to `AgentPolicyCardValue` later would join this row
                // without anyone deciding it should — and an opaque spread is also a
                // position `local/no-raw-prompt-logging` must count as unjudged.
                // Every field below is a POLICY DECLARATION (tool names, ladder
                // rungs, budgets); none is user free text.
                after: {
                    version: 1,
                    seededFromTier: agent.riskTier,
                    permittedTools: [...value.permittedTools],
                    maxDataScope: value.maxDataScope,
                    maxAutonomyLevel: value.maxAutonomyLevel,
                    maxActionsPerRun: value.maxActionsPerRun,
                    maxActionsPerDay: value.maxActionsPerDay,
                    maxTokensPerRun: value.maxTokensPerRun,
                    escalationTriggers: [...value.escalationTriggers],
                    approvalRung: value.approvalRung,
                    withheld,
                },
            },
        });

        return { agentId, cardId: card.id, version: 1, value, withheld };
    });
}

/**
 * Edit the card — one rung of widening, any amount of narrowing.
 *
 * `expectedVersion` is the version the caller composed against. The pointer move
 * is conditional on it, so two operators editing concurrently cannot both write
 * against the same base — which would let the second one ladder past the
 * one-rung rule by comparing against a version that had already moved.
 */
export async function updateAgentPolicyCard(
    ctx: RequestContext,
    agentId: string,
    input: unknown,
) {
    assertAgentGovernanceWrite(ctx, 'agent_policy_card');
    const { expectedVersion, card: next } = PolicyCardUpdateSchema.parse(input);

    return runInTenantContext(ctx, async (db) => {
        const agent = await assertAgentCardable(db, ctx, agentId);
        assertCardNotFrozen(agent);
        const card = await AgentPolicyCardRepository.findForAgent(db, ctx, agentId);
        if (!card) throw notFound('This agent has no policy card');

        const inForce = await AgentPolicyCardRepository.findVersion(
            db,
            ctx,
            card.id,
            card.currentVersion,
        );
        if (!inForce) {
            // The head names a version that is not there. Refusing the WRITE is
            // the same direction the boundary takes for the READ: a policy that
            // cannot be read is not a policy that can be safely replaced, since
            // the ladder has nothing to measure the step against.
            throw conflict(
                'This card\'s current version could not be read, so an edit cannot be ' +
                    'measured against it. Nothing was changed.',
            );
        }
        if (expectedVersion !== card.currentVersion) {
            throw conflict(
                `This card is at version ${card.currentVersion}; your edit was composed ` +
                    `against version ${expectedVersion}. Reload it and reapply your change ` +
                    '— re-basing an edit automatically would let two operators each widen ' +
                    'by one rung and land two rungs apart from where either looked.',
            );
        }

        // The three refusals below are all measured from the version in force,
        // so it is narrowed once, here, and passed to each.
        const current = fromRow(inForce);
        assertAutonomyRaiseWithinTier(current, next, agent.riskTier);
        assertAddedExternalToolsGranted(
            current,
            next,
            await RegisteredAgentToolRepository.listForAgent(db, ctx, agentId),
        );
        assertDeclarationsExercisable(next);
        assertDataScopeRaiseWithinDeclaration(current, next, agent);

        const step = checkLadderStep(current, next);
        if (step) throw badRequest(step.message);

        const written = await AgentPolicyCardRepository.appendVersion(
            db,
            ctx,
            card.id,
            card.currentVersion,
            toVersionInput(next),
        ).catch((err: unknown) => {
            throw asFrozenCardRefusal(err);
        });
        if (written === 0) {
            throw conflict(
                'This card changed while your edit was in flight. Reload it and reapply ' +
                    'your change.',
            );
        }

        await logEvent(db, ctx, {
            action: 'AGENT_POLICY_CARD_UPDATED',
            entityType: 'RegisteredAgent',
            entityId: agentId,
            detailsJson: {
                category: 'access',
                entityName: 'AgentPolicyCard',
                operation: 'update',
                summary: `Policy card for agent ${agentId} moved to version ${written}`,
                // Named, not spread — see the create path above. `current` is the
                // `fromRow(inForce)` already in scope; calling it again here would
                // also be a helper this rule cannot open.
                before: {
                    version: card.currentVersion,
                    permittedTools: [...current.permittedTools],
                    maxDataScope: current.maxDataScope,
                    maxAutonomyLevel: current.maxAutonomyLevel,
                    maxActionsPerRun: current.maxActionsPerRun,
                    maxActionsPerDay: current.maxActionsPerDay,
                    maxTokensPerRun: current.maxTokensPerRun,
                    escalationTriggers: [...current.escalationTriggers],
                    approvalRung: current.approvalRung,
                },
                after: {
                    version: written,
                    permittedTools: [...next.permittedTools],
                    maxDataScope: next.maxDataScope,
                    maxAutonomyLevel: next.maxAutonomyLevel,
                    maxActionsPerRun: next.maxActionsPerRun,
                    maxActionsPerDay: next.maxActionsPerDay,
                    maxTokensPerRun: next.maxTokensPerRun,
                    escalationTriggers: [...next.escalationTriggers],
                    approvalRung: next.approvalRung,
                },
            },
        });

        return { agentId, cardId: card.id, version: written, value: next };
    });
}

// ─── Declarations the boundary would refuse on every call ───────────

/**
 * ── AND THE ASSESSED TIER BOUNDS THE CARD, IN THE RAISING DIRECTION ─
 *
 * A card cannot widen past the tier's autonomy cap: a card naming autonomy 4 on
 * a CRITICAL agent is a promise the tool boundary breaks on the first call, and
 * the operator should be told by the thing they are editing rather than by an
 * audit row.
 *
 * ## Why a RAISE on the edit path, and the VALUE on the create path
 *
 * This check used to judge the resulting VALUE on both paths, and that put it
 * at odds with its two siblings — `assertRaiseWithinTier` in the register and
 * `assertDataScopeRaiseWithinDeclaration` below — which deliberately judge only
 * a widening, and say why: a card ALREADY above the bound is an ordinary,
 * reachable state, so judging the value turns the gate on the person repairing
 * the thing. Three refusals over the same question, and only two agreed.
 *
 * A card above the cap is reached the same way its sibling's state is: a
 * re-assessment lowers `riskTier`, nothing rewrites a stored version (the
 * version table refuses UPDATE at two levels, deliberately), and the card is
 * left above the new cap. On the VALUE reading every later edit was then
 * refused until autonomy came back under — including edits that raise nothing
 * at all: dropping a permitted tool, cutting a budget, adding an escalation
 * trigger. Every one of those makes the agent NARROWER, and every one of them
 * met a refusal about a dimension it did not touch.
 *
 * Nothing is loosened by refusing only the raise, and this axis is the one
 * where that is provable rather than argued:
 *
 *   • autonomy is `min(key max, agent.autonomyLevel, tier cap)` at EVERY call
 *     (`resolveAutonomyCeiling`, applied in `authorize.ts` independently of the
 *     card), so a card left above the cap grants nothing — the boundary already
 *     refuses what the stale rung claims. That is the exact opposite of the
 *     data axis, where the card is the only term and a widening past the
 *     declaration is a widening the boundary HONOURS — which is why THAT one
 *     needs its bound at the seam and gets it in the same one-directional
 *     shape.
 *   • the drift is already REPORTED where drift belongs: `AUTONOMY_ABOVE_TIER`
 *     in `agent-control-tests.ts` scans every card head against its agent's
 *     tier, alongside `DATA_SCOPE_ABOVE_DECLARATION` and `TOOL_UNEXERCISABLE`.
 *     A control test that finds the state is the product agreeing the state is
 *     reachable; the editor refusing every edit while it stands does not
 *     detect it, it only blocks the repair.
 *
 * The CREATE path has no predecessor for a raise to be relative to, so it
 * passes `current: null` and the value is judged. That is not a loophole: the
 * seed takes its autonomy from `defaultPolicyCardForRiskTier`, which is the
 * cap, so the check is a no-op on a correct seed and a tripwire for a seeder
 * bug — exactly what `createAgentPolicyCard`'s docstring says the assertion
 * beside it is for.
 */
function assertAutonomyRaiseWithinTier(
    current: AgentPolicyCardValue | null,
    next: AgentPolicyCardValue,
    riskTier: Parameters<typeof ceilingForRiskTier>[0],
): void {
    // Lowering, or no move. Never `<` — an edit that leaves autonomy exactly
    // where it is must pass on a card already above the cap, or the one gate
    // stands in front of every OTHER narrowing on the card.
    if (current !== null && next.maxAutonomyLevel <= current.maxAutonomyLevel) return;

    const tierCap = ceilingForRiskTier(riskTier);
    if (next.maxAutonomyLevel <= tierCap) return;

    // An UNSCORED agent (and a tier this build has no cap for) resolves to
    // `DENY_CEILING`, which is -1 — not a rung, and not a number to put in
    // front of an operator. "caps it at -1" reads as a bug in the product and
    // names nothing anybody can act on, so the sentinel gets the sentence its
    // sibling `assertRaiseWithinTier` already gives it in the register: the
    // fix is the assessment, not a lower number.
    if (tierCap === DENY_CEILING) {
        throw badRequest(
            `This agent has not been risk-assessed, so its tier permits no autonomy ` +
                `at all and this card cannot declare ${next.maxAutonomyLevel}. Complete ` +
                `its agent risk assessment first — the assessed tier is what decides how ` +
                `far a card may reach.`,
        );
    }

    throw badRequest(
        `This card caps autonomy at ${next.maxAutonomyLevel}, and this agent's ` +
            `assessed risk tier (${riskTier}) caps it at ${tierCap}. The ` +
            'card can only narrow what the assessment already decided — re-assess the ' +
            'agent if it needs to reach further.',
    );
}

/**
 * Refuse a card that permits a tool it also forbids.
 *
 * Two ways to write one, and both look deliberate in the register:
 *
 *   • a tool whose autonomy rung is above the card's cap — `propose_risks`
 *     needs rung 2, and a card capped at 1 refuses it forever;
 *   • a tool whose BASE data rung is above the card's ceiling — a card capped at
 *     `READ_METADATA` can never call `list_risks`, however it is called. The
 *     tool's MAXIMUM reach is deliberately not the test: a ceiling below that is
 *     the useful case, where the tool works and its wider arguments are refused.
 *
 * Both are decided by `withholdingReasonForTool`, which is the SAME predicate
 * the seeder filters on — see `createAgentPolicyCard` for why a create that
 * skipped this check was a create that wrote states an edit called impossible.
 * This function only turns the predicate's answer into a sentence.
 *
 * This one IS judged on the resulting value, and the asymmetry with the tier
 * check above is not an oversight. A contradiction between a card's own two
 * ceilings and its own tool list is composed here, in this payload, by the
 * person editing — it is not a bound moved under a card by somebody else — and
 * the repair is always available inside the same edit, because dropping the
 * tool is a narrowing and narrowing is never rationed.
 */
function assertDeclarationsExercisable(card: AgentPolicyCardValue): void {
    for (const tool of card.permittedTools) {
        const withheld = withholdingReasonForTool(tool, card);
        if (!withheld) continue;

        if (withheld.reason === 'NOT_IN_CATALOGUE') {
            throw badRequest(
                `"${tool}" is not an MCP tool this build offers. A card may name only ` +
                    'tools from the live catalogue, or an external tool the agent is granted.',
            );
        }

        if (withheld.reason === 'AUTONOMY_ABOVE_CARD') {
            throw badRequest(
                `"${tool}" needs autonomy ${withheld.requires} and this card caps it at ` +
                    `${withheld.permits}. Permitting it would write a declaration the ` +
                    'tool boundary refuses on every call. Raise maxAutonomyLevel first, ' +
                    'in its own edit — widening two dimensions at once is refused by the ' +
                    'ladder, so the order matters.',
            );
        }

        throw badRequest(
            `"${tool}" reaches ${withheld.requires} on every call and this card stops at ` +
                `${withheld.permits}. Permitting it would write a declaration the tool ` +
                'boundary refuses on every call. Raise maxDataScope first, in its own ' +
                'edit — widening two dimensions at once is refused by the ladder, so the ' +
                'order matters.',
        );
    }
}

/**
 * ── AND THE DECLARED AXIS BOUNDS THE CARD, IN THE RAISING DIRECTION ─
 *
 * `assertAutonomyRaiseWithinTier` above already stops the card's AUTONOMY
 * ceiling from rising above what the assessed tier permits. The DATA ceiling had
 * no such bound, and the two axes are not symmetric at the boundary in a way
 * that makes the omission harmless:
 *
 *   • autonomy is `min(key max, agent.autonomyLevel, tier cap)` at every call,
 *     so `RegisteredAgent.autonomyLevel` is a LIVE narrowing term — lowering it
 *     narrows the agent on the next request;
 *   • `RegisteredAgent.dataAccessScope` is read at SEED time and nowhere else.
 *     `evaluateCardReach` compares the call's rung against the card alone.
 *
 * So a card edited to a data rung above the agent's own declaration is not a
 * promise the boundary breaks — it is one the boundary KEEPS, and it re-opens
 * the hole `assertGrantWithinDeclaredDataScope` was added to close: the risk
 * score is computed from `dataAccessScope`, with its own tier floor, so an agent
 * reaching further than it declares is scored as the agent it is not and comes
 * out with a higher autonomy cap. Closing that at the grant seam and leaving it
 * open at the card seam would close one of two doors into the same room.
 *
 * ## Why a RAISE and not the resulting VALUE
 *
 * The same shape, and for the same reason, as `assertRaiseWithinTier` in the
 * register usecase — and, since the tier cap was brought into line, as
 * `assertAutonomyRaiseWithinTier` above: all three questions about this card
 * are now asked in one direction. A card ALREADY above the declaration is an
 * ordinary, reachable state: narrowing `dataAccessScope` on the register is
 * never refused (taking authority away is not the move to refuse) and does not
 * reach back to rewrite a card that was seeded before it. Judging the resulting
 * VALUE would then refuse every OTHER edit to such a card — every narrowing on
 * every other axis, none of which touches the axis being complained about —
 * which is the failure mode of a gate that fights the person repairing the
 * thing. Only a widening is checked.
 */
function assertDataScopeRaiseWithinDeclaration(
    current: AgentPolicyCardValue,
    next: AgentPolicyCardValue,
    agent: { dataAccessScope: AgentPolicyCardValue['maxDataScope'] },
): void {
    // Ordinal on both comparisons, via the ladder the boundary itself reads —
    // never `===`, which is right only while the declaration sits on the top
    // rung. `PolicyCardVersionSchema` is `z.enum(DATA_SCOPE_LADDER)`, so an
    // unrankable REQUESTED rung cannot get this far; an unrankable DECLARED one
    // (a column value from a newer build) sorts to -1 and refuses, which is the
    // direction `isWithinRung` already takes for a ceiling.
    if (dataScopeWithinCard(next.maxDataScope, current.maxDataScope)) return; // narrowing, or no move
    if (dataScopeWithinCard(next.maxDataScope, agent.dataAccessScope)) return;

    throw badRequest(
        `This card would reach ${next.maxDataScope}, and this agent is registered as ` +
            `reaching ${agent.dataAccessScope}. The card narrows the register's own ` +
            `declaration; it cannot widen it, or the agent would read further than the ` +
            `declaration its risk tier was scored from. Raise the agent's data-access ` +
            `scope first — that re-scores it on the spot, which is the point — and then ` +
            `widen the card.`,
    );
}

// ─── Row ⇄ value ────────────────────────────────────────────────────

function toVersionInput(value: AgentPolicyCardValue): VersionInput {
    return {
        permittedTools: [...value.permittedTools],
        maxDataScope: value.maxDataScope,
        maxAutonomyLevel: value.maxAutonomyLevel,
        maxActionsPerRun: value.maxActionsPerRun,
        maxActionsPerDay: value.maxActionsPerDay,
        maxTokensPerRun: value.maxTokensPerRun,
        escalationTriggers: [...value.escalationTriggers],
        approvalRung: value.approvalRung,
    };
}

/**
 * The stored row as a card value. The two String columns are narrowed the same
 * way `policy-card-store.ts` narrows them, and deliberately so: an editor and
 * the boundary that enforces the edit must not disagree about what a row means.
 */
function fromRow(row: {
    permittedTools: string[];
    maxDataScope: AgentPolicyCardValue['maxDataScope'];
    maxAutonomyLevel: number;
    maxActionsPerRun: number;
    maxActionsPerDay: number;
    maxTokensPerRun: number;
    escalationTriggers: string[];
    approvalRung: string;
}): AgentPolicyCardValue {
    return {
        permittedTools: row.permittedTools,
        maxDataScope: row.maxDataScope,
        maxAutonomyLevel: row.maxAutonomyLevel,
        // A budget that is not a rung reads as ZERO, exactly as it does at the
        // boundary. The ladder step is then measured from a floor rather than
        // from a number nothing can rank — which would report every edit as a
        // widening of the whole ladder and refuse them all, including the
        // narrowing that would have fixed the row.
        maxActionsPerRun: isActionCap(row.maxActionsPerRun) ? row.maxActionsPerRun : 0,
        maxActionsPerDay: isActionCap(row.maxActionsPerDay) ? row.maxActionsPerDay : 0,
        // A token ceiling that is not a rung reads as the LOWEST rung, as it does
        // at the boundary (`policy-card-store.ts`).
        maxTokensPerRun: isTokenCap(row.maxTokensPerRun) ? row.maxTokensPerRun : TOKEN_CAP_LADDER[0],
        escalationTriggers: narrowEscalationTriggers(row.escalationTriggers),
        approvalRung: narrowApprovalRung(row.approvalRung),
    };
}
