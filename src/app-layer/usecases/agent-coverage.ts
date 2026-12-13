/**
 * Per-agent agentic-risk coverage — the query.
 *
 * Measured fact this module exists to fix: before it, `AiSystemRequirementLink`
 * had ZERO read sites anywhere in `src/`, and `usecases/framework/coverage.ts`
 * joins `ControlRequirementLink` and never touches the AI-system link. So the
 * product could register an agent, link its AI-system entry to obligations, and
 * had no way to answer "which agentic risks is this agent covered for". This is
 * that query.
 *
 * THE FRAMEWORK IS RESOLVED AS A FAMILY, NOT A KEY, AND THAT IS LOAD-BEARING.
 * Every framework in this repo exists in up to TWO representations with
 * DIFFERENT `Framework.key` values — the seed row (`OWASP-ASI`) and the YAML
 * library row (`OWASP-ASI-TOP10`) — because `key` is `@unique` and one shared
 * key would make `prisma/seed.ts` and `syncAllLibraries` fight over one row.
 * A tenant's controls may hang off either. A single-key lookup would therefore
 * report a tenant with a full ASI control set as covering nothing, and the
 * failure would look exactly like a tenant that had done no work.
 *
 * The same expansion is applied to the SOURCE side of every cross-framework
 * mapping. Mapping-set YAML resolves refs against library keys
 * (`ISO42001-2023`), while a seeded tenant's ISO 42001 controls hang off the
 * seed row (`ISO42001`). Matching mapping edges by requirement id alone would
 * make inherited coverage silently, permanently zero on every seeded database
 * — which is the commercial claim quietly not being true rather than visibly
 * broken.
 *
 * BOTH HALVES OF THAT RECONCILIATION LIVE IN `domain/framework-representation.ts`
 * — the family id AND the requirement-code spelling. They are separate
 * failures and fixing one alone delivers nothing: the ISO 27001 route was
 * inert on every seeded database because the seeded row carried no
 * `sourceUrn` (so the family never collapsed) AND because the seed numbers
 * Annex A `5.15` where the library numbers it `A.5.15` (so a code-equality
 * join would have reached nothing even after the family collapsed).
 *
 * `loadAgentScopes` IS NO LONGER THE GATE, AND THE NEXT READER MUST KNOW IT.
 * `AiSystemRequirementLink` gated applicability until this module derived it
 * instead, and the gate could only ever be false: the table's only production
 * writer links EU-AI-ACT / ISO 42001 obligation ids, which are disjoint from
 * the ASI rows, so COVERED was unreachable and every risk read "not scoped" on
 * every real tenant. Applicability now comes from the agent's own declared
 * exposure profile (`services/agent-risk-applicability.ts`), and a link onto an
 * ASI requirement survives as an explicit OPERATOR OVERRIDE that forces the
 * risk back in scope — a recorded human decision beats a derivation. Nothing
 * here writes that table, and nothing should start: it is the EU AI-Act
 * obligation table, its rows land in the Annex IV / Article 9 / Annex V
 * conformity drafts, and ten OWASP rows in there would change what an already
 * hash-chained `obligationsLinked` figure means.
 *
 * Read-only. No audit event: this reads existing links, it changes nothing.
 */
import { notFound } from '@/lib/errors/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { assertCanRead } from '../policies/common';
import { RegisteredAgentRepository } from '../repositories/RegisteredAgentRepository';
import {
    classifyAgentRiskCoverage,
    summariseAgentRiskCoverage,
    type AgentRiskCoverageEntry,
    type AgentRiskCoverageSummary,
} from '../services/agent-risk-coverage';
import {
    dedupeControls,
    loadControlsByRequirement,
    loadFrameworkCatalogue,
    loadInheritedCoverage,
} from '../services/inherited-requirement-coverage';
import {
    agentRiskApplicability,
    APPLIES,
    type AgentExposureProfile,
} from '../services/agent-risk-applicability';
import { isAgentRegistrationEnforced } from '@/lib/agentic/agent-registration-gate';
import type { RequestContext } from '../types';

/**
 * The library URN both representations of the OWASP Agentic AI Top 10 carry.
 * `prisma/seed.ts` writes it as `sourceUrn` on the seeded row and
 * `library-importer.ts` writes `library.urn` on the imported one, so this
 * single constant identifies the family without an alias table.
 */
const ASI_LIBRARY_URN = 'urn:inflect:library:owasp-agentic-top10';

/** Fallback for rows that predate the `sourceUrn` convention. */
const ASI_FRAMEWORK_KEYS: readonly string[] = ['OWASP-ASI', 'OWASP-ASI-TOP10'];

export interface AgentRiskCoverageReport {
    readonly agent: {
        readonly id: string;
        readonly name: string;
        readonly status: string;
        readonly riskTier: string | null;
        readonly aiSystemId: string;
    };
    /**
     * FALSE when neither representation of the framework is present in the
     * catalogue. Distinguished from "installed and nothing covered" on purpose:
     * an absence is ambiguous, and a 0% readout for a framework nobody has
     * installed is a different instruction to the operator.
     */
    readonly frameworkInstalled: boolean;
    readonly framework: { readonly key: string; readonly name: string } | null;
    readonly entries: readonly AgentRiskCoverageEntry[];
    readonly summary: AgentRiskCoverageSummary;
    /**
     * TRUE when the inherited routes behind `entries` come from a cut read:
     * more mapping edges landed on the risks than the shared loader's cap
     * (`MAPPING_EDGE_CAP`), so an entry reading uncovered or review-needed may
     * have a route past the cut. A capped read cannot tell "N" from "the first
     * N of more", so the report says which it was.
     */
    readonly truncated: boolean;
}

const EMPTY_SUMMARY: AgentRiskCoverageSummary = {
    total: 0,
    applicableTotal: 0,
    covered: [],
    partiallyCovered: [],
    reviewNeeded: [],
    uncovered: [],
    notApplicable: [],
    coveragePercent: 0,
};

/**
 * Which of the OWASP agentic risks does this registered agent have controls
 * for, and — the part an assessor reads — which does it not?
 */
export async function computeAgentRiskCoverage(
    ctx: RequestContext,
    agentId: string,
    opts: { now?: Date } = {},
): Promise<AgentRiskCoverageReport> {
    assertCanRead(ctx);

    return runInTenantContext(ctx, async (db) => {
        const agent = await RegisteredAgentRepository.getById(db, ctx, agentId);
        if (!agent) throw notFound('Registered agent not found');

        const { agents } = await buildCoverageReports(db, ctx, [agent], opts.now ?? new Date());
        return agents[0];
    });
}

/**
 * The same question asked of EVERY registered agent at once — the matrix an
 * assessor reads rather than the row an operator opens.
 *
 * It shares `buildCoverageReports` with the single-agent path above, and that
 * sharing is the point rather than a tidiness. The family expansion this module
 * carries (two representations of the framework, two spellings of a requirement
 * code) is the hard-won part; a second copy of it computed per-agent in a loop
 * would be both an N+1 and, far worse, a place where the two copies could
 * disagree about what a tenant covers. The only per-agent input is the agent's
 * own `AiSystemRequirementLink` scope, and that is loaded for all agents in one
 * query.
 *
 * `agents` may legitimately be EMPTY, and an empty result is not zero coverage —
 * it is no population. The caller distinguishes them; this function just
 * returns nothing to classify.
 */
export async function computeTenantAgentRiskCoverage(
    ctx: RequestContext,
    opts: { take?: number; now?: Date } = {},
): Promise<TenantAgentRiskCoverage> {
    assertCanRead(ctx);

    return runInTenantContext(ctx, async (db) => {
        const agents = await RegisteredAgentRepository.list(db, ctx, { take: opts.take });
        return buildCoverageReports(db, ctx, agents, opts.now ?? new Date());
    });
}

/**
 * The tenant-wide answer.
 *
 * `frameworkInstalled` and `risks` are properties of the CATALOGUE, not of the
 * agent list, and they are returned separately for that reason: a tenant with no
 * agents can still have the framework installed, and folding the two facts
 * together made an agentless tenant report the framework as absent — which is a
 * different finding, aimed at a different person, than "nobody has registered an
 * agent yet".
 */
export interface TenantAgentRiskCoverage {
    readonly frameworkInstalled: boolean;
    readonly framework: { readonly key: string; readonly name: string } | null;
    /** The distinct risk codes the installed framework carries, in sort order. */
    readonly risks: readonly { readonly code: string; readonly title: string }[];
    readonly agents: readonly AgentRiskCoverageReport[];
    /**
     * TRUE when the shared inherited-coverage read was cut at its mapping-edge
     * cap. It is a property of the catalogue read, not of any one agent, so it
     * is the same value every `agents[i].truncated` carries.
     */
    readonly truncated: boolean;
}

/**
 * The shape both entry points hand in — a subset of the repository's select.
 *
 * `autonomyLevel` and `isLegacyPlaceholder` are here because applicability is
 * derived from them. No repository change was needed: `listSelect` already
 * carries both and `getById` spreads it.
 */
interface CoverageSubject {
    id: string;
    name: string;
    status: unknown;
    riskTier: unknown;
    aiSystemId: string;
    autonomyLevel: number;
    isLegacyPlaceholder: boolean;
}

/**
 * One coverage classification pass over N agents, inside an already-open tenant
 * transaction. Every load below is tenant-wide except `loadAgentScopes`, which
 * is batched over the agents' AI-system ids.
 */
async function buildCoverageReports(
    db: PrismaTx,
    ctx: RequestContext,
    agents: readonly CoverageSubject[],
    now: Date,
): Promise<TenantAgentRiskCoverage> {
    const views = agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        status: String(agent.status),
        riskTier: agent.riskTier === null || agent.riskTier === undefined
            ? null
            : String(agent.riskTier),
        aiSystemId: agent.aiSystemId,
        autonomyLevel: agent.autonomyLevel,
        isLegacyPlaceholder: agent.isLegacyPlaceholder,
    }));

    const catalogue = await loadFrameworkCatalogue(db);

    const asiFrameworks = catalogue.filter(
        (f) => f.sourceUrn === ASI_LIBRARY_URN || ASI_FRAMEWORK_KEYS.includes(f.key),
    );
    if (asiFrameworks.length === 0) {
        return {
            frameworkInstalled: false,
            framework: null,
            risks: [],
            agents: views.map((agent) => ({
                agent,
                frameworkInstalled: false,
                framework: null,
                entries: [],
                summary: EMPTY_SUMMARY,
                truncated: false,
            })),
            truncated: false,
        };
    }

    const framework = { key: asiFrameworks[0].key, name: asiFrameworks[0].name };
    const risks = await loadAgenticRisks(db, asiFrameworks.map((f) => f.id));
    if (risks.length === 0) {
        return {
            frameworkInstalled: true,
            framework,
            risks: [],
            agents: views.map((agent) => ({
                agent,
                frameworkInstalled: true,
                framework,
                entries: [],
                summary: EMPTY_SUMMARY,
                truncated: false,
            })),
            truncated: false,
        };
    }

    const riskRequirementIds = risks.flatMap((r) => r.requirementIds);

    const [
        scopeByAiSystem,
        directControlsByRequirement,
        inherited,
        toolGrantCounts,
        registrationEnforced,
    ] = await Promise.all([
        loadAgentScopes(db, ctx, views.map((a) => a.aiSystemId), riskRequirementIds),
        loadControlsByRequirement(db, ctx, riskRequirementIds),
        // The shared loader (`services/inherited-requirement-coverage.ts`), so
        // this panel and a framework's Coverage tab cannot disagree about which
        // of the tenant's controls reach a requirement through a mapping.
        loadInheritedCoverage(
            db,
            ctx,
            catalogue,
            risks.map((r) => ({ key: r.code, requirementIds: r.requirementIds })),
            now,
        ),
        loadToolGrantCounts(db, ctx, views.map((a) => a.id)),
        // Tenant-wide, so it joins the same fan-out rather than the per-agent
        // map. It is a precondition of the ASI02 exemption, not a lifecycle
        // flag: the grant allowlist is only consulted for a credential bound to
        // a live ACTIVE agent, so in a tenant that has switched the register
        // off an empty grant list denies nothing and the exemption's premise
        // does not hold. See `agent-risk-applicability.ts`.
        isAgentRegistrationEnforced(ctx.tenantId),
    ]);

    // The two derivation inputs are destructured OUT of the reported `agent`
    // rather than carried on it. They are inputs to the classification, not
    // part of this endpoint's response shape, and spreading a view that holds
    // them would widen the wire contract by two undeclared fields — the kind
    // of drift nobody notices until a consumer starts depending on it.
    const reports = views.map(({ autonomyLevel, isLegacyPlaceholder, ...agent }) => {
        const scopedRequirementIds = scopeByAiSystem.get(agent.aiSystemId) ?? new Set<string>();
        // Built ONCE per agent, outside the per-risk map: the profile is a
        // property of the agent, and rebuilding it ten times would invite
        // somebody to move a read in here later.
        const profile: AgentExposureProfile = {
            autonomyLevel,
            toolGrantCount: toolGrantCounts.get(agent.id) ?? 0,
            isLegacyPlaceholder,
            registrationEnforced,
        };
        const entries = risks.map((risk) => {
            const explicitlyScoped = risk.requirementIds.some((id) => scopedRequirementIds.has(id));
            return classifyAgentRiskCoverage({
                code: risk.code,
                title: risk.title,
                section: risk.section,
                explicitlyScoped,
                // A human's recorded decision beats a derivation. An operator
                // who linked this agent's AI system to an ASI requirement has
                // said the risk applies; nothing derived may overrule that.
                applicability: explicitlyScoped
                    ? APPLIES
                    : agentRiskApplicability(risk.code, profile),
                directControls: dedupeControls(
                    risk.requirementIds.flatMap((id) => directControlsByRequirement.get(id) ?? []),
                ),
                inheritedFrom: inherited.routes.get(risk.code) ?? [],
            });
        });

        return {
            agent,
            frameworkInstalled: true,
            framework,
            entries,
            summary: summariseAgentRiskCoverage(entries),
            truncated: inherited.truncated,
        };
    });

    return {
        frameworkInstalled: true,
        framework,
        risks: risks.map((r) => ({ code: r.code, title: r.title })),
        agents: reports,
        truncated: inherited.truncated,
    };
}

// ─── Loaders ─────────────────────────────────────────────────────────

interface AgenticRisk {
    code: string;
    title: string;
    section: string | null;
    sortOrder: number;
    /** Every requirement row carrying this code, across both representations. */
    requirementIds: string[];
}

/**
 * The ten risks, collapsed by CODE across every representation of the
 * framework. The code — `ASI04` — is the stable external identifier an
 * assessor cites; the row id is an implementation detail that differs between
 * a seeded and a library-synced database.
 */
async function loadAgenticRisks(db: PrismaTx, frameworkIds: string[]): Promise<AgenticRisk[]> {
    const rows = await db.frameworkRequirement.findMany({
        where: { frameworkId: { in: frameworkIds }, deprecatedAt: null },
        select: { id: true, code: true, title: true, section: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });

    const byCode = new Map<string, AgenticRisk>();
    for (const row of rows) {
        const existing = byCode.get(row.code);
        if (existing) {
            existing.requirementIds.push(row.id);
            continue;
        }
        byCode.set(row.code, {
            code: row.code,
            title: row.title,
            section: row.section,
            sortOrder: row.sortOrder,
            requirementIds: [row.id],
        });
    }

    return [...byCode.values()].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code),
    );
}

/**
 * Each agent's own scope: `AiSystemRequirementLink` rows for its AI system.
 *
 * An OVERRIDE input, not the gate — see the module header. Nothing writes ASI
 * rows into this table, so on a real tenant it returns nothing and the derived
 * rule decides; a row that IS there is an operator's recorded decision and
 * forces the risk in scope.
 *
 * ONE query for every agent, keyed by AI-system id. A per-agent read here would
 * be the N+1 the matrix exists to avoid, and two agents can legitimately share
 * nothing — an AI-system id absent from the returned map has NO scoped
 * requirements, which is a different fact from "not looked up".
 */
async function loadAgentScopes(
    db: PrismaTx,
    ctx: RequestContext,
    aiSystemIds: readonly string[],
    requirementIds: string[],
): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    if (aiSystemIds.length === 0 || requirementIds.length === 0) return out;

    const links = await db.aiSystemRequirementLink.findMany({
        where: {
            tenantId: ctx.tenantId,
            aiSystemId: { in: [...new Set(aiSystemIds)] },
            requirementId: { in: requirementIds },
        },
        select: { aiSystemId: true, requirementId: true },
    });
    for (const link of links) {
        const bucket = out.get(link.aiSystemId);
        if (bucket) bucket.add(link.requirementId);
        else out.set(link.aiSystemId, new Set([link.requirementId]));
    }
    return out;
}

/**
 * How many tools each agent holds a grant for.
 *
 * ONE `groupBy` for every agent, and it belongs in the shared `Promise.all`
 * rather than inside the per-agent map — a count read in that loop is the N+1
 * the matrix exists to avoid, and it is the one refactor that would trip the
 * query-shape guardrail. An agent ABSENT from the returned map has ZERO grants:
 * that is a fact the allowlist states outright ("EMPTY MEANS NONE… an agent
 * nobody has granted anything to can call nothing"), not a lookup miss, which
 * is why the caller reads it as `?? 0` rather than treating it as unknown.
 *
 * `RegisteredAgentTool` carries no `deletedAt` — a revoked grant is a deleted
 * row — so there is no soft-delete rail to add here.
 */
async function loadToolGrantCounts(
    db: PrismaTx,
    ctx: RequestContext,
    agentIds: readonly string[],
): Promise<Map<string, number>> {
    if (agentIds.length === 0) return new Map();

    const rows = await db.registeredAgentTool.groupBy({
        by: ['agentId'],
        where: { tenantId: ctx.tenantId, agentId: { in: [...new Set(agentIds)] } },
        _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.agentId, r._count._all]));
}
