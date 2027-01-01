/**
 * Evidence-gap projection — a read-only, FORWARD look at last-support loss.
 *
 * For one tenant and a horizon of N days it answers: which controls hold at
 * least one coverage-qualifying evidence item NOW and none at NOW + N, which
 * rest then only on items past their review date, and which requirements do
 * those controls reach? It is the F1′ experiment of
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
 * WHY FORWARD ONLY. These reads are of the live rows, where evidence↔control
 * links are hard-deleted and mapping strength is overwritten in place: a past
 * date is `CoverageHistoryEvent`'s to answer, never theirs. Here only "now" and
 * a FUTURE instant are faithful, and the future instant is faithful
 * only because what changes evidence on its own is known. The coverage
 * predicate reads `expiredAt` against a supplied instant, and TWO scheduled
 * sweeps take an item out of it:
 *
 *   - retention (`jobs/retention.ts`) archives a non-deleted item once
 *     `retentionUntil < now`;
 *   - stale review (`usecases/evidence-stale-review-sweep.ts`) moves an
 *     APPROVED item to NEEDS_REVIEW once `nextReviewDate < now`.
 *
 * They are projected apart, as two classes (owner decision, 2026-12-24), since
 * they ask for different things. A LOSS is a control none of whose items
 * qualifies at the horizon B, where an item qualifies exactly when
 *
 *     isCoverageQualifyingEvidence(item, B)          — the ONE predicate, at B
 *     AND NOT (retentionUntil != null AND retentionUntil < B)   — retention
 *
 * A control is REVIEW DUE when it is no loss, but every item that would carry
 * it to B falls due for review before then. It keeps current evidence if a scan
 * runs again or somebody adds another item. REVIEWING THE SAME ITEM IS NOT A
 * REMEDY, and no text may offer it: APPROVED evidence cannot be submitted, and
 * an approval after the sweep leaves `nextReviewDate` in the past, so the next
 * day's sweep takes the item out again (`usecases/evidence.ts`). Evidence a scan
 * refreshes always says "last run plus 30 days", so counting these as losses
 * would report every control a healthy scan supports.
 *
 * Both comparisons are strict: a date equal to B has not been swept at B.
 * Nothing else is projected: no new evidence, no approvals. The projection
 * assumes both sweeps run; it predicts what they and the readiness report will
 * say, and the integration test holds it to exactly that by running all three.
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
 * requirement → mapped requirement for the controls of both classes, over one
 * mapping read whose temporal window is evaluated at NOW and shared by both
 * instants. A link marked not applicable carries nothing on, so a control out
 * of scope for a framework reaches none of its requirements (owner decision,
 * 2026-12-24). NIS2's two representations both count, at either end of a mapping,
 * as they do in inherited coverage (`services/paired-requirement-reach.ts`): a
 * control on an article starts the mappings of the library row above it, and a
 * mapping landing on that row also reaches each article under it. The strength a
 * route names is composed with the part-of step where there is one.
 *
 * WHICH MAPPING IS NAMED. When several live mappings bring a control to one
 * requirement, the route names the STRONGEST, then the lowest id, as the
 * inherited-coverage loader keeps the strongest. `reach` itself keeps the first
 * edge by id, which could name a RELATED mapping beside an EQUAL one.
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
import { MAPPING_STRENGTH_RANK, type MappingStrengthValue } from '../domain/requirement-mapping.types';
import {
    EvidenceGapRepository,
    type CatalogueRow,
    type ControlRequirementEdgeRow,
    type EvidenceControlEdgeRow,
    type MappingEdgeRow,
    type QualifyingEvidenceRow,
} from '../repositories/EvidenceGapRepository';
import { MAPPING_EDGE_CAP } from './inherited-requirement-coverage';
import { landingStrength, startingStrength, withArticles, withLibraryRow } from './paired-requirement-reach';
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

/** One evidence item that supports a control now and does not, or may not, at the horizon. */
export interface ExpiringSupport {
    readonly evidenceId: string;
    /** The EvidenceControlLink row that ties it to the control. */
    readonly linkId: string;
    readonly retentionUntil: string | null;
    readonly expiredAt: string | null;
    readonly nextReviewDate: string | null;
    /**
     * What takes it out for good by the horizon: retention archives it or its
     * expiry stamp passes, whichever comes first. REVIEW_DUE only when neither
     * happens, because a scan does not bring back an item that is archived.
     */
    readonly cause: 'RETENTION_SWEEP' | 'EXPIRY' | 'REVIEW_DUE';
    /**
     * Its review date passes before `cause` takes effect, so unless a scan
     * refreshes it, it stops counting then. The lists are ordered by that
     * earlier date, so a reader is shown both.
     */
    readonly reviewFirst: boolean;
}

export interface ControlGap {
    readonly controlId: string;
    readonly code: string | null;
    readonly name: string;
    /** Qualifying evidence items now (each of them stops qualifying by the horizon, or is due for review by then). */
    readonly supportNow: number;
    /** When the last of them stops counting, so the control holds none from then on. */
    readonly lapsesAt: string;
    /** The witness: every item that supports the control now, the first to lapse first, and why each lapses. */
    readonly evidence: readonly ExpiringSupport[];
}

export interface RequirementWitness {
    readonly controlId: string;
    /** The ControlRequirementLink row from the control. */
    readonly linkId: string;
    /** The requirement row the control is linked to. */
    readonly linkedRequirementId: string;
    /** Present on an inherited route: the mapping edge, and what it says of this requirement. */
    readonly mapping?: { readonly id: string; readonly strength: MappingStrengthValue };
}

/** How ONE control reaches a requirement: its own link, or else a mapping. */
export interface RequirementRoute extends RequirementWitness {
    readonly via: 'DIRECT' | 'INHERITED';
}

export interface RequirementImpact {
    readonly requirementId: string;
    readonly frameworkKey: string;
    readonly code: string;
    /** DIRECT when a control of this class is linked to it; else INHERITED through a mapping. */
    readonly via: 'DIRECT' | 'INHERITED';
    /** Controls of this class that reach it (directly or inherited), sorted. */
    readonly controlIds: readonly string[];
    /** One deterministic path: DIRECT when one exists, else the strongest mapping's. */
    readonly witness: RequirementWitness;
    /** One route for each of `controlIds`, in that order. */
    readonly routes: readonly RequirementRoute[];
}

/** One class of controls, and the requirements they reach. */
export interface EvidenceGapClass {
    /** The control that runs out first comes first, then by code, then by id. */
    readonly controls: readonly ControlGap[];
    readonly requirements: readonly RequirementImpact[];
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
          /** The losses. */
          readonly controls: readonly ControlGap[];
          readonly requirements: readonly RequirementImpact[];
          /** Controls that keep evidence only if it is reviewed or refreshed by the horizon. */
          readonly reviewDue: EvidenceGapClass;
          /** Controls in neither class: they hold evidence at the horizon that no sweep will have touched. */
          readonly keptControlIds: readonly string[];
          readonly counts: {
              /** Controls with at least one qualifying item now. */
              readonly supportedNow: number;
              /** Of those, controls that are no loss; the review-due ones are among them. */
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

/** Whether the stale-review sweep will have moved this item out of coverage by `horizon`. */
export function fallsDueForReview(item: QualifyingEvidenceRow, horizon: Date): boolean {
    return item.nextReviewDate != null && item.nextReviewDate.getTime() < horizon.getTime();
}

/**
 * Why an item that supports a control now stops doing so by `horizon`, and
 * when: `at` is the first of its dates to pass, whichever sweep acts on it, and
 * `cause` and `reviewFirst` name every date up to the one that ends it. `at` is
 * `horizon` for an item none of them touches, which no control of either class
 * rests on.
 */
function lapseOf(
    item: QualifyingEvidenceRow,
    horizon: Date,
): Pick<ExpiringSupport, 'cause' | 'reviewFirst'> & { readonly at: number } {
    const end = horizon.getTime();
    const passes = (date: Date | null, inTime: boolean) => (date && inTime ? date.getTime() : Infinity);
    const archived = passes(item.retentionUntil, item.retentionUntil != null && item.retentionUntil.getTime() < end);
    const expired = passes(item.expiredAt, item.expiredAt != null && item.expiredAt.getTime() <= end);
    const review = passes(item.nextReviewDate, fallsDueForReview(item, horizon));
    const gone = Math.min(archived, expired);
    return {
        cause: gone === Infinity ? 'REVIEW_DUE' : archived <= expired ? 'RETENTION_SWEEP' : 'EXPIRY',
        reviewFirst: gone !== Infinity && review < gone,
        at: Math.min(end, gone, review),
    };
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** One mapping between the two requirements a route joins, and what it says between THEM. */
type MappedEdge = ReachEdge & { readonly strength: MappingStrengthValue };

function linkWitness(link: ControlRequirementEdgeRow, edge?: MappedEdge): RequirementWitness {
    const base = { controlId: link.controlId, linkId: link.id, linkedRequirementId: link.requirementId };
    return edge ? { ...base, mapping: { id: edge.id, strength: edge.strength } } : base;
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
        const keptAtHorizon = evidenceRead.rows.filter((e) => qualifiesAtHorizon(e, now, horizon));
        const sourcesAtHorizon = keptAtHorizon.map((e) => e.id);
        const sourcesWithoutReview = keptAtHorizon.filter((e) => !fallsDueForReview(e, horizon)).map((e) => e.id);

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

        // A subset of the frontier already read, so this issues no read and cannot be cut.
        const withoutReview = await reach(sourcesWithoutReview, [evidenceLayer], caps.evidenceLinks);

        const supportedAtHorizon = atHorizon.status === 'REACHED' ? atHorizon.reached : new Map();
        const supportedWithoutReview = withoutReview.status === 'REACHED' ? withoutReview.reached : new Map();
        const losing = [...atNow.reached.keys()].filter((controlId) => !supportedAtHorizon.has(controlId));
        const dueForReview = [...supportedAtHorizon.keys()].filter((id) => !supportedWithoutReview.has(id));
        const keptControlIds = [...supportedWithoutReview.keys()].sort();

        // The witness for each of those controls: every link that supported it now.
        const supportByControl = new Map<string, EvidenceControlEdgeRow[]>();
        for (const row of linkRowById.values()) {
            if (!evidenceById.has(row.evidenceId)) continue;
            const bucket = supportByControl.get(row.controlId);
            if (bucket) bucket.push(row);
            else supportByControl.set(row.controlId, [row]);
        }
        const controlGap = (controlId: string): ControlGap => {
            const lapse = (row: EvidenceControlEdgeRow) => lapseOf(evidenceById.get(row.evidenceId)!, horizon).at;
            const rows = (supportByControl.get(controlId) ?? [])
                .slice()
                .sort((a, b) => lapse(a) - lapse(b) || compareText(a.evidenceId, b.evidenceId));
            return {
                controlId,
                code: rows[0]?.control.code ?? null,
                name: rows[0]?.control.name ?? '',
                supportNow: atNow.reached.get(controlId)!.support,
                lapsesAt: new Date(Math.max(...rows.map(lapse))).toISOString(),
                evidence: rows.map((r) => {
                    const item = evidenceById.get(r.evidenceId)!;
                    const { cause, reviewFirst } = lapseOf(item, horizon);
                    return {
                        evidenceId: r.evidenceId,
                        linkId: r.id,
                        retentionUntil: item.retentionUntil?.toISOString() ?? null,
                        expiredAt: item.expiredAt?.toISOString() ?? null,
                        nextReviewDate: item.nextReviewDate?.toISOString() ?? null,
                        cause,
                        reviewFirst,
                    };
                }),
            };
        };
        // Soonest first: an item lapsing tomorrow is not listed below one lapsing in a month.
        const controlGaps = (ids: readonly string[]): ControlGap[] =>
            ids
                .map(controlGap)
                .sort(
                    (a, b) =>
                        compareText(a.lapsesAt, b.lapsesAt) ||
                        (a.code ?? a.name).localeCompare(b.code ?? b.name) ||
                        compareText(a.controlId, b.controlId),
                );

        const counts = {
            supportedNow: atNow.reached.size,
            supportedAtHorizon: supportedAtHorizon.size,
            qualifyingEvidenceNow: sourcesNow.length,
        };
        const affected = [...losing, ...dueForReview];
        if (affected.length === 0) {
            return {
                ...base,
                reads,
                status: 'COMPLETE',
                truncated: false,
                controls: [],
                requirements: [],
                reviewDue: { controls: [], requirements: [] },
                keptControlIds,
                counts,
            };
        }

        // ── 3. Both classes → requirements, directly and through ONE mapping read ──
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
        const mappingEdgesBuilt: MappedEdge[] = [];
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

                const obligationOf = (row: { frameworkId: string; code: string }) => {
                    const fw = catalogueById.get(row.frameworkId);
                    if (!fw) return null;
                    const family = frameworkFamilyId(fw);
                    return { family, code: canonicalRequirementCode(family, row.code) };
                };
                const keyOf = (family: string, code: string) => `${family}::${code}`;
                const frameworksOf = (families: ReadonlySet<string>) =>
                    catalogue.filter((f) => families.has(frameworkFamilyId(f))).map((f) => f.id).sort();
                const readRows = async (families: ReadonlySet<string>, codes: ReadonlySet<string>) => {
                    reads++;
                    const read = capped(
                        await EvidenceGapRepository.listRequirementsByCodes(
                            db, ctx, frameworksOf(families), [...codes].sort(), caps.familyRequirements + 1,
                        ),
                        caps.familyRequirements,
                    );
                    if (read.truncated) truncatedReads.add('familyRequirements');
                    return read;
                };

                // Under each obligation whose mappings it starts: its own and,
                // for an article, the library row it stands under.
                const frontierByKey = new Map<string, { id: string; part: boolean }[]>();
                const wantedFamilies = new Set<string>();
                const spellings = new Set<string>();
                for (const requirementId of frontier) {
                    const info = requirementInfo.get(requirementId);
                    if (!info) continue;
                    const obligation = obligationOf(info);
                    if (!obligation) continue;
                    const { family, code } = obligation;
                    wantedFamilies.add(family);
                    for (const s of requirementCodeSpellings(family, info.code)) spellings.add(s);
                    for (const over of withLibraryRow(family, code)) {
                        spellings.add(over.code);
                        const key = keyOf(family, over.code);
                        frontierByKey.set(key, [...(frontierByKey.get(key) ?? []), { id: requirementId, part: over.part }]);
                    }
                }

                const siblingRead = await readRows(wantedFamilies, spellings);
                const keyBySibling = new Map<string, string>();
                for (const row of siblingRead.rows) {
                    const obligation = obligationOf(row);
                    const key = obligation && keyOf(obligation.family, obligation.code);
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

                // The articles under the library rows mappings land on. Read only
                // when there are any, so nobody else pays for it.
                const articleFamilies = new Set<string>();
                const articleCodes = new Set<string>();
                const articlesUnder = (m: MappingEdgeRow) => {
                    const landed = obligationOf(m.targetRequirement);
                    if (!landed) return [];
                    return withArticles(landed.family, landed.code)
                        .filter((a) => a.code !== landed.code)
                        .map((a) => ({ ...a, family: landed.family }));
                };
                for (const article of mappingRows.flatMap(articlesUnder)) {
                    articleFamilies.add(article.family);
                    articleCodes.add(article.code);
                }
                const articleRead = articleCodes.size > 0 ? await readRows(articleFamilies, articleCodes) : null;
                const articleRows = new Map<string, string[]>();
                for (const row of articleRead?.rows ?? []) {
                    const { family, code } = obligationOf(row)!;
                    const key = keyOf(family, code);
                    articleRows.set(key, [...(articleRows.get(key) ?? []), row.id]);
                    requirementInfo.set(row.id, row);
                }

                const edges: MappedEdge[] = [];
                for (const m of mappingRows) {
                    requirementInfo.set(m.targetRequirementId, m.targetRequirement);
                    const key = keyBySibling.get(m.sourceRequirementId);
                    if (!key) continue;
                    const landings = [
                        { id: m.targetRequirementId, part: false },
                        ...articlesUnder(m).flatMap(({ family, code, part }) =>
                            (articleRows.get(keyOf(family, code)) ?? []).map((id) => ({ id, part }))),
                    ];
                    for (const from of frontierByKey.get(key) ?? []) {
                        for (const to of landings) {
                            const strength = startingStrength(
                                landingStrength(m.strength as MappingStrengthValue, to.part), from.part,
                            );
                            edges.push({ id: m.id, from: from.id, to: to.id, strength });
                        }
                    }
                }
                mappingEdgesBuilt.push(...edges);
                // A cut in the mapping ROWS is a cut even when the edges built
                // from them happen to fit under the cap.
                mappingRowsCut = mappingRows.length >= limit;
                return {
                    edges,
                    truncated: catalogueRead.truncated || siblingRead.truncated || (articleRead?.truncated ?? false) || mappingRowsCut,
                };
            },
        };

        const direct = await reach(affected, [requirementLayer], caps.requirementLinks);
        const inherited = await reach(affected, [requirementLayer, mappingLayer], caps.requirementLinks);
        if (direct.status !== 'REACHED' || inherited.status !== 'REACHED') {
            // Unreachable: `affected` is non-empty. Fail closed rather than claim.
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

        // Each class on its own, from the edges just read. Routes are added best
        // first: a control's own link before any mapping, then the strongest
        // mapping, then by edge id, so the first route IS the witness.
        const frameworkKeyById = new Map(catalogue.map((f) => [f.id, f.key]));
        const linksInOrder = [...requirementLinkById.values()].sort((a, b) => compareText(a.id, b.id));
        const mappingEdgesInOrder = [...mappingEdgesBuilt].sort(
            (a, b) => MAPPING_STRENGTH_RANK[b.strength] - MAPPING_STRENGTH_RANK[a.strength] || compareText(a.id, b.id) || compareText(a.from, b.from),
        );
        const requirementsOf = (population: readonly string[]): RequirementImpact[] => {
            const members = new Set(population);
            const routes = new Map<string, Map<string, RequirementRoute>>();
            const addRoute = (requirementId: string, route: RequirementRoute) => {
                const held = routes.get(requirementId) ?? new Map<string, RequirementRoute>();
                if (!held.has(route.controlId)) held.set(route.controlId, route);
                routes.set(requirementId, held);
            };

            const linksByRequirement = new Map<string, ControlRequirementEdgeRow[]>();
            for (const row of linksInOrder) {
                if (!members.has(row.controlId)) continue;
                const bucket = linksByRequirement.get(row.requirementId);
                if (bucket) bucket.push(row);
                else linksByRequirement.set(row.requirementId, [row]);
                addRoute(row.requirementId, { via: 'DIRECT', ...linkWitness(row) });
            }
            for (const edge of mappingEdgesInOrder) {
                for (const row of linksByRequirement.get(edge.from) ?? []) {
                    addRoute(edge.to, { via: 'INHERITED', ...linkWitness(row, edge) });
                }
            }

            return [...routes.entries()]
                .map(([requirementId, held]): RequirementImpact => {
                    const info = requirementInfo.get(requirementId)!;
                    const [{ via, ...witness }] = [...held.values()];
                    return {
                        requirementId,
                        frameworkKey: frameworkKeyById.get(info.frameworkId) ?? info.frameworkId,
                        code: info.code,
                        via,
                        controlIds: [...held.keys()].sort(),
                        witness,
                        routes: [...held.values()].sort((a, b) => compareText(a.controlId, b.controlId)),
                    };
                })
                .sort(
                    (a, b) =>
                        a.frameworkKey.localeCompare(b.frameworkKey) ||
                        a.code.localeCompare(b.code) ||
                        a.requirementId.localeCompare(b.requirementId),
                );
        };

        return {
            ...base,
            reads,
            status: 'COMPLETE',
            truncated: false,
            controls: controlGaps(losing),
            requirements: requirementsOf(losing),
            reviewDue: { controls: controlGaps(dueForReview), requirements: requirementsOf(dueForReview) },
            keptControlIds,
            counts,
        };
    });
}
