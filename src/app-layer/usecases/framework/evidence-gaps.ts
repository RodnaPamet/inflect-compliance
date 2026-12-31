/**
 * The framework EVIDENCE-GAP panel (F2 of `docs/reasoning/ROADMAP.md`; owner
 * decisions of 2026-12-18).
 *
 * For one framework, which controls hold current evidence now and none thirty
 * days from now — once the retention sweep has archived what it will archive —
 * and which of this framework's requirements those controls reach, directly or
 * through a curated mapping. Every row carries its witness.
 *
 * WHAT IT IS NOT. It is labelled "evidence gap", never coverage, and it changes
 * no coverage figure: the computation is `projectEvidenceGaps`
 * (`services/evidence-gap-projection.ts`), which writes nothing and which no
 * coverage path reads. This usecase only narrows its tenant-wide answer to one
 * framework family and adds names.
 *
 * THE OWNER'S DECISIONS, each held here:
 *   - "current" is the coverage predicate (`isCoverageQualifyingEvidence`), the
 *     one the projection already uses — not the freshness bucket;
 *   - the horizon is 30 days (`EVIDENCE_GAP_PANEL_HORIZON_DAYS`);
 *   - admins only: `admin.view`, asserted here as well as at the route;
 *   - behind a per-tenant switch, default off
 *     (`TenantSecuritySettings.evidenceGapPanelEnabled`);
 *   - evidence due for review is its OWN list, `reviewDue`, never mixed with
 *     the losses, and "no evidence gap" needs both to be empty (2026-12-24);
 *   - a control marked not applicable is left out, per framework (2026-12-24).
 *
 * WHAT IS LISTED, AND IN WHICH ORDER.
 *   - A requirement with an applicable control of its own that KEEPS its
 *     evidence is not listed as reached through a mapping, as the inherited
 *     panel beside this one leaves it out. It is listed when one of its own
 *     controls loses evidence, with how many others keep theirs.
 *   - `impact` is FULL only when every control linked to the requirement that
 *     holds evidence now loses it: none keeps it, and none rests on evidence
 *     due for review. A mapped requirement is never FULL: a mapping
 *     says two obligations overlap, not that this one rested on that control.
 *   - FULL before PARTIAL, linked before mapped, the soonest lapse, then code.
 *   - A requirement with a losing control of its own reads as linked, and lists
 *     mapped losing controls beside it: `routes` says how each one gets there.
 *   - Requirements of packs the workspace did not choose are left out, as
 *     `computeCoverage` leaves them out (`pack-scope.ts`).
 *
 * ONE ROW PER OBLIGATION. A framework can exist twice in the catalogue, and a
 * tenant's links hang off one row while the mappings land on the other. Every
 * requirement is re-pointed at the REQUESTED framework's own row through
 * `resolveFamilyRequirementAliases`, the seam coverage, readiness and the SoA
 * use, and an obligation only the sibling declares is dropped, as they drop it.
 *
 * SWITCH OFF. The answer is `{ enabled: false }` — never a 404 and never a
 * 403 — and NOTHING is computed. An admin is entitled to know the panel is
 * off; the page renders nothing for that answer.
 *
 * ZERO IS NEVER COMPLETE. Five states, and only NO_GAPS says "no gap":
 *   - `INCOMPLETE`   — a read was cut: `truncated`, the reads named, no claim,
 *                      and a warning in the log, since the reader cannot act;
 *   - `NOT_ASSESSED` — the tenant holds no current evidence at all, or no
 *                      applicable control linked to this framework does: "no
 *                      gap" would be a statement about nothing;
 *   - `NO_GAPS`      — applicable controls linked to this framework's
 *                      requirements IN SCOPE hold current evidence, and none of
 *                      them loses its last item by the horizon or depends on one
 *                      due for review by then, nor does any control a mapping
 *                      brings to such a requirement with no kept control. It says
 *                      nothing of a control linked only to a pack not chosen;
 *   - `GAPS`         — controls lose their last item; with witnesses. Some may
 *                      be due for review too, listed apart;
 *   - `REVIEW_DUE`   — no control loses its last item, but some rest on items
 *                      whose review date passes by the horizon.
 */
import { forbidden, notFound } from '@/lib/errors/types';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { recordEvidenceGapReport, type EvidenceGapReportOutcome } from '@/lib/observability/metrics';
import {
    EvidenceGapRepository,
    type FrameworkLinkRow,
    type FrameworkRequirementRow,
} from '../../repositories/EvidenceGapRepository';
import {
    collapseLinksToOwnRequirements,
    resolveFamilyRequirementAliases,
    type FamilyRequirementAliases,
} from '../../services/framework-representation-aliases';
import {
    EVIDENCE_GAP_READ_CAPS,
    projectEvidenceGaps,
    type EvidenceGapClass,
    type EvidenceGapReadName,
    type ExpiringSupport,
    type ProjectEvidenceGapsOptions,
    type RequirementRoute,
    type RequirementWitness,
} from '../../services/evidence-gap-projection';
import { findUnalignedMappings, type UnalignedMappings } from '../../services/unaligned-mappings';
import { MAPPING_STRENGTH_RANK } from '../../domain/requirement-mapping.types';
import { partitionByScope, resolveRequirementScope } from './pack-scope';
import type { RequestContext } from '../../types';

/** The owner's horizon (2026-12-18). */
export const EVIDENCE_GAP_PANEL_HORIZON_DAYS = 30;

export interface EvidenceGapEvidenceView extends ExpiringSupport {
    readonly title: string | null;
}

export interface EvidenceGapControlView {
    readonly controlId: string;
    readonly code: string | null;
    readonly name: string;
    readonly supportNow: number;
    /** When the last of its evidence stops counting. */
    readonly lapsesAt: string;
    readonly evidence: readonly EvidenceGapEvidenceView[];
}

/** How one control reaches the requirement: its own link, or the mapping it comes through. */
export interface EvidenceGapRouteView {
    readonly controlId: string;
    readonly via: 'DIRECT' | 'INHERITED';
    readonly mapping?: RequirementWitness['mapping'];
    /** On a mapped route: where the control's own link lands. */
    readonly linkedRequirement?: { readonly frameworkKey: string; readonly code: string };
}

export interface EvidenceGapRequirementView {
    readonly requirementId: string;
    readonly frameworkKey: string;
    readonly code: string;
    readonly title: string | null;
    readonly section: string | null;
    /** DIRECT when at least one of its controls is linked to it; `routes` says which. */
    readonly via: 'DIRECT' | 'INHERITED';
    /** FULL when no other control linked to it keeps its evidence or rests on evidence due for review; never through a mapping. */
    readonly impact: 'FULL' | 'PARTIAL';
    /** Other applicable controls linked to it that keep their evidence. */
    readonly stillSupportedBy: number;
    /** Other applicable controls linked to it that rest on evidence due for review by the horizon. */
    readonly othersDueForReview: number;
    readonly controlIds: readonly string[];
    /** One per control, in the order of `controlIds`. */
    readonly routes: readonly EvidenceGapRouteView[];
    readonly witness: RequirementWitness & Pick<EvidenceGapRouteView, 'linkedRequirement'>;
}

/** One class of controls on this framework, and its requirements they reach. */
export interface EvidenceGapClassView {
    readonly controls: readonly EvidenceGapControlView[];
    readonly requirements: readonly EvidenceGapRequirementView[];
}

interface EnabledBase {
    readonly enabled: true;
    readonly framework: { readonly key: string; readonly name: string };
    readonly horizonDays: number;
    readonly now: string;
    readonly horizon: string;
}

interface AssessedBase extends EnabledBase {
    /** Mappings that are not followed here, because they use other requirement codes. */
    readonly unalignedMappings: UnalignedMappings;
}

export type FrameworkEvidenceGaps =
    | { readonly enabled: false }
    | (EnabledBase & {
          readonly status: 'INCOMPLETE';
          readonly truncated: true;
          readonly truncatedReads: readonly EvidenceGapReadName[];
          /** The limit of the first read that was cut, for the banner. */
          readonly cap: number;
      })
    | (AssessedBase & {
          readonly status: 'NOT_ASSESSED';
          readonly truncated: false;
          readonly reason: 'NO_QUALIFYING_EVIDENCE' | 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK';
      })
    | (AssessedBase &
          EvidenceGapClassView & {
              readonly status: 'NO_GAPS' | 'GAPS' | 'REVIEW_DUE';
              readonly truncated: false;
              /** Resting on items past their review date by the horizon, unless a scan refreshes them. */
              readonly reviewDue: EvidenceGapClassView;
          });

export interface FrameworkEvidenceGapsOptions {
    /** The instant "now". Defaults to the current time; tests pin it. */
    readonly now?: Date;
    /** Smaller read caps, for tests. No production caller passes any. */
    readonly caps?: ProjectEvidenceGapsOptions['caps'];
}

function assertCanSeeEvidenceGaps(ctx: RequestContext): void {
    if (!ctx.appPermissions.admin.view) {
        throw forbidden('The evidence-gap panel is shown to admins only');
    }
}

/**
 * Which (requirement, control) pairs this framework leaves out: a pair whose
 * own link is marked not applicable, and every pair of a control ALL of whose
 * links here are. The second is the readiness report's rule, and it is what
 * keeps such a control from coming back through another framework's mapping.
 */
function scopedOutOf(ownLinks: readonly FrameworkLinkRow[]) {
    const pairs = new Set<string>();
    const linkedHere = new Set<string>();
    const applicableHere = new Set<string>();
    for (const link of ownLinks) {
        linkedHere.add(link.control.id);
        if (isApplicable(link)) applicableHere.add(link.control.id);
        else pairs.add(`${link.requirementId} ${link.control.id}`);
    }
    return (ownRequirementId: string, controlId: string): boolean =>
        pairs.has(`${ownRequirementId} ${controlId}`) || (linkedHere.has(controlId) && !applicableHere.has(controlId));
}

/** The EFFECTIVE applicability: the per-framework override, else the control's own. */
function isApplicable(link: FrameworkLinkRow): boolean {
    return (link.applicability ?? link.control.applicability) !== 'NOT_APPLICABLE';
}

type Candidate = RequirementRoute & { readonly onOwnRow: boolean };

/**
 * A control's own link before a mapping; then, between two links, this
 * framework's own row before its twin's, and between two mappings the stronger,
 * then the lower id.
 */
function outranks(candidate: Candidate, held: Candidate): boolean {
    if (candidate.via !== held.via) return candidate.via === 'DIRECT';
    if (!candidate.mapping || !held.mapping) return candidate.onOwnRow && !held.onOwnRow;
    const byStrength = MAPPING_STRENGTH_RANK[candidate.mapping.strength] - MAPPING_STRENGTH_RANK[held.mapping.strength];
    return byStrength !== 0 ? byStrength > 0 : candidate.mapping.id < held.mapping.id;
}

interface OwnImpact {
    readonly own: FrameworkRequirementRow;
    readonly routes: readonly Candidate[];
    readonly via: 'DIRECT' | 'INHERITED';
    readonly impact: 'FULL' | 'PARTIAL';
    readonly stillSupportedBy: number;
    readonly othersDueForReview: number;
}

/** What this framework's own links say about the controls holding evidence now. */
interface OwnFramework {
    readonly requirements: ReadonlyMap<string, FrameworkRequirementRow>;
    readonly aliases: FamilyRequirementAliases;
    readonly scopedOut: (ownRequirementId: string, controlId: string) => boolean;
    /** Own requirement → the applicable controls linked to it that hold evidence now. */
    readonly evidencedControls: ReadonlyMap<string, ReadonlySet<string>>;
    readonly kept: ReadonlySet<string>;
    readonly dueForReview: ReadonlySet<string>;
}

/** One class of the tenant-wide projection, collapsed onto this framework's own requirements. */
function narrowToFramework(
    part: EvidenceGapClass,
    framework: OwnFramework,
): { controls: EvidenceGapClass['controls']; impacts: OwnImpact[] } {
    const { requirements, aliases, scopedOut, evidencedControls, kept, dueForReview } = framework;
    const count = (ids: ReadonlySet<string>, ownId: string, except: ReadonlyMap<string, unknown>) =>
        [...(evidencedControls.get(ownId) ?? [])].filter((id) => ids.has(id) && !except.has(id)).length;

    const byOwn = new Map<string, Map<string, Candidate>>();
    for (const requirement of part.requirements) {
        const ownId = aliases.toOwnRequirementId.get(requirement.requirementId);
        if (!ownId) continue; // another framework, a pack not chosen, or an obligation only the twin declares
        const hasKeptControl = count(kept, ownId, new Map()) > 0;
        for (const route of requirement.routes) {
            if (scopedOut(ownId, route.controlId)) continue;
            if (route.via === 'INHERITED' && hasKeptControl) continue;
            const candidate = { ...route, onOwnRow: requirement.requirementId === ownId };
            const routes = byOwn.get(ownId) ?? new Map<string, Candidate>();
            const held = routes.get(route.controlId);
            if (!held || outranks(candidate, held)) routes.set(route.controlId, candidate);
            byOwn.set(ownId, routes);
        }
    }

    const lapsesAt = new Map(part.controls.map((c) => [c.controlId, c.lapsesAt]));
    const firstLapse = (impact: OwnImpact) =>
        impact.routes.map((r) => lapsesAt.get(r.controlId) ?? '').reduce((a, b) => (b < a ? b : a));
    const impacts = [...byOwn.entries()]
        .map(([ownId, routes]): OwnImpact => {
            const via = [...routes.values()].some((r) => r.via === 'DIRECT') ? 'DIRECT' : 'INHERITED';
            const stillSupportedBy = count(kept, ownId, routes);
            const othersDueForReview = count(dueForReview, ownId, routes);
            return {
                own: requirements.get(ownId)!,
                routes: [...routes.values()],
                via,
                impact: via === 'DIRECT' && stillSupportedBy + othersDueForReview === 0 ? 'FULL' : 'PARTIAL',
                stillSupportedBy,
                othersDueForReview,
            };
        })
        .sort(
            (a, b) =>
                Number(b.impact === 'FULL') - Number(a.impact === 'FULL') ||
                Number(b.via === 'DIRECT') - Number(a.via === 'DIRECT') ||
                compareText(firstLapse(a), firstLapse(b)) ||
                a.own.code.localeCompare(b.own.code) ||
                compareText(a.own.id, b.own.id),
        );
    const reaching = new Set(impacts.flatMap((i) => i.routes.map((r) => r.controlId)));
    return { controls: part.controls.filter((c) => reaching.has(c.controlId)), impacts };
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** What one call that threw is counted as. */
function outcomeOfError(error: unknown): EvidenceGapReportOutcome {
    const status = (error as { status?: unknown } | null | undefined)?.status;
    return status === 403 ? 'REFUSED' : status === 404 ? 'NOT_FOUND' : 'ERROR';
}

/** The answer, counted by outcome and timed. */
export async function getFrameworkEvidenceGaps(
    ctx: RequestContext,
    frameworkKey: string,
    options: FrameworkEvidenceGapsOptions = {},
): Promise<FrameworkEvidenceGaps> {
    const startedAt = performance.now();
    let outcome: EvidenceGapReportOutcome = 'ERROR';
    try {
        const answer = await assessFramework(ctx, frameworkKey, options);
        outcome = answer.enabled ? answer.status : 'OFF';
        return answer;
    } catch (error) {
        outcome = outcomeOfError(error);
        throw error;
    } finally {
        recordEvidenceGapReport({ outcome, durationMs: performance.now() - startedAt });
    }
}

async function assessFramework(
    ctx: RequestContext,
    frameworkKey: string,
    options: FrameworkEvidenceGapsOptions,
): Promise<FrameworkEvidenceGaps> {
    assertCanSeeEvidenceGaps(ctx);
    const now = options.now ?? new Date();
    const caps = { ...EVIDENCE_GAP_READ_CAPS, ...(options.caps ?? {}) };

    // ── 1. The switch, and the framework. Nothing is computed when off. ──
    const setup = await runInTenantContext(ctx, async (db) => {
        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { evidenceGapPanelEnabled: true },
        });
        if (!(settings?.evidenceGapPanelEnabled ?? false)) return { enabled: false as const };

        const catalogue = await EvidenceGapRepository.listCatalogue(db, ctx, caps.catalogue + 1);
        const target = catalogue.slice(0, caps.catalogue).find((f) => f.key === frameworkKey) ?? null;
        const cut = (read: EvidenceGapReadName) => ({ enabled: true as const, target, cut: read });
        // A cut catalogue cannot tell "no such framework" from "past the cap";
        // report the cut rather than a 404 that may be false.
        if (catalogue.length > caps.catalogue) return cut('catalogue');
        if (!target) throw notFound('Framework not found');

        const declared = await EvidenceGapRepository.listFrameworkRequirements(
            db,
            ctx,
            target.id,
            caps.familyRequirements + 1,
        );
        if (declared.length > caps.familyRequirements) return cut('familyRequirements');
        const scope = await resolveRequirementScope(db, ctx.tenantId, target.id);
        const requirements = partitionByScope(scope, declared).inScope;
        const aliases = await resolveFamilyRequirementAliases(db, target, requirements);

        // Every control in either class holds evidence now, so this one read
        // answers for them and for the controls that keep theirs.
        const evidenced = await EvidenceGapRepository.listEvidencedLinks(
            db,
            ctx,
            aliases.lookupIds,
            now,
            caps.requirementLinks + 1,
        );
        if (evidenced.length > caps.requirementLinks) return cut('requirementLinks');
        return {
            enabled: true as const,
            target,
            cut: null,
            requirements: new Map(requirements.map((r) => [r.id, r])),
            aliases,
            ownLinks: collapseLinksToOwnRequirements(evidenced, aliases),
            unalignedMappings: await findUnalignedMappings(db, ctx, target, requirements, aliases.lookupIds, now),
        };
    });
    if (!setup.enabled) return { enabled: false };

    const horizon = new Date(now.getTime() + EVIDENCE_GAP_PANEL_HORIZON_DAYS * 86_400_000);
    const base: EnabledBase = {
        enabled: true,
        framework: { key: frameworkKey, name: setup.target?.name ?? frameworkKey },
        horizonDays: EVIDENCE_GAP_PANEL_HORIZON_DAYS,
        now: now.toISOString(),
        horizon: horizon.toISOString(),
    };
    const incomplete = (truncatedReads: readonly EvidenceGapReadName[]): FrameworkEvidenceGaps => {
        const cap = caps[truncatedReads[0] ?? 'evidence'];
        // The reader can do nothing about a limit, so the operator is told.
        logger.warn('Evidence gaps not worked out: a read stopped at its limit', {
            component: 'evidence-gaps',
            tenantId: ctx.tenantId,
            frameworkKey,
            truncatedReads,
            cap,
        });
        return { ...base, status: 'INCOMPLETE', truncated: true, truncatedReads, cap };
    };
    if (setup.cut) return incomplete([setup.cut]);
    const { requirements, aliases, ownLinks } = setup;
    const assessed: AssessedBase = { ...base, unalignedMappings: setup.unalignedMappings };

    // ── 2. The tenant-wide projection (asserts evidence + framework reads). ──
    const projection = await projectEvidenceGaps(ctx, {
        horizonDays: EVIDENCE_GAP_PANEL_HORIZON_DAYS,
        now,
        caps: options.caps,
    });
    if (projection.status === 'INCOMPLETE') return incomplete(projection.truncatedReads);
    if (projection.status === 'NOT_ASSESSED') {
        return { ...assessed, status: 'NOT_ASSESSED', truncated: false, reason: 'NO_QUALIFYING_EVIDENCE' };
    }

    // ── 3. Narrow to this framework's own requirements, less what it scopes out. ──
    const applicableLinks = ownLinks.filter(isApplicable);
    const evidencedControls = new Map<string, Set<string>>();
    for (const link of applicableLinks) {
        evidencedControls.set(
            link.requirementId,
            (evidencedControls.get(link.requirementId) ?? new Set<string>()).add(link.control.id),
        );
    }
    const framework: OwnFramework = {
        requirements,
        aliases,
        scopedOut: scopedOutOf(ownLinks),
        evidencedControls,
        kept: new Set(projection.keptControlIds),
        dueForReview: new Set(projection.reviewDue.controls.map((c) => c.controlId)),
    };
    const losses = narrowToFramework(projection, framework);
    const reviewDue = narrowToFramework(projection.reviewDue, framework);

    if (losses.impacts.length === 0 && reviewDue.impacts.length === 0) {
        if (applicableLinks.length === 0) {
            return { ...assessed, status: 'NOT_ASSESSED', truncated: false, reason: 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK' };
        }
        const none = { controls: [], requirements: [] };
        return { ...assessed, status: 'NO_GAPS', truncated: false, ...none, reviewDue: none };
    }

    // ── 4. Evidence titles, bounded by the ids already in hand. ──
    const evidenceRows = await runInTenantContext(ctx, (db) =>
        EvidenceGapRepository.listEvidenceTitles(db, ctx, [
            ...new Set([...losses.controls, ...reviewDue.controls].flatMap((c) => c.evidence.map((e) => e.evidenceId))),
        ]),
    );
    const evidenceTitle = new Map(evidenceRows.map((e) => [e.id, e.title]));
    // The requirement an inherited route starts from is one the projection
    // reported for SOME framework: the same control is linked to it.
    const projected = new Map(
        [...projection.requirements, ...projection.reviewDue.requirements].map((r) => [r.requirementId, r]),
    );

    const linkedRequirementOf = (route: { via: 'DIRECT' | 'INHERITED'; linkedRequirementId: string }) => {
        const linked = route.via === 'INHERITED' ? projected.get(route.linkedRequirementId) : undefined;
        return linked ? { linkedRequirement: { frameworkKey: linked.frameworkKey, code: linked.code } } : {};
    };

    const view = (part: typeof losses): EvidenceGapClassView => ({
        controls: part.controls.map((c) => ({
            controlId: c.controlId,
            code: c.code,
            name: c.name,
            supportNow: c.supportNow,
            lapsesAt: c.lapsesAt,
            evidence: c.evidence.map((e) => ({ ...e, title: evidenceTitle.get(e.evidenceId) ?? null })),
        })),
        requirements: part.impacts.map(({ own: requirement, routes, via, ...impact }) => {
            const { via: _via, onOwnRow: _onOwnRow, ...witness } = routes.reduce((a, b) => (outranks(b, a) ? b : a));
            const byControl = [...routes].sort((a, b) => compareText(a.controlId, b.controlId));
            return {
                requirementId: requirement.id,
                frameworkKey,
                code: requirement.code,
                title: requirement.title,
                section: requirement.section,
                via,
                ...impact,
                controlIds: byControl.map((r) => r.controlId),
                routes: byControl.map((r) => ({
                    controlId: r.controlId,
                    via: r.via,
                    ...(r.mapping ? { mapping: r.mapping } : {}),
                    ...linkedRequirementOf(r),
                })),
                witness: { ...witness, ...linkedRequirementOf({ ...witness, via }) },
            };
        }),
    });

    return {
        ...assessed,
        status: losses.impacts.length > 0 ? 'GAPS' : 'REVIEW_DUE',
        truncated: false,
        ...view(losses),
        reviewDue: view(reviewDue),
    };
}
