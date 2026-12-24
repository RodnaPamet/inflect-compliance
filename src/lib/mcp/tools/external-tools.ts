/**
 * Tools on an EXTERNAL MCP server, presented as `McpReadTool`s so they enter
 * the one funnel and nothing about them is special at call time.
 *
 * ## Why they are resolved at ASSEMBLY, not at call time
 *
 * `McpInvocation.offeredTools` is a snapshot, and `loadable-tools.ts` states the
 * property it buys: "resolution enumerates THIS, never the live registry, so a
 * tool that enters the registry after assembly is not loadable by an invocation
 * already in flight". An external catalogue is the case that property was
 * waiting for — it is not this build's, and the person who can change it is not
 * us. Resolving here means one `tools/list` per connection at the start of a
 * run, and a set that cannot grow underneath the run afterwards.
 *
 * ## The pin is checked HERE, against text fetched HERE
 *
 * `McpToolManifestPin` stores hashes and no text at all, so an adapter cannot be
 * built from a pin — the model needs the description and the schema, which only
 * the server has. That turns out to be the right shape: the definition is
 * fetched, hashed, and compared to what a human accepted, at the moment the run
 * starts. A description rewritten since approval is refused before the model
 * ever reads it, which is the whole reason the pin exists.
 *
 * A tool is offered only if all four are true: the agent is GRANTED it, a pin is
 * ON FILE, the live definition MATCHES that pin, and the connection is enabled.
 * Anything else and the tool is simply absent — the funnel's own deny-by-default
 * shape, and `resolveOfferedTool` writes the refusal row if the model tries it
 * anyway.
 *
 * ## An unreachable server loses its tools, not the run
 *
 * A connection that will not answer contributes nothing and does not throw. The
 * alternative — failing the whole invocation — would let any third party stop
 * an agent from doing its unrelated internal work by going down, which hands an
 * outsider a denial-of-service on our own runs. An agent left with no tools at
 * all is already handled: the engine records `flue_no_tools_granted` rather than
 * reporting a conclusion drawn from nothing.
 */
import { z } from 'zod';

import { callTool } from '@/app-layer/integrations/mcp/client';
import { resolveGrantedExternalTools } from '@/app-layer/usecases/external-mcp-tools';
import type { RequestContext } from '@/app-layer/types';

import { declaresWrite } from '@/lib/mcp/tool-write-classification';
import { recordExternalToolCall } from '@/lib/observability/integration-metrics';
import {
    jsonSchemaForConstraint,
    parseOpenFields,
    sameConstraint,
    type OpenFieldBound,
    type OpenFields,
} from '@/lib/integrations/open-fields';
import { refusalForValue } from '@/lib/integrations/parameter-constraints';
import { checkTargetInPopulation } from '@/app-layer/usecases/external-tool-target-populations';
import { getPriorStateRead } from '@/app-layer/usecases/external-prior-state-read';
import { recordIntent } from '@/app-layer/usecases/external-write-journal';
import { openAutomaticExternalWrite } from '@/app-layer/usecases/external-write-automatic';
import { sendWorkIqWrite } from '@/app-layer/usecases/external-write-work-iq';
import { workIqNothingToReadPriorState } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { createAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { dispatchA2aSend, resolveGrantedA2aSendTools } from '@/app-layer/usecases/a2a-outbound';
import { parseExternalToolName } from '@/lib/mcp/external-tool-name';
import { clampForInboundA2a, type ExternalWriteMode,
    refusesEveryWrite,
} from '@/lib/integrations/external-write-ladder';

import type { McpReadTool } from './types';

/**
 * The permission a CALLING credential must hold. Not `admin.manage`, which owns
 * the connection: that is the authority to rewire what an agent calls, and
 * requiring it here would hand every calling agent CRUD over every integration
 * the tenant has. See the key's own docstring.
 */
export const EXTERNAL_TOOL_PERMISSION = 'admin.agent_external_tools';

/**
 * The key scope an external tool requires: `admin:external_tools`, the one
 * scope that also carries `EXTERNAL_TOOL_PERMISSION` (#4485).
 *
 * It was `external_tools:read`, a resource the api-keys route has never minted,
 * so the funnel's scope check and its permission check asked for different
 * scopes and only a `*` key satisfied both: a least-privilege key was refused
 * every external tool. `*` and `admin:*` still reach it, deliberately — see the
 * `external_tools` note in `SCOPE_ACTION_MAP`.
 */
export const EXTERNAL_TOOL_RESOURCE_SCOPE = { resource: 'admin', action: 'external_tools' } as const;

/** Upper bound on tools considered per connection, mirroring the catalogue's. */
const MAX_TOOLS_PER_CONNECTION = 250;

/**
 * Arguments are accepted as a plain object and validated BY THE FAR END.
 *
 * The server publishes JSON Schema; this file does not translate it into Zod.
 * A translation would be a second, weaker copy of somebody else's contract, and
 * the failure mode is ugly in both directions — too strict and we refuse calls
 * the server would have accepted, too loose and we have validated nothing while
 * appearing to. What IS pinned is the schema's HASH, so the declared contract
 * cannot change under an approval without the tool being refused.
 *
 * Nothing rides on this being permissive: the arguments go out through
 * `findInternalSecret`, which refuses to send our ciphertext or an API key
 * whatever shape they arrive in.
 */
const EXTERNAL_ARGS_SCHEMA = z.record(z.string(), z.unknown());

/**
 * The TARGET refusal, as five distinct outcomes (#3051 step 5c).
 *
 * Returns only when the supplied value is in the population as the data stands
 * right now; every other path throws, before `callTool` and before
 * `dispatchWrite`, so nothing is sent on any of them.
 *
 * The five are kept apart because they are fixed by different people:
 *
 *   · `unknown_key` — the registry no longer defines this population, i.e. a
 *     deploy removed or renamed it. The template is undispatchable until it is
 *     re-proposed through four eyes, which is the safe direction and the reason
 *     removing an entry does not need a data migration.
 *   · `unresolvable` — the read itself failed. "We could not look" is not
 *     "nothing matched", and reporting it as a value refusal would send a model
 *     round a retry loop against a broken database.
 *   · `too_large` — past the row cap, so membership cannot be decided at all.
 *   · `empty` — the population resolved and holds nothing. The template is
 *     inert, which is an operator's problem (a stale feed, a sync that has not
 *     run) and not the model's.
 *   · not a member — the ordinary refusal. It reports the population SIZE and
 *     never its contents: a count tells an operator whether the bound is doing
 *     work, where a list would hand a model every identifier it was not allowed
 *     to have.
 */
async function refuseUnlessInPopulation(
    ctx: RequestContext,
    label: string,
    field: string,
    population: string,
    value: unknown,
): Promise<void> {
    // The DECISION moved to `checkTargetInPopulation` (#3301) so a human compose
    // surface can make the same check rather than a second copy of it; the
    // WORDING stayed here, byte for byte, because these strings reach a model
    // and two test files assert them.
    const m = await checkTargetInPopulation(ctx, population, value);
    if (m.ok) return;
    switch (m.kind) {
        case 'not_a_string':
            throw new Error(
                `external_target_not_a_string: "${field}" names the row this call is about, so it ` +
                    `takes a non-empty string identifier. Nothing was sent.`,
            );
        case 'unknown_key':
            throw new Error(
                `external_target_population_unknown: parameter set "${label}" is bounded by ` +
                    `target population "${population}", which this build does not define. The ` +
                    `population may have been removed or renamed; the template must be ` +
                    `re-proposed and re-approved before it can be used. Nothing was sent.`,
            );
        case 'unresolvable':
            throw new Error(
                `external_target_population_unresolvable: the target population ` +
                    `"${population}" for parameter set "${label}" could not be read ` +
                    `(${m.detail}), so no value can be checked against it. This is NOT ` +
                    `"the value is not in the population". Nothing was sent.`,
            );
        case 'too_large':
            throw new Error(
                `external_target_population_too_large: the target population "${population}" ` +
                    `returns more than ${m.cap} rows, so it cannot act as a bound and ` +
                    `membership cannot be decided. Nothing was sent.`,
            );
        case 'empty':
            throw new Error(
                `external_target_population_empty: the target population "${population}" for ` +
                    `parameter set "${label}" currently contains no rows, so there is no row ` +
                    `this call may be about. Nothing was sent.`,
            );
        case 'not_a_member':
            throw new Error(
                `external_target_not_in_population: "${field}" must name a row in the ` +
                    `approved target population "${population}", which currently has ` +
                    `${m.size} member(s), and the value supplied is not one ` +
                    `of them. Nothing was sent.`,
            );
    }
}

/**
 * Build the external read tools this invocation may load.
 *
 * The resolving — connections, pins, the live `tools/list`, the drift verdict —
 * is the usecase's, and deliberately so: `mcp-server-coverage` holds every tool
 * file to going through a usecase and never touching Prisma, which is the
 * cross-tenant-leak lock rather than a matter of taste. What is left here is
 * the only thing this layer should own: the shape the funnel expects.
 *
 * Returns `[]` — with no query and no network — when the agent holds no
 * external grants, which is every invocation today and most of them after.
 */
export async function resolveExternalReadTools(
    ctx: RequestContext,
    grantedTools: ReadonlySet<string> | null,
    /**
     * The policy-card version that AUTHORIZED this invocation, pinned onto any
     * proposal the `PROPOSE_ONLY` rung queues (#2861).
     *
     * Taken here, at invocation-build time, and never re-read at dispatch. The
     * propose tools state the reason and it holds identically: re-reading answers
     * "what is in force NOW", which is a different claim from "what allowed this
     * call", and between the two an operator can have edited the card. Only the
     * first is evidence.
     */
    policyCardVersion: number,
    /** The run this invocation is built for; only a Work IQ connection reads it (Step 5b3). */
    options: { runId?: string } = {},
): Promise<McpReadTool<Record<string, unknown>>[]> {
    const granted = await resolveGrantedExternalTools(ctx, grantedTools, options);
    // ── AND THE A2A PEERS THIS AGENT MAY SEND TO (#3679) ────────────────────
    //
    // A task to a peer is an external tool on this same path, not a neighbour
    // of it: the same grant, the same funnel, the same rung, the same journal.
    // What differs is where it is resolved (the peer's pinned card, not a
    // `tools/list`) and who sends it (the dispatch pass, through the A2A
    // client). Resolved here so the offered set stays ONE snapshot.
    const peers = await resolveGrantedA2aSendTools(ctx, grantedTools);
    return [
        ...granted.map((g) =>
            adapterFor(
                g.qualified,
                g.def,
                {
                    kind: 'mcp',
                    transport: g.transport,
                    ...(g.classifiedRead ? { classifiedRead: true as const } : {}),
                    ...(g.workIq ? { workIq: true as const } : {}),
                },
                g.parameterSets,
                g.connection,
                policyCardVersion,
            ),
        ),
        ...peers.map((p) =>
            adapterFor(
                p.qualified,
                p.def,
                { kind: 'a2a', peerId: p.peerId },
                p.parameterSets,
                p.connection,
                policyCardVersion,
            ),
        ),
    ];
}

/**
 * WHERE a tool's call goes. An MCP server's tools go to its transport; an A2A
 * send goes to the A2A ladder, which never sends from inside the call and never
 * takes the read path, whatever the definition declares (O3 E).
 */
type ExternalSend =
    | {
          readonly kind: 'mcp';
          readonly transport: { url: string; authorization?: string };
          /** Inflect classified the tool as a read (a Work IQ read, Step 5b3). */
          readonly classifiedRead?: true;
          /** A Work IQ connection's tool: its writes are sent in the run (Step 5b4). */
          readonly workIq?: true;
      }
    | { readonly kind: 'a2a'; readonly peerId: string };

/**
 * Whether a call to this tool is a write. An A2A send always is; a tool
 * Inflect classified as a read never is; every other tool is what its own
 * declaration says. One answer for the offer and for the dispatch.
 */
function sendWrites(send: ExternalSend, annotations: Record<string, unknown> | undefined): boolean {
    if (send.kind === 'a2a') return true;
    if (send.classifiedRead) return false;
    return declaresWrite(annotations);
}

/** One approved external tool, in the shape the funnel already knows. */
function adapterFor(
    qualified: string,
    def: {
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
        annotations?: Record<string, unknown>;
    },
    send: ExternalSend,
    parameterSets: ReadonlyArray<{
        label: string;
        parameters: Record<string, unknown>;
        openFields?: unknown;
        targetPopulation?: string | null;
    }> = [],
    connection: { id: string; name: string; url: string; mode: ExternalWriteMode; reachesBusinessSystem: boolean | null },
    policyCardVersion: number,
): McpReadTool<Record<string, unknown>> {
    // ── WHO CHOOSES THE ARGUMENTS ───────────────────────────────────────────
    //
    // With no saved set the model chooses them, as it does for any tool. Once a
    // tenant HAS saved one, the model chooses only WHICH approved set to run —
    // and the values come from the row a human accepted.
    //
    // The narrowing is the point, and it has to be total: if the model could
    // still pass free-form arguments alongside, the approved set would be a
    // suggestion and the re-approval requirement would protect nothing. So a
    // tool with saved sets advertises exactly one argument and accepts exactly
    // one, and an unknown label is refused rather than falling back.
    //
    // This cannot WIDEN anything. The set is chosen from rows this tenant
    // approved, the call still goes out under the server's pinned schema, and
    // every other term — grant, rung, `EXTERNAL_EGRESS`, the egress scan on the
    // way out — is unchanged.
    //
    // ── AND THE ONE WAY THE MODEL GETS A CHOICE BACK (#3051 step 5b) ────────
    //
    // A set may OPEN some fields: `{"workEmail": {"kind":"regex", …}}` says the
    // model chooses that one argument, within a bound two humans approved, and
    // every other argument is still the exact value they typed. The narrowing
    // above is unchanged for a set that opens nothing, which is every set that
    // existed before this.
    //
    // The advertised schema is a HINT; `run` is the gate. Several sets with
    // different open fields share one advertised object — there is only one
    // `inputSchema` per tool — so the advertised properties are the UNION, and
    // only `run` can know which of them the chosen label actually permits.
    //
    // ── AND THE TARGET, WHICH IS A DIFFERENT KIND OF CHOICE (step 5c) ───────
    //
    // One open field may be marked `{"kind":"target"}`: it names WHICH ROW the
    // call is about, and its bound is not a pattern but a named population of
    // our own data (`ExternalToolParameterSet.targetPopulation`). That bound is
    // resolved inside `run`, per call, and is deliberately NOT advertised as an
    // enum — see `jsonSchemaForConstraint`. A snapshot in the tool listing would
    // be a stale bound the model trusts, and the listing is assembled once per
    // run.
    const hasSets = parameterSets.length > 0;
    const labels = parameterSets.map((p) => p.label);

    // Parsed ONCE per assembly, not per call. A set whose stored bounds do not
    // parse keeps its label (so the tool does not silently widen back to the
    // server's own schema) and is refused by `run`.
    const openBySet = new Map<string, OpenFields | 'unreadable'>();
    for (const set of parameterSets) {
        const parsed = parseOpenFields(set.openFields ?? null, set.targetPopulation ?? null);
        if (parsed.state === 'ok') openBySet.set(set.label, parsed.fields);
        else if (parsed.state === 'unreadable') openBySet.set(set.label, 'unreadable');
    }

    // The union of advertised open fields. A name declared by several sets is
    // advertised with its constraint only when every set that declares it
    // agrees; otherwise the model is told the bound depends on the label, and
    // `run` enforces whichever one applies.
    const advertisedOpen = new Map<string, OpenFieldBound | 'varies'>();
    for (const fields of openBySet.values()) {
        if (fields === 'unreadable') continue;
        for (const [name, constraint] of Object.entries(fields)) {
            const seen = advertisedOpen.get(name);
            if (seen === undefined) advertisedOpen.set(name, constraint);
            else if (seen !== 'varies' && !sameConstraint(seen, constraint)) {
                advertisedOpen.set(name, 'varies');
            }
        }
    }

    const openProperties: Record<string, unknown> = {};
    for (const [name, constraint] of advertisedOpen) {
        const sets = parameterSets
            .filter((p) => {
                const f = openBySet.get(p.label);
                return f !== undefined && f !== 'unreadable' && name in f;
            })
            .map((p) => p.label);
        openProperties[name] =
            constraint === 'varies'
                ? {
                      description:
                          `Open field. Its approved bound depends on which parameter set is ` +
                          `chosen (${sets.join(', ')}), so supply it only with one of those and ` +
                          `expect a refusal if the value is outside that set's bound.`,
                  }
                : {
                      ...jsonSchemaForConstraint(constraint),
                      description:
                          constraint.kind === 'target'
                              ? // THE TARGET IS DESCRIBED, NOT ENUMERATED. The
                                // members are resolved from live data at dispatch
                                // (see `jsonSchemaForConstraint`), so the model is
                                // told what the bound IS rather than handed a
                                // snapshot of it, and learns membership by being
                                // refused.
                                `The row this call is about. Bounded by the approved population ` +
                                `"${constraint.population}", resolved from this workspace's own ` +
                                `data at the moment of the call — a value outside it is refused ` +
                                `and nothing is sent. Valid only with parameter set: ` +
                                `${sets.join(', ')}.`
                              : `Open field, supplied by you within the approved bound. Valid ` +
                                `only with parameter set: ${sets.join(', ')}.`,
                  };
    }

    return {
        name: qualified,
        description: hasSets
            ? `${def.description}\n\nArguments are supplied by an approved parameter ` +
              `set configured for this workspace. Choose one of: ${labels.join(', ')}.` +
              (advertisedOpen.size > 0
                  ? `\n\nSome sets leave a field open for you to choose within an approved ` +
                    `bound: ${[...advertisedOpen.keys()].join(', ')}. Supply exactly the open ` +
                    `fields of the set you chose — no more, no fewer.`
                  : '')
            : def.description,
        inputSchema: hasSets
            ? {
                  type: 'object',
                  properties: {
                      parameterSet: {
                          type: 'string',
                          enum: labels,
                          description: 'Which approved parameter set to run.',
                      },
                      ...openProperties,
                  },
                  required: ['parameterSet'],
                  additionalProperties: false,
              }
            : def.inputSchema,
        // The far end's own declaration, forwarded UNCHANGED even when saved
        // parameter sets have replaced the advertised `inputSchema` above.
        //
        // That asymmetry is deliberate. `inputSchema` is rewritten because it is
        // what the MODEL reads, and with sets in force the model's only choice
        // is a label. `annotations` is what the manifest pin hashes, and the pin
        // was taken over what the SERVER said — so narrowing it here would
        // reintroduce, for exactly the tools a tenant has constrained most, the
        // mismatch this field exists to remove.
        annotations: def.annotations,
        // `.strict()` is retained with open fields in play, and that is the
        // whole point: the only keys the funnel will accept are the label plus
        // names that SOME approved set opens. A model smuggling `query`
        // alongside a label still fails to parse, exactly as before. Which of
        // the accepted names THIS label permits — and that all of them are
        // present — is `run`'s job, because a Zod object cannot vary by the
        // value of one of its own fields.
        argsSchema: hasSets
            ? (z
                  .object({
                      parameterSet: z.enum(labels as [string, ...string[]]),
                      ...Object.fromEntries(
                          [...advertisedOpen.keys()].map((name) => [
                              name,
                              z.unknown().optional(),
                          ]),
                      ),
                  })
                  .strict() as unknown as typeof EXTERNAL_ARGS_SCHEMA)
            : EXTERNAL_ARGS_SCHEMA,
        // ── WHAT THE OFFER NEEDS, READ ONCE, HERE (#3872) ───────────────────
        //
        // The same two terms the dispatch below branches on, taken at
        // invocation-build time so the offered set and the funnel cannot
        // disagree. `offerToolSet` withholds a write-classified tool whose
        // connection refuses every write and records `CONNECTION_READ_ONLY`,
        // for the reason the AUTONOMY omission beside it already states:
        // advertising a tool and then watching the funnel refuse every call to
        // it is the mismatch both probes exist to prevent.
        externalConnection: {
            connectionId: connection.id,
            connectionName: connection.name,
            // An A2A send is ALWAYS a write, exactly as the dispatch's own A2A
            // branch sits above its read/write split: asking another
            // organisation's agent to act is a write whatever its definition
            // says. Reading `declaresWrite` for it would ask the wrong question.
            declaresWrite: sendWrites(send, def.annotations),
            connectionRefusesWrites: refusesEveryWrite(connection.mode),
            // THREE states kept as three. `true` is a reviewed claim that this
            // connection carries third-party business or personal data; `false`
            // is a reviewed claim that it does not; NULL is nobody having said.
            // The residency gate acts on `true` alone — treating NULL as `true`
            // would refuse every run on every connection nobody has reviewed,
            // and treating `false` and NULL alike at the STORE would lose the
            // distinction the column was added to keep (#3864).
            reachesBusinessSystem: connection.reachesBusinessSystem,
        },
        // Work IQ answers with the mail and files of the member the run is for.
        ...(send.kind === 'mcp' && send.workIq ? { personalSource: true as const } : {}),
        resourceScope: EXTERNAL_TOOL_RESOURCE_SCOPE,
        authorize: {
            keys: [EXTERNAL_TOOL_PERMISSION],
            basis: 'effective',
            /**
             * Rung 2, DECLARED rather than inherited, and this is not a detail.
             *
             * `runReadTool` passes `capabilityClass: 'read'` as a literal for
             * every tool it runs, so without this an external call would need
             * rung 1 at CALL time — while the grant surface advertises rung 2
             * for it, because `mcpToolCapabilityClass` answers `propose` for a
             * name this build does not know. A screen promising one rung and a
             * funnel enforcing a lower one is the kind of disagreement nobody
             * finds until it matters.
             *
             * Rung 2 is also the honest number on its own terms: leaving the
             * platform boundary is more autonomous than reading a row of our
             * own, whatever the call is shaped like.
             */
            autonomy: 2,
            // Stated explicitly because the field requires it of a tool with no
            // human equivalent — and this one has none by construction: it
            // belongs to somebody else's deployment, which is the whole reason
            // it carries its own permission key.
            mirrors: 'no human route — the tool is served by an external MCP server',
        },
        run: async (ctx, args) => {
            // The arguments that actually go out. With saved sets this is the
            // APPROVED row, looked up by the label the model chose — never the
            // model's own object, which by then carries only the label and
            // whatever open fields that set declares.
            const chosenLabel = (args as { parameterSet?: string })?.parameterSet;
            const chosen = hasSets
                ? parameterSets.find((p) => p.label === chosenLabel)
                : undefined;
            const outbound = hasSets ? chosen?.parameters : (args ?? {});

            if (hasSets && !outbound) {
                // Unreachable through `argsSchema`, which is an enum over these
                // same labels — and checked anyway, because the alternative to
                // a refusal here is dispatching `undefined` as the arguments,
                // i.e. running the tool with no parameters at all.
                throw new Error(
                    `external_parameter_set_unknown: no approved parameter set for ` +
                        `"${qualified}" matches the requested label.`,
                );
            }

            // ── THE OPEN FIELDS, VALIDATED BEFORE ANYTHING IS SENT ──────────
            //
            // FAIL CLOSED on everything unexpected: bounds that will not parse,
            // a supplied name this set does not open, a declared field left
            // out, a value outside its bound, or a name that collides with an
            // approved exact value. The merge is approved-values-then-open, and
            // the collision check is what stops that order widening anything —
            // a field opened under the name of an approved value would replace
            // it, so it is refused at save time AND here.
            const merged: Record<string, unknown> = { ...(outbound ?? {}) };
            if (hasSets && chosen) {
                const declared = openBySet.get(chosen.label);
                if (declared === 'unreadable') {
                    throw new Error(
                        `external_parameter_set_malformed: the approved bounds on parameter ` +
                            `set "${chosen.label}" for "${qualified}" cannot be read, so no ` +
                            `value can be validated against them. Nothing was sent.`,
                    );
                }
                const open: OpenFields = declared ?? {};
                const supplied = Object.entries((args ?? {}) as Record<string, unknown>).filter(
                    ([k]) => k !== 'parameterSet',
                );

                for (const [name] of supplied) {
                    if (!(name in open)) {
                        throw new Error(
                            `external_open_field_unknown: parameter set "${chosen.label}" does ` +
                                `not open "${name}". Nothing was sent.`,
                        );
                    }
                }
                for (const [name, constraint] of Object.entries(open)) {
                    if (name in merged) {
                        throw new Error(
                            `external_open_field_shadows_value: "${name}" is both an approved ` +
                                `exact value and an open field on parameter set ` +
                                `"${chosen.label}". Nothing was sent.`,
                        );
                    }
                    const entry = supplied.find(([k]) => k === name);
                    if (entry === undefined) {
                        throw new Error(
                            `external_open_field_missing: parameter set "${chosen.label}" ` +
                                `requires a value for "${name}". Nothing was sent.`,
                        );
                    }
                    if (constraint.kind === 'target') {
                        // ── THE TARGET, RESOLVED FROM DATA AT DISPATCH ───────
                        //
                        // AT DISPATCH and never at approval, because the bound is
                        // DATA and data moves. A set resolved when this
                        // invocation was assembled would be a snapshot presented
                        // as a live bound: the first row to leave the population
                        // would still be addressable for the rest of the run,
                        // which is the whole thing a data-bound target exists to
                        // prevent.
                        //
                        // Every non-`ok` resolution refuses, each with its own
                        // sentence — see `resolveTargetPopulation` for why
                        // "unknown key", "empty", "too large" and "could not be
                        // read" must not collapse into one message.
                        await refuseUnlessInPopulation(
                            ctx,
                            chosen.label,
                            name,
                            constraint.population,
                            entry[1],
                        );
                        merged[name] = entry[1];
                        continue;
                    }
                    const refusal = refusalForValue(constraint, entry[1]);
                    if (refusal) {
                        // The refusal's own code and message. It names what the
                        // bound admits, which is what a model needs to retry.
                        throw new Error(
                            `external_open_field_refused: "${name}" — ${refusal.code}: ` +
                                `${refusal.detail} Nothing was sent.`,
                        );
                    }
                    merged[name] = entry[1];
                }
            }

            // ── AN A2A SEND IS ALWAYS A WRITE, AND ALWAYS THE LADDER (#3679) ──
            //
            // Above the read/write branch on purpose: asking another
            // organisation's agent to act is a write whatever its definition
            // says, so there is no path from here to a read for it.
            if (send.kind === 'a2a') {
                return dispatchA2aSend(ctx, {
                    qualified,
                    peerId: send.peerId,
                    connection: { id: connection.id, name: connection.name },
                    policyCardVersion,
                    outbound: merged,
                    parameterSetLabel: chosen?.label ?? null,
                });
            }
            const transport = send.transport;
            // The same three states the offer carries, as a bounded label.
            const businessSystem =
                connection.reachesBusinessSystem === true
                    ? ('true' as const)
                    : connection.reachesBusinessSystem === false
                      ? ('false' as const)
                      : ('unreviewed' as const);

            // ── IS THIS A WRITE? (#2861) ────────────────────────────────
            //
            // `declaresWrite` is the one definition; the catalogue an operator
            // reads and the prior-state setter use the same one, so the three
            // cannot disagree about whether a given tool is a write.
            //
            // Unknown counts as a write — see that module for why the
            // inconvenient direction is the right one.
            // A tool Inflect classified as a read (a Work IQ read, Step 5b3)
            // takes the read path whatever its annotation says.
            const isWrite = sendWrites(send, def.annotations);
            // ── ONE COUNTER, BOTH PATHS, EVERY ENGINE (M5, #3872) ───────
            //
            // Here rather than in an engine, because every engine reaches the
            // far end through this closure — a counter in `flue/` would have
            // missed the Tool Runner the moment it shipped.
            //
            // The axis is deliberately "calls that reached the DISPATCH stage".
            // An argument-validation refusal above never named a connection and
            // never approached a socket, so counting it here would mix "the far
            // end refused" with "the model called the tool wrongly".
            //
            // A refusal is told from a failure by the `Nothing was sent.`
            // sentinel every refusal in this module ends with — chosen over the
            // `external_*` prefix because it states the property that matters
            // rather than a naming convention.
            try {
                const result = isWrite
                    ? await dispatchWrite(ctx, {
                          qualified,
                          advertisedName: def.name,
                          transport,
                          workIq: send.workIq === true,
                          connection,
                          outbound: merged,
                          policyCardVersion,
                          // WHICH approved template authorised this, not just
                          // what came out of it. Null when the tool has no saved
                          // sets, which the rungs below AUTOMATIC permit and the
                          // AUTOMATIC arm refuses.
                          parameterSetLabel: chosen?.label ?? null,
                      })
                    // `callTool` is the one outbound seam and it scans these
                    // arguments before a socket is opened. Nothing is added
                    // here: a second check in a per-tool wrapper would be the
                    // copy that drifts.
                    : await callTool(transport, def.name, merged);
                recordExternalToolCall({ outcome: 'DONE', write: isWrite, businessSystem });
                return result;
            } catch (err) {
                const message = err instanceof Error ? err.message : '';
                recordExternalToolCall({
                    outcome: message.includes('Nothing was sent.') ? 'REFUSED' : 'FAILED',
                    write: isWrite,
                    businessSystem,
                });
                // RE-THROWN unchanged. A counter must not alter what the caller
                // sees, and the funnel's own handling of this error is what
                // reaches the model.
                throw err;
            }
        },
    };
}

/**
 * A write to somebody else's system, governed by the connection's rung (#2861).
 *
 * ## The order is the design
 *
 *   1. Is there a prior-state read? No → REFUSE. Nothing is sent, nothing is
 *      journalled, and the message names what an operator can fix.
 *   2. Run that read, with the WRITE's own arguments.
 *   3. Apply the rung.
 *
 * Refusing before the read matters: a pairing is what makes the write
 * accountable, so a call that cannot be accounted for should not reach the far
 * end at all — not even the read half.
 *
 * ## Why the read gets the write's arguments verbatim
 *
 * Because the pairing's whole claim is "this read describes the object that
 * write is about to change". Transforming the arguments between them would make
 * that claim depend on a mapping nobody declared, and a prior state captured from
 * a DIFFERENT object is worse than none: the journal presents it as authoritative.
 * A read whose parameters genuinely differ is a read that cannot honestly be
 * paired, and the setter refusing it is the correct outcome.
 */
async function dispatchWrite(
    ctx: RequestContext,
    call: {
        qualified: string;
        advertisedName: string;
        transport: { url: string; authorization?: string };
        /** A Work IQ connection's write: sent in the run, on the run's token (Step 5b4). */
        workIq: boolean;
        connection: { id: string; name: string; url: string; mode: ExternalWriteMode };
        policyCardVersion: number;
        outbound: Record<string, unknown>;
        /** The approved template in force, or null when the tool has no sets. */
        parameterSetLabel: string | null;
    },
): Promise<unknown> {
    // ── A READ-ONLY RUN WRITES NOTHING, AT ANY RUNG (#5365) ─────────────────
    //
    // First, before the pairing lookup and the prior-state read: the read half
    // still goes to the far end, and a run that declares it writes nothing has
    // no write for it to describe. The offer already withholds this tool from
    // such a run; this is the backstop for a call that reached the dispatch
    // anyway. It refuses at every rung, DRY_RUN included — a dry run's journal
    // row is still a write recorded on the run's behalf.
    if (ctx.readOnlyRun) {
        throw new Error(
            `external_write_refused_for_read_only_run: "${call.advertisedName}" may write, and this ` +
                'run is read-only, so no write is proposed, journalled or sent. Nothing was sent.',
        );
    }

    // ── A WORK IQ CREATE OR ACTION HAS NOTHING TO READ (Step 5b4) ───────────
    //
    // Owner decision 2026-12-13: `create_entity` makes a record that does not
    // exist yet and `do_action` (send mail, copy, move) changes no record in
    // place, so reading first would fail or read a whole collection, such as a
    // mailbox listing, into the journal. The journal records that there was
    // nothing to read instead. `update_entity` and `delete_entity` keep the
    // rule below, with `fetch` as their read.
    const nothingToRead = call.workIq ? workIqNothingToReadPriorState(call.advertisedName) : null;
    let priorState: unknown;
    if (nothingToRead) {
        priorState = nothingToRead;
    } else {
        const pairing = await getPriorStateRead(ctx, call.qualified);
        if (!pairing) {
            throw new Error(
                `external_write_unpaired: "${call.advertisedName}" is declared as a tool that may ` +
                    'write, and no prior-state read has been nominated for it. Nominate one of this ' +
                    "server's read-only tools on the external-tools page, so what the write replaces " +
                    'is recorded before it is changed.',
            );
        }

        const readRef = parseExternalToolName(pairing.readToolName);
        if (!readRef) {
            // Unreachable through `setPriorStateRead`, which parses both names before
            // storing. Checked anyway, because the alternative to a refusal here is
            // calling `callTool` with `undefined` as the tool name.
            throw new Error(
                `external_write_unpaired: the prior-state read stored for "${call.advertisedName}" ` +
                    'is not a valid external tool name.',
            );
        }

        // The read goes out through the SAME seam every other call uses, so the egress
        // scan applies to it too. It carries the write's arguments unchanged — see
        // the header.
        priorState = await callTool(call.transport, readRef.toolName, call.outbound);
    }

    // ── A RUN A PEER STARTED NEVER WRITES ABOVE PROPOSE_ONLY (#3679, R17) ────
    //
    // Owner decision 2026-10-17. The rung the branches below act on is the
    // connection's, narrowed for a run whose `RequestContext.a2aInbound` is set:
    // on an AUTOMATIC connection the write becomes a proposal a person
    // approves, rather than a row the dispatch pass sends unattended. Only
    // narrows; a run nobody outside started is unaffected.
    const mode = clampForInboundA2a(call.connection.mode, Boolean(ctx.a2aInbound));

    if (mode === 'DRY_RUN') {
        const handle = await recordIntent(ctx, {
            connectionId: call.connection.id,
            connectionName: call.connection.name,
            endpointUrl: call.connection.url,
            toolName: call.qualified,
            advertisedToolName: call.advertisedName,
            mode,
            argumentsJson: JSON.stringify(call.outbound),
            priorStateJson: JSON.stringify(priorState),
            agentId: ctx.agentId ?? null,
        });

        // Returned to the MODEL, so it says plainly that nothing happened. A dry
        // run that answered like a successful write would have the agent report a
        // change it did not make — and the run's own conclusion is what a reader
        // takes away, not the rung buried in a connection's settings.
        return {
            content: [
                {
                    type: 'text',
                    text:
                        `DRY RUN — nothing was sent. This connection is at DRY_RUN, so the change ` +
                        `was recorded and not applied. Journal reference ${handle.journalId}. ` +
                        `Do not report this as a completed change.`,
                },
            ],
            isError: false,
        };
    }

    if (mode === 'PROPOSE_ONLY') {
        // The write becomes a row in the queue a human already reviews, carrying
        // everything that review needs: where it goes, what is called, what would
        // change, and what it replaces. `createAgentProposal` applies the shared
        // composition from here on — sanitiser, both guards, the card pin, the
        // approval tiering, the expiry window, the audit.
        //
        // NOTHING IS SENT, and nothing will be until the dispatch that runs on
        // approval exists. Approving one of these is still refused; that job is
        // the next slice.
        const proposal = await createAgentProposal(ctx, {
            kind: 'EXTERNAL_WRITE',
            payload: {
                connectionId: call.connection.id,
                connectionName: call.connection.name,
                endpointUrl: call.connection.url,
                toolName: call.qualified,
                advertisedToolName: call.advertisedName,
                arguments: call.outbound,
                priorState,
            },
            policyCardVersion: call.policyCardVersion,
        });

        // Told to the MODEL, and it has to distinguish the two outcomes: a
        // quarantined proposal never enters the review queue, so reporting it as
        // "awaiting approval" would describe a wait that nobody is going to end.
        const queued = proposal.status === 'QUARANTINED'
            ? `QUARANTINED — nothing was sent, and this will NOT be reviewed. The agentic `
              + `output guard refused the content (${proposal.guardVerdict}). Proposal `
              + `reference ${proposal.id}.`
            : `QUEUED FOR APPROVAL — nothing was sent. This connection is at PROPOSE_ONLY, so `
              + `the change was recorded and a human must approve it before it can be applied. `
              + `Proposal reference ${proposal.id}.`;
        return {
            content: [{ type: 'text', text: `${queued} Do not report this as a completed change.` }],
            isError: false,
        };
    }

    if (mode === 'AUTOMATIC') {
        // ── THE UNATTENDED ARM (#2861 / #3051) ──────────────────────────────
        //
        // Nothing is sent from here either, and that is deliberate rather than
        // incomplete. The arm opens an `ExternalWriteJournal` row at
        // `mode: 'AUTOMATIC'`, stamps the Art 12 decision `AUTONOMOUS` beside
        // it, and the `external-write-dispatch` job — the only sender in this
        // build — picks the row up off the `outcome: 'PENDING'` work-list it
        // already sweeps. Sending inline would be the NOVELTY: the job would
        // find the same row and send it again.
        //
        // The clamp, the set requirement, the rolling-window cap and the Art 12
        // write all live in the usecase, because this file may not touch Prisma
        // — `mcp-server-coverage` holds every tool file to going through one,
        // which is the cross-tenant-leak lock rather than a matter of taste.
        //
        // What has ALREADY been enforced by the time execution reaches here,
        // and is therefore not repeated: every open VALUE field against its
        // approved constraint, the TARGET against its population resolved from
        // live data, and the prior-state read (above) which is owner decision
        // 2's precondition and is journalled by the arm.
        const { journalId } = await openAutomaticExternalWrite(ctx, {
            connectionId: call.connection.id,
            connectionName: call.connection.name,
            endpointUrl: call.connection.url,
            toolName: call.qualified,
            advertisedToolName: call.advertisedName,
            parameterSetLabel: call.parameterSetLabel,
            argumentsJson: JSON.stringify(call.outbound),
            priorStateJson: JSON.stringify(priorState),
        });

        // ── A WORK IQ WRITE IS SENT HERE, AS THE MEMBER (Step 5b4) ───────────
        //
        // The one exception to "nothing is sent from the call". The dispatch
        // pass holds no delegated token and never sends a Work IQ write; the
        // run's own token, exchanged for this segment, is the only one that
        // can (owner decision 2026-12-13). The row is opened above exactly as
        // any other AUTOMATIC row, so the set, the cap and the Art 12 decision
        // are the same; only the sender differs.
        if (call.workIq) {
            const sent = await sendWorkIqWrite(ctx, {
                journalId,
                transport: call.transport,
                advertisedToolName: call.advertisedName,
                args: call.outbound,
            });
            if (sent.outcome === 'APPLIED') {
                return {
                    content: [
                        {
                            type: 'text',
                            text:
                                `SENT — Work IQ accepted the change, made as the member who started this `
                                + `run. Journal reference ${journalId}.`,
                        },
                    ],
                    isError: false,
                };
            }
            if (sent.outcome === 'INDETERMINATE') {
                return {
                    content: [
                        {
                            type: 'text',
                            text:
                                `SENT, OUTCOME UNKNOWN — ${sent.detail} Journal reference ${journalId}. `
                                + `Do not report this as a completed change.`,
                        },
                    ],
                    isError: true,
                };
            }
            return {
                content: [
                    {
                        type: 'text',
                        text:
                            `NOT SENT — the journalled write was held back or could not be claimed. Journal `
                            + `reference ${journalId}. Do not report this as a completed change. Nothing was sent.`,
                    },
                ],
                isError: true,
            };
        }

        // Told to the MODEL in the same shape the other two rungs use, and it
        // must not read as a completed change: the row is queued for the
        // dispatch pass, so the far end has not been touched yet and the run's
        // own conclusion is what a reader takes away.
        return {
            content: [
                {
                    type: 'text',
                    text:
                        `QUEUED FOR UNATTENDED DISPATCH — nothing has been sent yet. This `
                        + `connection is at AUTOMATIC, so no human approval is required and the `
                        + `change will be sent by the external-write dispatch pass. Journal `
                        + `reference ${journalId}. Do not report this as a completed change; the `
                        + `journal row records the outcome.`,
                },
            ],
            isError: false,
        };
    }

    // A rung this build does not implement. Reached only by a rung added to
    // `LADDER` above `AUTOMATIC` without a branch here — a rung that arrives
    // later must be refused until somebody decides what it means, which is the
    // identity ladder's lesson about inheriting permission by falling through.
    throw new Error(
        `external_write_rung_unimplemented: this build dispatches no external write at ` +
            `${mode}. Nothing was sent.`,
    );
}
