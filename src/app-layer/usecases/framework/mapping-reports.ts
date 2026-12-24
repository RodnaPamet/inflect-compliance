/**
 * The framework page's two mapping reports, the only product surfaces of the
 * mapping walk's `depthLimited` marker (owner decision 2026-12-18):
 *
 *   - `traceRequirement` — one requirement's traceability: which requirements
 *     in OTHER frameworks it maps to (directly or through up to
 *     `MAPPING_WALK_MAX_DEPTH` hops), and the tenant's controls on each.
 *     Reads `getRequirementTraceability`.
 *   - `compareFrameworks` — "Compare with…": which of another framework's
 *     requirements this one's mappings reach, and so what that framework adds.
 *     Reads `performGapAnalysis`.
 *
 * TWO CONTEXTS, ON PURPOSE. The framework catalogue and the mapping edges are
 * GLOBAL reference data (no `tenantId`), so both walks run in
 * `runInGlobalContext`, as the gap-analysis usecase already does; nothing of a
 * tenant goes into them. The tenant's controls are read afterwards, in
 * `runInTenantContext`, and only for the requirements the walk returned — so a
 * tenant's data can only ever flow through its own context.
 *
 * NEVER A CLEAN 100%. A comparison over no requirements, or a trace that found
 * no mapping, is returned with its empty list and no percentage: the page says
 * there is nothing to compare or trace. A report cut at a bound names the cut
 * (`truncatedBy`), and a walk the depth bound stopped says so (`depthLimited`).
 *
 * Read-only. No audit event: it reads catalogue rows and links other seams
 * wrote.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInGlobalContext, runInTenantContext } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import {
    COMPARISON_REQUIREMENT_CAP,
    MAPPING_WALK_MAX_DEPTH,
    TRACEABILITY_FINDING_CAP,
    type MappingReportCut,
} from '@/lib/mapping-report-bounds';
import { assertCanViewFrameworks } from '../../policies/framework.policies';
import { composeMappingStrengths, type MappingStrengthValue } from '../../domain/requirement-mapping.types';
import { frameworkFamilyId } from '../../domain/framework-representation';
import { mappingReportCodes } from '../../domain/mapping-report-alignment';
import {
    CONFIDENCE_RANK,
    enrichWithTenantImplementations,
    strengthToConfidence,
    type CoverageConfidence,
    type GapStatus,
    type TenantControlImplementation,
    type TraceabilityFinding,
} from '../../services/cross-framework-traceability';
import { resolveMappingReportSources } from '../../services/mapping-report-sources';
import {
    dedupeControls,
    loadControlsByRequirement,
    loadFrameworkCatalogue,
    type CoveringControl,
} from '../../services/inherited-requirement-coverage';
import { getRequirementTraceability, performGapAnalysis } from '../gap-analysis';
import type { RequestContext } from '../../types';

/**
 * Bound on the requirement rows read to find the other representation of the
 * walk's targets. Two orders of magnitude clear of the data (a few hundred
 * targets, two spellings each at most); it exists so a malformed catalogue
 * cannot turn one sheet into an unbounded read.
 */
const ALIAS_ROW_CAP = 5000;

// ─── Wire shapes ─────────────────────────────────────────────────────────────

export interface RequirementTraceFinding {
    readonly frameworkKey: string;
    readonly frameworkName: string;
    readonly requirementCode: string;
    readonly requirementTitle: string;
    readonly strength: MappingStrengthValue;
    readonly confidence: CoverageConfidence;
    readonly isDirect: boolean;
    /** Mapping hops from the requirement (1 = direct). */
    readonly depth: number;
    /** The tenant's controls on that requirement, in either representation of its framework. */
    readonly controls: readonly CoveringControl[];
}

export interface RequirementTraceView {
    readonly framework: { readonly key: string; readonly name: string };
    readonly requirement: { readonly code: string; readonly title: string };
    /** Strongest first. Empty means no mapping leads anywhere from this requirement. */
    readonly findings: readonly RequirementTraceFinding[];
    /** The other frameworks the findings fall in. */
    readonly frameworks: readonly { readonly key: string; readonly name: string; readonly findings: number }[];
    /** The depth the walk stops at. */
    readonly maxDepth: number;
    /** TRUE when the walk stopped at `maxDepth` with a mapping one hop further: more may exist. */
    readonly depthLimited: boolean;
    readonly truncated: boolean;
    readonly truncatedBy: readonly MappingReportCut[];
}

export interface FrameworkComparisonEntry {
    readonly code: string;
    readonly title: string;
    readonly status: GapStatus;
    /** The strongest of this framework's requirements that reaches it, if any. */
    readonly bestSource: {
        readonly code: string;
        readonly strength: MappingStrengthValue;
        readonly isDirect: boolean;
        /** Mapping hops from it (1 = direct). */
        readonly depth: number;
    } | null;
    /** The tenant's own controls on the compared requirement, in either representation. */
    readonly controls: readonly CoveringControl[];
}

export interface FrameworkComparisonView {
    readonly framework: { readonly key: string; readonly name: string };
    readonly against: { readonly key: string; readonly name: string };
    /** The compared framework's requirements in this report. Zero: nothing to compare. */
    readonly total: number;
    readonly summary: {
        readonly covered: number;
        readonly partiallyCovered: number;
        readonly reviewNeeded: number;
        /** What the compared framework adds: requirements no mapping from this one reaches. */
        readonly notCovered: number;
    };
    /** Gaps first. */
    readonly entries: readonly FrameworkComparisonEntry[];
    readonly maxDepth: number;
    /** TRUE when any walk stopped at `maxDepth` with a mapping one hop further: a gap may be reachable. */
    readonly depthLimited: boolean;
    readonly truncated: boolean;
    readonly truncatedBy: readonly MappingReportCut[];
}

// ─── Tenant controls across representations ─────────────────────────────────

interface TargetRequirement {
    readonly id: string;
    readonly code: string;
    readonly frameworkKey: string;
}

/**
 * The tenant's controls on each target requirement, whichever representation
 * of its framework the tenant's links hang off. A mapping edge lands on ONE
 * row (usually the library one); a tenant may have linked its controls to the
 * seeded twin, which `framework-representation-aliases.ts` explains. Three
 * reads, none in a loop: the catalogue, the family rows spelling the targets'
 * codes, and the tenant's links to all of them.
 *
 * Runs in the TENANT's context: the link read is the only tenant data here.
 */
async function controlsOnTargets(
    db: PrismaTx,
    ctx: RequestContext,
    targets: readonly TargetRequirement[],
): Promise<Map<string, CoveringControl[]>> {
    if (targets.length === 0) return new Map();

    const catalogue = await loadFrameworkCatalogue(db);
    const byKey = new Map(catalogue.map((f) => [f.key, f]));
    const byId = new Map(catalogue.map((f) => [f.id, f]));
    const familyOfKey = (key: string) =>
        frameworkFamilyId({ key, sourceUrn: byKey.get(key)?.sourceUrn ?? null });

    // (family, code as any of its rows spells it) → the targets it answers for.
    const rowKey = (family: string, code: string) => `${family}\u0000${code}`;
    const targetsByRowKey = new Map<string, string[]>();
    const families = new Set<string>();
    const codes = new Set<string>();
    for (const target of targets) {
        const family = familyOfKey(target.frameworkKey);
        families.add(family);
        for (const code of mappingReportCodes(family, target.code)) {
            codes.add(code);
            const key = rowKey(family, code);
            const bucket = targetsByRowKey.get(key);
            if (bucket) bucket.push(target.id);
            else targetsByRowKey.set(key, [target.id]);
        }
    }

    const familyFrameworkIds = catalogue
        .filter((f) => families.has(frameworkFamilyId(f)))
        .map((f) => f.id);
    const rows = familyFrameworkIds.length === 0 ? [] : await db.frameworkRequirement.findMany({
        where: { frameworkId: { in: familyFrameworkIds }, code: { in: [...codes] }, deprecatedAt: null },
        select: { id: true, code: true, frameworkId: true },
        take: ALIAS_ROW_CAP,
    });

    // Every row id → the targets it stands for (a target always stands for itself).
    const targetsByRow = new Map<string, Set<string>>();
    for (const target of targets) targetsByRow.set(target.id, new Set([target.id]));
    for (const row of rows) {
        const fw = byId.get(row.frameworkId);
        if (!fw) continue;
        const meant = targetsByRowKey.get(rowKey(frameworkFamilyId(fw), row.code));
        if (!meant) continue;
        const bucket = targetsByRow.get(row.id) ?? new Set<string>();
        for (const id of meant) bucket.add(id);
        targetsByRow.set(row.id, bucket);
    }

    const byRow = await loadControlsByRequirement(db, ctx, [...targetsByRow.keys()]);
    const collected = new Map<string, CoveringControl[]>();
    for (const [rowId, controls] of byRow) {
        for (const targetId of targetsByRow.get(rowId) ?? []) {
            collected.set(targetId, [...(collected.get(targetId) ?? []), ...controls]);
        }
    }
    const out = new Map<string, CoveringControl[]>();
    for (const [targetId, controls] of collected) out.set(targetId, dedupeControls(controls));
    return out;
}

// ─── Traceability ────────────────────────────────────────────────────────────

const strongestFirst = (a: TraceabilityFinding, b: TraceabilityFinding) =>
    b.confidenceRank - a.confidenceRank ||
    a.depth - b.depth ||
    a.target.frameworkKey.localeCompare(b.target.frameworkKey) ||
    a.target.requirementCode.localeCompare(b.target.requirementCode);

/**
 * A finding of the walk from a library row, read for a requirement that is
 * only one part of that row: the part-of step is composed into the strength.
 */
function forPartOfSource(finding: TraceabilityFinding): TraceabilityFinding {
    const mappingStrength = composeMappingStrengths('SUBSET', finding.mappingStrength);
    const confidence = strengthToConfidence(mappingStrength);
    return { ...finding, mappingStrength, confidence, confidenceRank: CONFIDENCE_RANK[confidence] };
}

/**
 * Where one of this framework's requirements leads in every OTHER framework.
 *
 * The walk starts from every row that means the requirement — its own and its
 * other representation's — because a mapping authored against the library
 * row is invisible from the seeded one, and the sheet would otherwise read "no
 * mappings" for a requirement that has them.
 */
export async function traceRequirement(
    ctx: RequestContext,
    frameworkKey: string,
    requirementCode: string,
): Promise<RequirementTraceView> {
    assertCanViewFrameworks(ctx);

    const global = await runInGlobalContext(async (db) => {
        const fw = await db.framework.findFirst({
            where: { key: frameworkKey },
            select: { id: true, key: true, name: true, sourceUrn: true },
        });
        if (!fw) throw notFound('Framework not found');
        const requirement = await db.frameworkRequirement.findFirst({
            where: { frameworkId: fw.id, code: requirementCode, deprecatedAt: null },
            select: { id: true, code: true, title: true },
        });
        if (!requirement) throw notFound('Requirement not found');

        const sources = await resolveMappingReportSources(db, fw, [requirement]);
        // At most a handful of rows (one per representation), walked in turn.
        const reports = [];
        for (const [sourceRequirementId, [stands]] of sources) {
            const report = await getRequirementTraceability(
                { sourceRequirementId, maxDepth: MAPPING_WALK_MAX_DEPTH },
                db,
            );
            reports.push(stands.part ? { ...report, findings: report.findings.map(forPartOfSource) } : report);
        }
        return { fw, requirement, reports };
    });

    // One finding per target row: the strongest (then shortest) route to it.
    const bestByTarget = new Map<string, TraceabilityFinding>();
    for (const report of global.reports) {
        for (const finding of report.findings) {
            const held = bestByTarget.get(finding.target.requirementId);
            if (!held || strongestFirst(finding, held) < 0) bestByTarget.set(finding.target.requirementId, finding);
        }
    }
    const all = [...bestByTarget.values()].sort(strongestFirst);
    const findingsTruncated = all.length > TRACEABILITY_FINDING_CAP;
    const kept = findingsTruncated ? all.slice(0, TRACEABILITY_FINDING_CAP) : all;

    const controls = await runInTenantContext(ctx, (db) =>
        controlsOnTargets(
            db,
            ctx,
            kept.map((f) => ({
                id: f.target.requirementId,
                code: f.target.requirementCode,
                frameworkKey: f.target.frameworkKey,
            })),
        ),
    );

    const frameworkCounts = new Map<string, { key: string; name: string; findings: number }>();
    for (const f of kept) {
        const entry = frameworkCounts.get(f.target.frameworkKey) ?? {
            key: f.target.frameworkKey,
            name: f.target.frameworkName,
            findings: 0,
        };
        entry.findings++;
        frameworkCounts.set(f.target.frameworkKey, entry);
    }

    const truncatedBy: MappingReportCut[] = [
        ...(findingsTruncated ? (['FINDINGS'] as const) : []),
        ...(global.reports.some((r) => r.edgesTruncated === true) ? (['MAPPING_EDGES'] as const) : []),
    ];
    return {
        framework: { key: global.fw.key, name: global.fw.name },
        requirement: { code: global.requirement.code, title: global.requirement.title },
        findings: kept.map((f) => ({
            frameworkKey: f.target.frameworkKey,
            frameworkName: f.target.frameworkName,
            requirementCode: f.target.requirementCode,
            requirementTitle: f.target.requirementTitle,
            strength: f.mappingStrength,
            confidence: f.confidence,
            isDirect: f.isDirect,
            depth: f.depth,
            controls: controls.get(f.target.requirementId) ?? [],
        })),
        frameworks: [...frameworkCounts.values()].sort(
            (a, b) => b.findings - a.findings || a.key.localeCompare(b.key),
        ),
        maxDepth: MAPPING_WALK_MAX_DEPTH,
        depthLimited: global.reports.some((r) => r.depthLimited === true),
        truncated: truncatedBy.length > 0,
        truncatedBy,
    };
}

// ─── Compare with… ───────────────────────────────────────────────────────────

/**
 * What `againstKey` adds to this framework: each of its requirements, and
 * whether a mapping from this framework's requirements reaches it — from
 * either representation of them, reported under this framework's own codes.
 *
 * Refuses a framework compared with itself, or with its own other
 * representation (400): both sides would be one obligation set.
 */
export async function compareFrameworks(
    ctx: RequestContext,
    frameworkKey: string,
    againstKey: string,
): Promise<FrameworkComparisonView> {
    assertCanViewFrameworks(ctx);

    const global = await runInGlobalContext(async (db) => {
        const [fw, against] = await Promise.all([
            db.framework.findFirst({ where: { key: frameworkKey }, select: { id: true, key: true, name: true, sourceUrn: true } }),
            db.framework.findFirst({ where: { key: againstKey }, select: { id: true, key: true, name: true, sourceUrn: true } }),
        ]);
        if (!fw || !against) throw notFound('Framework not found');
        if (frameworkFamilyId(fw) === frameworkFamilyId(against)) {
            throw badRequest('Choose a different framework to compare with.', { reason: 'SAME_FRAMEWORK' });
        }
        const totalAgainst = await db.frameworkRequirement.count({
            where: { frameworkId: against.id, deprecatedAt: null },
        });
        const result = await performGapAnalysis(
            {
                sourceFrameworkKey: fw.key,
                targetFrameworkKey: against.key,
                maxDepth: MAPPING_WALK_MAX_DEPTH,
                limit: COMPARISON_REQUIREMENT_CAP,
            },
            db,
        );
        return { fw, against, totalAgainst, result };
    });

    const { fw, against, totalAgainst, result } = global;
    const truncatedBy: MappingReportCut[] = [
        ...(totalAgainst > COMPARISON_REQUIREMENT_CAP ? (['REQUIREMENTS'] as const) : []),
        ...(result?.edgesTruncated === true ? (['MAPPING_EDGES'] as const) : []),
    ];
    const base = {
        framework: { key: fw.key, name: fw.name },
        against: { key: against.key, name: against.name },
        maxDepth: MAPPING_WALK_MAX_DEPTH,
        truncated: truncatedBy.length > 0,
        truncatedBy,
    };

    // `performGapAnalysis` answers null when either side has no requirements:
    // nothing to compare, which is not "everything covered".
    if (!result) {
        return {
            ...base,
            total: 0,
            summary: { covered: 0, partiallyCovered: 0, reviewNeeded: 0, notCovered: 0 },
            entries: [],
            depthLimited: false,
        };
    }

    const implementations: TenantControlImplementation[] = [];
    const controls = await runInTenantContext(ctx, (db) =>
        controlsOnTargets(
            db,
            ctx,
            result.entries.map((e) => ({
                id: e.targetRequirement.requirementId,
                code: e.targetRequirement.requirementCode,
                frameworkKey: e.targetRequirement.frameworkKey,
            })),
        ),
    );
    for (const [requirementId, list] of controls) {
        for (const c of list) {
            implementations.push({
                controlId: c.id,
                // The overlay's type has no null; '' is read back as "no code".
                controlCode: c.code ?? '',
                controlName: c.name,
                controlStatus: c.status,
                requirementId,
            });
        }
    }
    const enriched = enrichWithTenantImplementations(result, implementations);

    return {
        ...base,
        total: result.summary.totalTargetRequirements,
        summary: {
            covered: result.summary.covered,
            partiallyCovered: result.summary.partiallyCovered,
            reviewNeeded: result.summary.reviewNeeded,
            notCovered: result.summary.notCovered,
        },
        entries: enriched.entries.map((e) => ({
            code: e.targetRequirement.requirementCode,
            title: e.targetRequirement.requirementTitle,
            status: e.status,
            bestSource: e.bestSource
                ? {
                      code: e.bestSource.requirementCode,
                      strength: e.bestSource.strength,
                      isDirect: e.bestSource.isDirect,
                      depth: e.bestSource.depth,
                  }
                : null,
            controls: e.implementingControls.map((c) => ({
                id: c.controlId,
                // `controlCode` is '' for a control with no code (see above).
                code: c.controlCode || null,
                name: c.controlName,
                status: c.controlStatus,
            })),
        })),
        depthLimited: result.depthLimited === true,
    };
}
