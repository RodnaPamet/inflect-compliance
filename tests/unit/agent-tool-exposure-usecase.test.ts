/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles mirroring a
 * Prisma transaction client. Per-line typing has poor cost/benefit in test
 * doubles; the file-level disable is this repo's standard for the shape. */
/**
 * Agent tool exposure — the refusals the USECASE owns.
 *
 * The route owns the permission gate and the migration owns the FK and RLS.
 * What is left here, and what neither can see:
 *
 *   1. AN UNKNOWN TOOL IS REFUSED. `toolName` is a plain String column, chosen
 *      over an enum so adding a tool is a deploy and not an `ALTER TYPE`
 *      mid-rolling-deploy. That choice moves the validation to this seam, so
 *      the seam has to actually do it — otherwise a typo produces a grant row
 *      that looks deliberate in the register and matches no tool at runtime.
 *
 *   2. THE AGENT IS RESOLVED INSIDE THE TENANT TRANSACTION, not left to the
 *      foreign key. Postgres runs FK checks as the table owner and therefore
 *      bypasses row security, so the composite FK would happily accept another
 *      tenant's agent id.
 *
 *   3. A RETIRED AGENT CANNOT BE GRANTED, BUT CAN BE REVOKED FROM. Taking
 *      authority away is never the move to refuse — the same reason the kill
 *      switch carries no precondition. A revoke path that refused on a
 *      closed-file agent would be a control that stops working exactly when
 *      somebody is trying to clean up.
 */

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(),
}));

jest.mock('@/app-layer/events/audit', () => ({
    logEvent: jest.fn().mockResolvedValue(undefined),
}));

import {
    grantAgentTool,
    listAgentTools,
    revokeAgentTool,
} from '@/app-layer/usecases/agent-tool-exposure';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_TOOL_NAMES, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { externalToolName } from '@/lib/mcp/external-tool-name';
import { a2aSendToolName } from '@/lib/agentic/a2a/send-tool';
import { ceilingForRiskTier, DENY_CEILING } from '@/lib/agentic/autonomy-ceiling';
import { makeRequestContext } from '../helpers/make-context';

const mockRunInTx = runInTenantContext as jest.MockedFunction<any>;
const mockLogEvent = logEvent as jest.MockedFunction<any>;

const ctx = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1' });
/** A workspace holding every module, so every module's tools are grantable (P11.3c). */
const ctxHoldingEveryModule = makeRequestContext('ADMIN', {
    tenantId: 'tenant-1',
    userId: 'user-1',
    heldModules: ['CRM', 'ERP', 'PM'],
});
/** The legacy product's tools: what a workspace holding no module is offered. */
// The legacy product's tools, then `recall_memory` (agent memory, Step 5): a
// run-bound tool grantable whatever the code switch says. `run_code` is not
// offered here, the code switch being off.
const LEGACY_TOOL_NAMES = [...MCP_TOOL_NAMES.filter((n) => moduleOfMcpTool(n) === null), 'recall_memory'];

interface DbOptions {
    /** The agent the tenant-scoped lookup resolves, or null for "not ours". */
    agent?: {
        id: string;
        status: string;
        dataAccessScope?: string;
        // NULL is a real value here, not an omission — it is the UNSCORED
        // agent, whose ceiling is DENY rather than a friendly low tier.
        riskTier?: string | null;
        autonomyLevel?: number;
    } | null;
    /** Rows the revoke deleteMany reports. */
    revoked?: number;
    /**
     * The agent's standing COMPLETED risk assessment, if it has one. `null`
     * (the default) is "never scored", which is the state in which the
     * post-grant staleness re-evaluation has nothing to compare against and
     * returns without writing.
     */
    standingAssessment?: Record<string, unknown> | null;
    /**
     * Qualified names of EXTERNAL tools this tenant has a pin on file for.
     * A pin is what makes an external tool grantable at all, so the default of
     * none is the state in which none of them are.
     */
    externalPins?: string[];
    /**
     * `a2a-peer` connections (#3679), each naming a peer, and the peers that
     * carry a pin a person approved. A send to a peer is grantable only when
     * both hold, so the default of none is the state in which no send is.
     */
    a2aConnections?: Array<{ id: string; peerId: string }>;
    pinnedPeerIds?: string[];
}

function makeDb(options: DbOptions = {}) {
    const upserts: any[] = [];
    const deletes: any[] = [];
    const staleness: any[] = [];
    const db = {
        registeredAgent: {
            findFirst: jest.fn(async () =>
                options.agent === undefined
                    ? {
                          id: 'agent-1',
                          status: 'ACTIVE',
                          // The extra columns `getScoringState` selects. A grant
                          // is one of the assessment staleness triggers, so the
                          // usecase re-evaluates freshness in the same
                          // transaction and reads the agent through that
                          // selection.
                          name: 'Agent one',
                          autonomyLevel: 2,
                          // WRITE_TENANT_DATA because this fixture is granted
                          // PROPOSE tools below, whose base data rung is
                          // WRITE_TENANT_DATA. A narrower declaration here would
                          // be refused by the grant seam — which is the point of
                          // that seam, and not a thing to work around in the
                          // fixture that exercises everything else.
                          dataAccessScope: 'WRITE_TENANT_DATA',
                          reversibility: 'REVERSIBLE',
                          provenance: 'FIRST_PARTY',
                          modelRef: null,
                          riskTier: 'LOW',
                          riskTierScoredAt: new Date(),
                          _count: { tools: 1 },
                          tools: [{ toolName: 'list_risks', createdAt: new Date(0) }],
                      }
                    : options.agent,
            ),
        },
        agentRiskAssessment: {
            findFirst: jest.fn(async () => options.standingAssessment ?? null),
            updateMany: jest.fn(async (args: any) => {
                staleness.push(args);
                return { count: 1 };
            }),
        },
        mcpToolManifestPin: {
            findMany: jest.fn(async () =>
                (options.externalPins ?? []).map((toolName) => ({ toolName })),
            ),
            findUnique: jest.fn(async (args: any) =>
                (options.externalPins ?? []).includes(args.where.tenantId_toolName.toolName)
                    ? { id: 'pin-1' }
                    : null,
            ),
        },
        integrationConnection: {
            findMany: jest.fn(async () =>
                (options.a2aConnections ?? []).map((c) => ({ id: c.id, configJson: { peerId: c.peerId } })),
            ),
        },
        peerAgent: {
            findMany: jest.fn(async (args: any) =>
                (options.pinnedPeerIds ?? [])
                    .filter((id) => (args.where.id.in as string[]).includes(id))
                    .map((id) => ({ id })),
            ),
        },
        registeredAgentTool: {
            findMany: jest.fn(async () => [
                { id: 't1', toolName: 'list_risks', grantedByUserId: 'user-1', createdAt: new Date() },
            ]),
            upsert: jest.fn(async (args: any) => {
                upserts.push(args);
                return { id: 'g1', toolName: args.create.toolName, createdAt: new Date() };
            }),
            deleteMany: jest.fn(async (args: any) => {
                deletes.push(args);
                return { count: options.revoked ?? 1 };
            }),
        },
    };
    mockRunInTx.mockImplementation(async (_ctx: any, fn: any) => fn(db));
    return { db, upserts, deletes, staleness };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('grantAgentTool', () => {
    it('refuses a tool name that is not in the catalogue', async () => {
        makeDb();
        await expect(
            grantAgentTool(ctx, 'agent-1', { toolName: 'list_everything' }),
        ).rejects.toThrow(/Unknown MCP tool/);
    });

    it('accepts every name the catalogue does list', async () => {
        // Paired positive, and over the WHOLE catalogue rather than one
        // example: a validator keyed on a stale copy of the list would refuse
        // a real tool, which is the same defect pointing the other way.
        // One kind is known and still refused, by its own reason: a proposing tool behind a skill no model has passed.
        const waits: readonly string[] = Object.values(MCP_MODULE_PROPOSE_TOOL_NAMES).flat().filter((name) => !toolMounted(name));
        for (const toolName of waits) {
            makeDb();
            await expect(grantAgentTool(ctxHoldingEveryModule, 'agent-1', { toolName })).rejects.toMatchObject({ details: { reason: 'SKILL_NOT_EVALUATED' } });
        }
        for (const toolName of MCP_TOOL_NAMES.filter((name) => !waits.includes(name))) {
            const { upserts } = makeDb();
            await expect(grantAgentTool(ctxHoldingEveryModule, 'agent-1', { toolName })).resolves.toMatchObject({
                toolName,
            });
            expect(upserts[0].create.toolName).toBe(toolName);
        }
    });

    it('refuses an agent that is not this tenant\'s', async () => {
        makeDb({ agent: null });
        await expect(
            grantAgentTool(ctx, 'someone-elses-agent', { toolName: 'list_risks' }),
        ).rejects.toThrow(/not found/i);
    });

    it('resolves the agent by (id, tenantId), not by id alone', async () => {
        // The FK cannot own this check — Postgres runs FK checks as the table
        // owner and so bypasses RLS. The `where` is the enforcement.
        const { db } = makeDb();
        await grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' });
        expect(db.registeredAgent.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: 'agent-1', tenantId: 'tenant-1' }),
            }),
        );
    });

    it('refuses a RETIRED agent', async () => {
        makeDb({ agent: { id: 'agent-1', status: 'RETIRED' } });
        await expect(
            grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' }),
        ).rejects.toThrow(/retired/i);
    });

    it('allows a SUSPENDED agent — suspension is reversible, and its tool list is what you fix first', async () => {
        makeDb({
            agent: {
                id: 'agent-1',
                status: 'SUSPENDED',
                dataAccessScope: 'READ_TENANT_DATA',
            },
        });
        await expect(
            grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' }),
        ).resolves.toMatchObject({ toolName: 'list_risks' });
    });

    it('writes the grant scoped to the tenant and audits it', async () => {
        const { upserts } = makeDb();
        await grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' });
        expect(upserts[0].create).toMatchObject({
            tenantId: 'tenant-1',
            agentId: 'agent-1',
            toolName: 'list_risks',
            grantedByUserId: 'user-1',
        });
        expect(mockLogEvent).toHaveBeenCalledWith(
            expect.anything(),
            ctx,
            expect.objectContaining({ action: 'AGENT_TOOL_GRANTED' }),
        );
    });
});

/**
 * ── THE SECOND AXIS AT THE SAME SEAM ────────────────────────────────
 *
 * `assertGrantWithinTier` bounded a grant on AUTONOMY. Nothing bounded it on
 * DATA, and the register declares both — so an agent registered as reaching
 * `READ_METADATA` could be granted `list_risks`, which reads tenant data on
 * every call. Two consequences, and the second is what made it urgent: the risk
 * score is computed FROM the declaration, and the policy card seeds its data
 * ceiling FROM the declaration, so the first card created for such an agent
 * permitted a tool the card itself refused on every call.
 */
describe('a grant the declared data axis could never exercise', () => {
    it('is refused, and writes no grant row', async () => {
        const { upserts } = makeDb({
            agent: { id: 'agent-1', status: 'ACTIVE', dataAccessScope: 'READ_METADATA' },
        });

        const err = await grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' }).catch(
            (e: Error) => e,
        );
        // Both halves named separately rather than joined by a wildcard span: a
        // span between two needles re-forms across whatever sits between them,
        // so it would still match a message that had lost one of the two facts.
        expect((err as Error).message).toMatch(/"list_risks" reaches READ_TENANT_DATA/);
        expect((err as Error).message).toMatch(/registered as reaching READ_METADATA/);

        // The refusal is worth nothing if the row lands anyway: the register is
        // read as evidence, and a grant that exists but is refused at runtime is
        // the exact state this seam exists to keep out of it.
        expect(upserts).toHaveLength(0);
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('allows a tool whose BASE rung fits even though its MAXIMUM does not', async () => {
        // The paired positive, and the one that says the rule reads the base
        // rung. `get_framework_status` returns the installable-framework
        // catalogue with no arguments (READ_METADATA) and this tenant's coverage
        // when given a `frameworkKey` (READ_TENANT_DATA). A metadata agent may
        // hold it — the tool works, and the wider ARGUMENT is refused at the
        // boundary. A rule written against the maximum would refuse this grant
        // and make the argument-derived rung pointless.
        const { upserts } = makeDb({
            agent: { id: 'agent-1', status: 'ACTIVE', dataAccessScope: 'READ_METADATA' },
        });

        await expect(
            grantAgentTool(ctx, 'agent-1', { toolName: 'get_framework_status' }),
        ).resolves.toMatchObject({ toolName: 'get_framework_status' });
        expect(upserts[0].create.toolName).toBe('get_framework_status');
    });

    it('applies to an UNSCORED agent, unlike the tier rule', async () => {
        // Deliberately different from `assertGrantWithinTier`, which SKIPS an
        // unscored agent so a DRAFT agent's tool list can be prepared before
        // anybody scores it. The tier is absent until somebody computes it; the
        // data axis is declared at registration and is never absent, so there is
        // nothing to wait for — and this is the declaration the score is about
        // to be computed from.
        const { upserts } = makeDb({
            agent: {
                id: 'agent-1',
                status: 'DRAFT',
                dataAccessScope: 'NONE',
                riskTier: undefined,
            },
        });

        await expect(
            grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' }),
        ).rejects.toThrow(/registered as reaching NONE/);
        expect(upserts).toHaveLength(0);
    });

    it('names the two remedies, because the grant is only half of the disagreement', async () => {
        // Either the declaration is wrong (raise it — that re-scores the agent,
        // which is the price) or the grant is (pick a narrower tool). An error
        // that only said "refused" would leave an operator to guess which of
        // their two records is the false one.
        makeDb({
            agent: { id: 'agent-1', status: 'ACTIVE', dataAccessScope: 'READ_METADATA' },
        });

        const err = await grantAgentTool(ctx, 'agent-1', { toolName: 'list_risks' }).catch(
            (e: Error) => e,
        );
        expect((err as Error).message).toMatch(/Raise the agent's data-access scope/);
        expect((err as Error).message).toMatch(/re-scores it/);
        expect((err as Error).message).toMatch(/grant a tool that stays within READ_METADATA/);
    });
});

describe('revokeAgentTool', () => {
    it('deletes scoped to the tenant and audits it', async () => {
        const { deletes } = makeDb();
        await revokeAgentTool(ctx, 'agent-1', 'list_risks');
        expect(deletes[0].where).toMatchObject({
            tenantId: 'tenant-1',
            agentId: 'agent-1',
            toolName: 'list_risks',
        });
        expect(mockLogEvent).toHaveBeenCalledWith(
            expect.anything(),
            ctx,
            expect.objectContaining({ action: 'AGENT_TOOL_REVOKED' }),
        );
    });

    it('reports a no-op revoke rather than claiming success', async () => {
        makeDb({ revoked: 0 });
        await expect(revokeAgentTool(ctx, 'agent-1', 'list_risks')).rejects.toThrow(/not granted/i);
    });

    it('works on a RETIRED agent — taking authority away is never refused', async () => {
        const { db } = makeDb({ agent: { id: 'agent-1', status: 'RETIRED' } });
        await expect(revokeAgentTool(ctx, 'agent-1', 'list_risks')).resolves.toMatchObject({
            revoked: true,
        });
        // And it does not even look the agent up — the grantability check is
        // deliberately absent from this path.
        expect(db.registeredAgent.findFirst).not.toHaveBeenCalled();
    });
});

describe('listAgentTools', () => {
    it('returns the grants plus the catalogue a UI can offer', async () => {
        makeDb();
        const out = await listAgentTools(ctx, 'agent-1');
        expect(out.granted.map((g: any) => g.toolName)).toEqual(['list_risks']);
        expect(out.available).toEqual(LEGACY_TOOL_NAMES);
    });

    /**
     * ── THE CEILING, ASSERTED ON THE PAYLOAD RATHER THAN BESIDE IT ──────
     *
     * `tests/unit/agent-tool-ceiling-visibility.test.ts` composes the same
     * three helpers under a comment reading "what `listAgentTools` computes".
     * That is a docstring asserting a correspondence, not a test of it: the
     * file never imports `listAgentTools`. Nor does the type system tie them —
     * `AgentToolsPayload` is hand-declared in `ToolsTab.tsx` with
     * `autonomyCeiling?: number`, so the field is optional to the client and
     * `undefined` renders NO badge by design.
     *
     * Deleting `autonomyCeiling` from this payload therefore took the whole
     * "which grants are inert" feature dark, with all 20 tests in the two
     * suites green and `tsc` silent. These cases call the usecase and read the
     * field off what it actually returns.
     *
     * The expected values are LITERAL, and each case is pinned on a DIFFERENT
     * binding term, so a payload returning any one term alone fails at least
     * one of them. Re-deriving them through `resolveAutonomyCeiling` would
     * reproduce the tautology this is replacing.
     */
    it('carries a ceiling narrowed by the REGISTERED AUTONOMY — the term grant-time never checks', async () => {
        makeDb({
            agent: { id: 'agent-1', status: 'ACTIVE', riskTier: 'LOW', autonomyLevel: 1 },
        });
        const out = await listAgentTools(ctx, 'agent-1');

        expect(out.autonomyCeiling).toBe(1);
        // The second number, beside the answer. The tier alone says something
        // higher, so a payload returning the tier cap cannot pass — and were
        // the two equal this would be pinning a coincidence.
        expect(out.autonomyCeiling).toBeLessThan(ceilingForRiskTier('LOW'));
    });

    it('carries DENY for an UNSCORED agent, whatever autonomy it registered', async () => {
        // The other direction: the registered autonomy alone says 6.
        makeDb({
            agent: { id: 'agent-1', status: 'ACTIVE', riskTier: null, autonomyLevel: 6 },
        });
        const out = await listAgentTools(ctx, 'agent-1');
        expect(out.autonomyCeiling).toBe(DENY_CEILING);
    });

    it('carries the TIER CAP when that is the narrower term — the badge must not fire on everything', async () => {
        // The positive control, and the third distinct binding term. A payload
        // hard-coding DENY_CEILING, or echoing the registered autonomy,
        // satisfies one of the two cases above and fails here.
        makeDb({
            agent: { id: 'agent-1', status: 'ACTIVE', riskTier: 'LOW', autonomyLevel: 6 },
        });
        const out = await listAgentTools(ctx, 'agent-1');

        expect(out.autonomyCeiling).toBe(ceilingForRiskTier('LOW'));
        expect(out.autonomyCeiling).toBeLessThan(6);
        expect(out.autonomyCeiling).toBeGreaterThan(DENY_CEILING);
    });
});

/**
 * EXTERNAL TOOLS — grantable only once their definition has been accepted, and
 * only to an agent that declared it reaches outside the boundary.
 *
 * The second half is the one worth pinning. A tool on somebody else's MCP
 * server reaches `EXTERNAL_EGRESS` on every call — the enum's top rung, "the
 * only one whose blast radius is not bounded by the tenant's own database". If
 * it were left to the class default it would answer `WRITE_TENANT_DATA`, and an
 * agent registered at that scope could be granted a tool that leaves the
 * platform while its declaration — and the risk score standing on that
 * declaration — said otherwise.
 */
describe('external tools', () => {
    const CONN = 'cmconnaaa';
    const EXT = externalToolName(CONN, 'list_alerts');

    /** The default fixture, with the declared scope under test. */
    const agentDeclaring = (dataAccessScope: string) => ({
        id: 'agent-1',
        status: 'ACTIVE',
        name: 'Agent one',
        autonomyLevel: 2,
        dataAccessScope,
        reversibility: 'REVERSIBLE',
        provenance: 'FIRST_PARTY',
        modelRef: null,
        riskTier: 'LOW',
        riskTierScoredAt: new Date(),
        _count: { tools: 1 },
        tools: [{ toolName: 'list_risks', createdAt: new Date(0) }],
    });

    it('grants one whose definition is pinned, to an agent that declared egress', async () => {
        const { upserts } = makeDb({
            agent: agentDeclaring('EXTERNAL_EGRESS'),
            externalPins: [EXT],
        });
        await expect(grantAgentTool(ctx, 'agent-1', { toolName: EXT })).resolves.toMatchObject({
            toolName: EXT,
        });
        expect(upserts[0].create.toolName).toBe(EXT);
    });

    it('refuses one with no approved definition on file', async () => {
        const { upserts } = makeDb({
            agent: agentDeclaring('EXTERNAL_EGRESS'),
            externalPins: [],
        });
        await expect(grantAgentTool(ctx, 'agent-1', { toolName: EXT })).rejects.toThrow(
            /no approved definition on file/,
        );
        expect({ writes: upserts.length }).toEqual({ writes: 0 });
    });

    it('refuses one to an agent that did not declare it reaches outside', async () => {
        const { upserts } = makeDb({
            agent: agentDeclaring('WRITE_TENANT_DATA'),
            externalPins: [EXT],
        });
        await expect(grantAgentTool(ctx, 'agent-1', { toolName: EXT })).rejects.toThrow(
            /reaches EXTERNAL_EGRESS on every call/,
        );
        expect({ writes: upserts.length }).toEqual({ writes: 0 });
    });

    it('offers pinned external tools as available, alongside the built-in catalogue', async () => {
        makeDb({ externalPins: [EXT] });
        const res: any = await listAgentTools(ctx, 'agent-1');
        expect(res.available).toEqual([...LEGACY_TOOL_NAMES, EXT]);
        // And the rung a UI compares against is present for it, not just for ours.
        expect(res.requiredAutonomy[EXT]).toBeGreaterThan(0);
    });

    it('does not offer an external tool that has no pin', async () => {
        makeDb({ externalPins: [] });
        const res: any = await listAgentTools(ctx, 'agent-1');
        expect(res.available).toEqual([...LEGACY_TOOL_NAMES]);
    });
});

describe('A2A sends (#3679)', () => {
    const SEND = a2aSendToolName('cmconnpeer');
    const agent = {
        id: 'agent-1',
        status: 'ACTIVE',
        name: 'Agent one',
        autonomyLevel: 2,
        dataAccessScope: 'EXTERNAL_EGRESS',
        reversibility: 'REVERSIBLE',
        provenance: 'FIRST_PARTY',
        modelRef: null,
        riskTier: 'LOW',
        riskTierScoredAt: new Date(),
        _count: { tools: 1 },
        tools: [{ toolName: 'list_risks', createdAt: new Date(0) }],
    };

    it('offers the send of a connection whose peer is pinned', async () => {
        makeDb({ a2aConnections: [{ id: 'cmconnpeer', peerId: 'peerpinned1' }], pinnedPeerIds: ['peerpinned1'] });
        const res: any = await listAgentTools(ctx, 'agent-1');
        expect(res.available).toEqual([...LEGACY_TOOL_NAMES, SEND]);
    });

    it('does not offer the send of a connection whose peer has no pin', async () => {
        makeDb({ a2aConnections: [{ id: 'cmconnpeer', peerId: 'peerunpinned' }], pinnedPeerIds: [] });
        const res: any = await listAgentTools(ctx, 'agent-1');
        expect(res.available).toEqual([...LEGACY_TOOL_NAMES]);
    });

    it('refuses to grant a send whose peer has no pin, even with a manifest pin on the name', async () => {
        // The tool's definition is Inflect's own; what a person must have
        // reviewed is the PEER'S CARD, so a pin on the name proves nothing.
        const { upserts } = makeDb({
            agent,
            externalPins: [SEND],
            a2aConnections: [{ id: 'cmconnpeer', peerId: 'peerunpinned' }],
            pinnedPeerIds: [],
        });
        await expect(grantAgentTool(ctx, 'agent-1', { toolName: SEND })).rejects.toThrow(
            /not a send to a pinned A2A peer/,
        );
        expect({ writes: upserts.length }).toEqual({ writes: 0 });
    });

    it('grants a send whose peer is pinned, to an agent that declared egress', async () => {
        const { upserts } = makeDb({
            agent,
            a2aConnections: [{ id: 'cmconnpeer', peerId: 'peerpinned1' }],
            pinnedPeerIds: ['peerpinned1'],
        });
        await expect(grantAgentTool(ctx, 'agent-1', { toolName: SEND })).resolves.toMatchObject({ toolName: SEND });
        expect(upserts[0].create.toolName).toBe(SEND);
    });
});

describe("a module's tools (Inflect Business P11.3c)", () => {
    it('are offered only where the workspace holds the module', async () => {
        makeDb();
        const without = await listAgentTools(ctx, 'agent-1');
        expect(without.available).not.toContain('crm_list_deals');
        expect(without.available).not.toContain('crm_get_sales_metrics');

        makeDb();
        const holdingCrm = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: ['CRM'] });
        const withCrm = await listAgentTools(holdingCrm, 'agent-1');
        expect(withCrm.available).toEqual(expect.arrayContaining(['crm_get_sales_metrics', 'crm_list_sales_metric_records', 'crm_list_deals']));
        expect(withCrm.requiredAutonomy.crm_list_deals).toBe(withCrm.requiredAutonomy.list_risks);
    });

    it('are refused a grant where the module is not held, before the agent is read', async () => {
        const { db, upserts } = makeDb();
        const holdingErp = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: ['ERP'] });
        await expect(grantAgentTool(holdingErp, 'agent-1', { toolName: 'crm_list_deals' })).rejects.toMatchObject({
            message: expect.stringContaining('does not hold'),
            details: { reason: 'MODULE_NOT_HELD' },
        });
        expect(upserts).toEqual([]);
        expect(db.registeredAgent.findFirst).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('are granted, as read tools, where it is held', async () => {
        const { upserts } = makeDb();
        const holdingCrm = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: ['CRM'] });
        await expect(grantAgentTool(holdingCrm, 'agent-1', { toolName: 'crm_get_sales_metrics' })).resolves.toMatchObject({
            toolName: 'crm_get_sales_metrics',
        });
        expect(upserts[0].create.toolName).toBe('crm_get_sales_metrics');
    });
});
