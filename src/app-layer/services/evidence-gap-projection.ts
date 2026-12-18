/**
 * Evidence-gap projection — a read-only, FORWARD look at last-support loss.
 *
 * For one tenant and a horizon of N days it answers: which controls hold at
 * least one coverage-qualifying evidence item NOW and none at NOW + N, and
 * which requirements do those controls reach? It is the F1′ experiment of
 * `docs/reasoning/ROADMAP.md`; the review that shaped it is
 * `docs/reasoning/REVIEW.md` (section "Inflect").
 *
 * IT IS NOT COVERAGE. Requirement coverage in this product is link existence
 * (`usecases/framework/inherited-coverage.ts`, `usecases/framework/coverage.ts`)
 * and has no evidence term. Nothing here feeds a coverage status, a
 * percentage, a readiness score or any other coverage surface. Its one reader
 * is the F2 evidence-gap panel (`usecases/framework/evidence-gaps.ts`): the
 * owner stated "evidence gap" as an advisory policy beside coverage on
 * 2026-12-18, shown to admins only, behind a per-tenant switch that is off by
 * default.
 *
 * WHY FORWARD ONLY. A past state cannot be reconstructed: evidence↔control
 * links are hard-deleted and mapping strength is overwritten in place. Only
 * "now" and a FUTURE instant are faithful, and the future instant is faithful
 * only because the one thing that changes evidence over time is known: the
 * retention sweep (`jobs/retention.ts`) archives a non-deleted item once
 * `retentionUntil < now`, and the coverage predicate already reads `expiredAt`
 * against a supplied instant. So an item qualifies at the horizon B exactly
 * when
 *
 *     isCoverageQualifyingEvidence(item, B)          — the ONE predicate, at B
 *     AND NOT (retentionUntil != null AND retentionUntil < B)   — the sweep's rule
 *
 * An item whose `retentionUntil` equals B is NOT swept at B (the sweep's
 * comparison is strict), so it still qualifies there. Nothing else is
 * projected: no new evidence, no approval changes, no review dates. The
 * projection assumes the sweep runs; it predicts what the sweep and the
 * readiness report will say, and the integration test holds it to exactly
 * that by running both.
 *
 * COMPLETENESS. Every read is bounded, ordered and read one past its cap. When
 * ANY read was cut the result is `INCOMPLETE`: it names the reads and claims
 * NO loss, because a cut "now" read under-counts support and would invent
 * losses, and a cut requirement read would present a partial impact list as a
 * whole one. A tenant with no qualifying evidence at all is `NOT_ASSESSED`,
 * never "no gaps".
 *
 * The joins are `reach` (`services/reach.ts`): evidence → control twice (once
 * per instant, over ONE read), then control → requirement and control →
 * requirement → mapped requirement for the controls that lose support, over
 * one mapping read whose temporal window is evaluated at NOW and shared by
 * both instants.
 */
import { runInTenantContext } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { isCoverageQualifyingEvidence } from '@/lib/compliance/coverage-evidence';
import { assertCanReadEvidence } from '../policies/evidence.policies';
import { assertCanViewFrameworks } from '../policies/framework.policies';
import {
    canonicalRequirementCode,
    frameworkFamilyId,
    requirementCodeSpellings,
} from '../domain/framework-representation';
import type { MappingStrengthValue } from '../domain/requirement-mapping.types';
import {
    EvidenceGapRepository,
    type CatalogueRow,
    type ControlRequirementEdgeRow,
    type EvidenceControlEdgeRow,
    type MappingEdgeRow,
    type QualifyingEvidenceRow,
} from '../repositories/EvidenceGapRepository';
import { MAPPING_EDGE_CAP } from './inherited-requirement-coverage';
import { memoisedLayerRead, reach, type ReachEdge, type ReachLayer } from './reach';
import type { RequestContext } from '../types';

const DAY_MS = 86_400_000;

/** Largest horizon accepted, in days. Ten years is past any retention policy in use. */
export const EVIDENCE_GAP_MAX_HORIZON_DAYS = 3650;

/**
 * Production read caps. A test may pass smaller ones through `caps`; these
 * values are not changed by any caller. `mappingEdges` is the inherited
 * loader's own cap, so the two surfaces bound the same table alike.
 */
export const EVIDENCE_GAP_READ_CAPS = {
    evidence: 5000,
    evidenceLinks: 10_000,
    requirementLinks: 10_000,
    catalogue: 500,
    familyRequirements: 10_000,
    mappingEdges: MAPPING_EDGE_CAP,
} as const;

export type EvidenceGapReadName = keyof typeof EVIDENCE_GAP_READ_CAPS;

export interface ProjectEvidenceGapsOptions {
    readonly horizonDays: number;
    /** The instant "now". Defaults to the current time. */
    readonly now?: Date;
    /** Smaller caps, for tests. Production callers pass nothing. */
    readonly caps?: Partial<Record<EvidenceGapReadName, number>>;
}

/** One evidence item that supports a control now and not at the horizon. */
export interface ExpiringSupport {
    readonly evidenceId: string;
    /** The EvidenceControlLink row that ties it to the control. */
    readonly linkId: string;
    readonly retentionUntil: string | null;
    readonly expiredAt: string | null;
    /** Why it stops qualifying: the sweep archives it, or its expiry stamp passes. */
    readonly cause: 'RETENTION_SWEEP' | 'EXPIRY';
}

export interface ControlGap {
    readonly controlId: string;
    readonly code: string | null;
    readonly name: string;
    /** Qualifying evidence items now (all of them stop qualifying by the horizon). */
    readonly supportNow: number;
    /** The witness: every item that supports the control now, and why each lapses. */
    readonly evidence: readonly ExpiringSupport[];
}

export interface RequirementWitness {
    readonly controlId: string;
    /** The ControlRequirementLink row from the control. */
    readonly linkId: string;
    /** The requirement row the control is linked to. */
    readonly linkedRequirementId: string;
    /** Present on an inherited route: the mapping edge and its strength. */
    readonly mapping?: { readonly id: string; readonly strength: MappingStrengthValue };
}

export interface RequirementImpact {
    readonly requirementId: string;
    readonly frameworkKey: string;
    readonly code: string;
    /** DIRECT when a losing control is linked to it; else INHERITED through a mapping. */
    readonly via: 'DIRECT' | 'INHERITED';
    /** Losing controls that reach it (directly or inherited), sorted. */
    readonly controlIds: readonly string[];
    /** One deterministic path: DIRECT when one exists, else the first inherited one. */
    readonly witness: RequirementWitness;
}

interface ProjectionBase {
    readonly now: string;
    readonly horizon: string;
    readonly horizonDays: number;
    /** Database reads issued. Counted, never timed. */
    readonly reads: number;
}

export type EvidenceGapProjection =
    | (ProjectionBase & {
          readonly status: 'NOT_ASSESSED';
          readonly reason: 'NO_QUALIFYING_EVIDENCE';
          readonly truncated: false;
      })
    | (ProjectionBase & {
          readonly status: 'INCOMPLETE';
          readonly truncated: true;
          readonly truncatedReads: readonly EvidenceGapReadName[];
          readonly controls: readonly [];
          readonly requirements: readonly [];
      })
    | (ProjectionBase & {
          readonly status: 'COMPLETE';
          readonly truncated: false;
          readonly controls: readonly ControlGap[];
          readonly requirements: readonly RequirementImpact[];
          readonly counts: {
              /** Controls with at least one qualifying item now. */
              readonly supportedNow: number;
              /** Of those, controls still supported at the horizon. */
              readonly supportedAtHorizon: number;
              /** Qualifying evidence items now. */
              readonly qualifyingEvidenceNow: number;
          };
      });

/**
 * Whether an item that qualifies at `now` still qualifies at `horizon`, given
 * the retention sweep runs in between. See the module header for why the
 * retention comparison is strict.
 */
export function qualifiesAtHorizon(item: QualifyingEvidenceRow, now: Date, horizon: Date): boolean {
    if (!isCoverageQualifyingEvidence(item, now)) return false;
    if (!isCoverageQualifyingEvidence(item, horizon)) return false;
    if (item.retentionUntil != null && item.retentionUntil.getTime() < horizon.getTime()) return false;
    return true;
}

function lapseCause(item: QualifyingEvidenceRow, horizon: Date): ExpiringSupport['cause'] {
    if (item.retentionUntil != null && item.retentionUntil.getTime() < horizon.getTime()) return 'RETENTION_SWEEP';
    return 'EXPIRY';
}

function capped<T>(rows: readonly T[], cap: number): { rows: readonly T[]; truncated: boolean } {
    return rows.length > cap ? { rows: rows.slice(0, cap), truncated: true } : { rows, truncated: false };
}

export async function projectEvidenceGaps(
    ctx: RequestContext,
    options: ProjectEvidenceGapsOptions,
): Promise<EvidenceGapProjection> {
    assertCanReadEvidence(ctx);
    assertCanViewFrameworks(ctx);

    const { horizonDays } = options;
    if (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > EVIDENCE_GAP_MAX_HORIZON_DAYS) {
        throw badRequest(`horizonDays must be an integer from 1 to ${EVIDENCE_GAP_MAX_HORIZON_DAYS}`);
    }
    const caps = { ...EVIDENCE_GAP_READ_CAPS, ...(options.caps ?? {}) };
    const now = options.now ?? new Date();
    const horizon = new Date(now.getTime() + horizonDays * DAY_MS);
    const base = { now: now.toISOString(), horizon: horizon.toISOString(), horizonDays };

    return runInTenantContext(ctx, async (db) => {
        let reads = 0;
        const truncatedReads = new Set<EvidenceGapReadName>();
        const incomplete = (): EvidenceGapProjection => ({
            ...base,
            reads,
            status: 'INCOMPLETE',
            truncated: true,
            truncatedReads: (Object.keys(EVIDENCE_GAP_READ_CAPS) as EvidenceGapReadName[]).filter((r) =>
                truncatedReads.has(r),
            ),
            controls: [],
            requirements: [],
        });

        // ── 1. Evidence qualifying now ──
        reads++;
        const evidenceRead = capped(
            await EvidenceGapRepository.listQualifyingEvidence(db, ctx, now, caps.evidence + 1),
            caps.evidence,
        );
        if (evidenceRead.truncated) truncatedReads.add('evidence');
        const evidenceById = new Map(evidenceRead.rows.map((e) => [e.id, e]));
        const sourcesNow = evidenceRead.rows.filter((e) => isCoverageQualifyingEvidence(e, now)).map((e) => e.id);
        const sourcesAtHorizon = evidenceRead.rows
            .filter((e) => qualifiesAtHorizon(e, now, horizon))
            .map((e) => e.id);

        // ── 2. Evidence → control, once per instant over ONE read ──
        const linkRowById = new Map<string, EvidenceControlEdgeRow>();
        const linkRead = memoisedLayerRead(async (frontier, limit) => {
            reads++;
            const rows = await EvidenceGapRepository.listControlEdges(db, ctx, frontier, limit);
            for (const r of rows) linkRowById.set(r.id, r);
            return rows.map((r): ReachEdge => ({ id: r.id, from: r.evidenceId, to: r.controlId }));
        });
        const evidenceLayer: ReachLayer = { name: 'evidenceLinks', read: linkRead, cap: caps.evidenceLinks };

        const atNow = await reach(sourcesNow, [evidenceLayer], caps.evidenceLinks);
        if (atNow.status === 'EMPTY_POPULATION') {
            if (truncatedReads.size > 0) return incomplete();
            return { ...base, reads, status: 'NOT_ASSESSED', reason: 'NO_QUALIFYING_EVIDENCE', truncated: false };
        }
        const atHorizon = await reach(sourcesAtHorizon, [evidenceLayer], caps.evidenceLinks);
        if (atNow.truncated || (atHorizon.status === 'REACHED' && atHorizon.truncated)) {
            truncatedReads.add('evidenceLinks');
        }
        if (truncatedReads.size > 0) return incomplete();

        const supportedAtHorizon = atHorizon.status === 'REACHED' ? atHorizon.reached : new Map();
        const losing = [...atNow.reached.keys()].filter((controlId) => !supportedAtHorizon.has(controlId)).sort();

        // The witness for each losing control: every link that supported it now.
        const supportByControl = new Map<string, EvidenceControlEdgeRow[]>();
        for (const row of linkRowById.values()) {
            if (!evidenceById.has(row.evidenceId)) continue;
            const bucket = supportByControl.get(row.controlId);
            if (bucket) bucket.push(row);
            else supportByControl.set(row.controlId, [row]);
        }
        const controls: ControlGap[] = losing.map((controlId) => {
            const rows = (supportByControl.get(controlId) ?? []).slice().sort((a, b) =>
                a.evidenceId < b.evidenceId ? -1 : a.evidenceId > b.evidenceId ? 1 : 0,
            );
            return {
                controlId,
                code: rows[0]?.control.code ?? null,
                name: rows[0]?.control.name ?? '',
                supportNow: atNow.reached.get(controlId)!.support,
                evidence: rows.map((r) => {
                    const item = evidenceById.get(r.evidenceId)!;
                    return {
                        evidenceId: r.evidenceId,
                        linkId: r.id,
                        retentionUntil: item.retentionUntil?.toISOString() ?? null,
                        expiredAt: item.expiredAt?.toISOString() ?? null,
                        cause: lapseCause(item, horizon),
                    };
                }),
            };
        });

        const counts = {
            supportedNow: atNow.reached.size,
            supportedAtHorizon: supportedAtHorizon.size,
            qualifyingEvidenceNow: sourcesNow.length,
        };
        if (losing.length === 0) {
            return { ...base, reads, status: 'COMPLETE', truncated: false, controls: [], requirements: [], counts };
        }

        // ── 3. Losing controls → requirements, directly and through ONE mapping read ──
        const requirementLinkById = new Map<string, ControlRequirementEdgeRow>();
        const requirementLinkRead = memoisedLayerRead(async (frontier, limit) => {
            reads++;
            const rows = await EvidenceGapRepository.listRequirementEdges(db, ctx, frontier, limit);
            for (const r of rows) requirementLinkById.set(r.id, r);
            return rows.map((r): ReachEdge => ({ id: r.id, from: r.controlId, to: r.requirementId }));
        });
        const requirementLayer: ReachLayer = {
            name: 'requirementLinks',
            read: requirementLinkRead,
            cap: caps.requirementLinks,
        };

        // Requirement rows we can name: the linked ones, and every mapping target.
        const requirementInfo = new Map<string, { code: string; frameworkId: string }>();
        let catalogue: CatalogueRow[] = [];
        const mappingById = new Map<string, MappingEdgeRow>();
        const mappingEdgesBuilt: ReachEdge[] = [];
        let mappingRowsCut = false;

        const mappingLayer: ReachLayer = {
            name: 'mappingEdges',
            cap: caps.mappingEdges,
            read: async (frontier, limit) => {
                for (const row of requirementLinkById.values()) {
                    requirementInfo.set(row.requirementId, row.requirement);
                }
                // The family expansion the inherited-coverage loader applies to a
                // SOURCE requirement: every row, in every representation and
                // spelling, that means the same obligation.
                reads++;
                const catalogueRead = capped(
                    await EvidenceGapRepository.listCatalogue(db, ctx, caps.catalogue + 1),
                    caps.catalogue,
                );
                if (catalogueRead.truncated) truncatedReads.add('catalogue');
                catalogue = [...catalogueRead.rows];
                const catalogueById = new Map(catalogue.map((f) => [f.id, f]));

                const familyKeyOf = (frameworkId: string, code: string): string | null => {
                    const fw = catalogueById.get(frameworkId);
                    if (!fw) return null;
                    const family = frameworkFamilyId(fw);
                    return `${family}::${canonicalRequirementCode(family, code)}`;
                };

                const frontierByKey = new Map<string, string[]>();
                const wantedFamilies = new Set<string>();
                const spellings = new Set<string>();
                for (const requirementId of frontier) {
                    const info = requirementInfo.get(requirementId);
                    if (!info) continue;
                    const fw = catalogueById.get(info.frameworkId);
                    if (!fw) continue;
                    const family = frameworkFamilyId(fw);
                    wantedFamilies.add(family);
                    for (const s of requirementCodeSpellings(family, info.code)) spellings.add(s);
                    const key = `${family}::${canonicalRequirementCode(family, info.code)}`;
                    const bucket = frontierByKey.get(key);
                    if (bucket) bucket.push(requirementId);
                    else frontierByKey.set(key, [requirementId]);
                }
                const familyFrameworkIds = catalogue
                    .filter((f) => wantedFamilies.has(frameworkFamilyId(f)))
                    .map((f) => f.id)
                    .sort();

                reads++;
                const siblingRead = capped(
                    await EvidenceGapRepository.listRequirementsByCodes(
                        db,
                        ctx,
                        familyFrameworkIds,
                        [...spellings].sort(),
                        caps.familyRequirements + 1,
                    ),
                    caps.familyRequirements,
                );
                if (siblingRead.truncated) truncatedReads.add('familyRequirements');
                const keyBySibling = new Map<string, string>();
                for (const row of siblingRead.rows) {
                    const key = familyKeyOf(row.frameworkId, row.code);
                    if (key && frontierByKey.has(key)) keyBySibling.set(row.id, key);
                }

                reads++;
                const mappingRows = await EvidenceGapRepository.listMappingsFromSources(
                    db,
                    ctx,
                    [...keyBySibling.keys()].sort(),
                    now,
                    limit,
                );
                const edges: ReachEdge[] = [];
                for (const m of mappingRows) {
                    mappingById.set(m.id, m);
                    requirementInfo.set(m.targetRequirementId, m.targetRequirement);
                    const key = keyBySibling.get(m.sourceRequirementId);
                    if (!key) continue;
                    for (const from of frontierByKey.get(key) ?? []) {
                        edges.push({ id: m.id, from, to: m.targetRequirementId });
                    }
                }
                mappingEdgesBuilt.push(...edges);
                // A cut in the mapping ROWS is a cut even when the edges built
                // from them happen to fit under the cap.
                mappingRowsCut = mappingRows.length >= limit;
                return {
                    edges,
                    truncated: catalogueRead.truncated || siblingRead.truncated || mappingRowsCut,
                };
            },
        };

        const direct = await reach(losing, [requirementLayer], caps.requirementLinks);
        const inherited = await reach(losing, [requirementLayer, mappingLayer], caps.requirementLinks);
        if (direct.status !== 'REACHED' || inherited.status !== 'REACHED') {
            // Unreachable: `losing` is non-empty. Fail closed rather than claim.
            throw new Error('evidence-gap projection: empty population after a non-empty loss');
        }
        if (direct.truncated) truncatedReads.add('requirementLinks');
        if (inherited.truncatedLayers.includes('requirementLinks')) truncatedReads.add('requirementLinks');
        if (inherited.truncatedLayers.includes('mappingEdges')) {
            // The layer's own reads flag `catalogue` / `familyRequirements`;
            // a cut in the mapping rows, or more built edges than the cap, is
            // the mapping read's.
            const otherCut = truncatedReads.has('catalogue') || truncatedReads.has('familyRequirements');
            if (mappingRowsCut || !otherCut) truncatedReads.add('mappingEdges');
        }
        if (truncatedReads.size > 0) return incomplete();

        // Every losing control reaching each requirement, and one witness.
        const frameworkKeyById = new Map(catalogue.map((f) => [f.id, f.key]));
        const controlsByLinkedRequirement = new Map<string, Set<string>>();
        for (const row of requirementLinkById.values()) {
            const bucket = controlsByLinkedRequirement.get(row.requirementId) ?? new Set<string>();
            bucket.add(row.controlId);
            controlsByLinkedRequirement.set(row.requirementId, bucket);
        }
        const controlsByInheritedTarget = new Map<string, Set<string>>();
        for (const edge of mappingEdgesBuilt) {
            const bucket = controlsByInheritedTarget.get(edge.to) ?? new Set<string>();
            for (const controlId of controlsByLinkedRequirement.get(edge.from) ?? []) bucket.add(controlId);
            controlsByInheritedTarget.set(edge.to, bucket);
        }

        const impacts = new Map<string, { via: 'DIRECT' | 'INHERITED'; controls: Set<string>; witness: RequirementWitness }>();
        for (const [requirementId, node] of direct.reached) {
            const link = requirementLinkById.get(node.witness.edges[0])!;
            impacts.set(requirementId, {
                via: 'DIRECT',
                controls: new Set([
                    ...(controlsByLinkedRequirement.get(requirementId) ?? []),
                    ...(controlsByInheritedTarget.get(requirementId) ?? []),
                ]),
                witness: { controlId: link.controlId, linkId: link.id, linkedRequirementId: link.requirementId },
            });
        }
        for (const [requirementId, node] of inherited.reached) {
            if (impacts.has(requirementId)) continue;
            const link = requirementLinkById.get(node.witness.edges[0])!;
            const mapping = mappingById.get(node.witness.edges[1])!;
            impacts.set(requirementId, {
                via: 'INHERITED',
                controls: new Set(controlsByInheritedTarget.get(requirementId) ?? []),
                witness: {
                    controlId: link.controlId,
                    linkId: link.id,
                    linkedRequirementId: link.requirementId,
                    mapping: { id: mapping.id, strength: mapping.strength as MappingStrengthValue },
                },
            });
        }

        const requirements: RequirementImpact[] = [...impacts.entries()]
            .map(([requirementId, impact]) => {
                const info = requirementInfo.get(requirementId)!;
                return {
                    requirementId,
                    frameworkKey: frameworkKeyById.get(info.frameworkId) ?? info.frameworkId,
                    code: info.code,
                    via: impact.via,
                    controlIds: [...impact.controls].sort(),
                    witness: impact.witness,
                };
            })
            .sort(
                (a, b) =>
                    a.frameworkKey.localeCompare(b.frameworkKey) ||
                    a.code.localeCompare(b.code) ||
                    a.requirementId.localeCompare(b.requirementId),
            );

        return { ...base, reads, status: 'COMPLETE', truncated: false, controls, requirements, counts };
    });
}
