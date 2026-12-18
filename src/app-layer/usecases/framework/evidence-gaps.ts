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
 *     (`TenantSecuritySettings.evidenceGapPanelEnabled`).
 *
 * SWITCH OFF. The answer is `{ enabled: false }` — never a 404 and never a
 * 403 — and NOTHING is computed. An admin is entitled to know the panel is
 * off; the page renders nothing for that answer.
 *
 * ZERO IS NEVER COMPLETE. Four states, and only one of them claims anything:
 *   - `INCOMPLETE`   — a read was cut: `truncated`, the reads named, no claim;
 *   - `NOT_ASSESSED` — the tenant holds no current evidence at all, or no
 *                      control linked to this framework does: "no gap" would
 *                      be a statement about nothing;
 *   - `NO_GAPS`      — controls on this framework hold current evidence, and
 *                      none of them (nor any control reaching this framework
 *                      through a mapping) loses its last item by the horizon;
 *   - `GAPS`         — the controls and requirements, with witnesses.
 */
import { forbidden, notFound } from '@/lib/errors/types';
import { runInTenantContext } from '@/lib/db-context';
import { frameworkFamilyId } from '../../domain/framework-representation';
import { EvidenceGapRepository } from '../../repositories/EvidenceGapRepository';
import {
    EVIDENCE_GAP_READ_CAPS,
    projectEvidenceGaps,
    type EvidenceGapReadName,
    type ExpiringSupport,
    type ProjectEvidenceGapsOptions,
    type RequirementWitness,
} from '../../services/evidence-gap-projection';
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
    readonly evidence: readonly EvidenceGapEvidenceView[];
}

export interface EvidenceGapRequirementView {
    readonly requirementId: string;
    readonly frameworkKey: string;
    readonly code: string;
    readonly title: string | null;
    readonly section: string | null;
    readonly via: 'DIRECT' | 'INHERITED';
    readonly controlIds: readonly string[];
    readonly witness: RequirementWitness & {
        /** Present on an inherited route: where the losing control's link lands. */
        readonly linkedRequirement?: { readonly frameworkKey: string; readonly code: string };
    };
}

interface EnabledBase {
    readonly enabled: true;
    readonly framework: { readonly key: string; readonly name: string };
    readonly horizonDays: number;
    readonly now: string;
    readonly horizon: string;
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
    | (EnabledBase & {
          readonly status: 'NOT_ASSESSED';
          readonly truncated: false;
          readonly reason: 'NO_QUALIFYING_EVIDENCE' | 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK';
      })
    | (EnabledBase & {
          readonly status: 'NO_GAPS' | 'GAPS';
          readonly truncated: false;
          readonly controls: readonly EvidenceGapControlView[];
          readonly requirements: readonly EvidenceGapRequirementView[];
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

export async function getFrameworkEvidenceGaps(
    ctx: RequestContext,
    frameworkKey: string,
    options: FrameworkEvidenceGapsOptions = {},
): Promise<FrameworkEvidenceGaps> {
    assertCanSeeEvidenceGaps(ctx);
    const now = options.now ?? new Date();
    const caps = { ...EVIDENCE_GAP_READ_CAPS, ...(options.caps ?? {}) };

    // ── 1. The switch, and the framework family. Nothing is computed when off. ──
    const setup = await runInTenantContext(ctx, async (db) => {
        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { evidenceGapPanelEnabled: true },
        });
        if (!(settings?.evidenceGapPanelEnabled ?? false)) return { enabled: false as const };

        const cap = caps.catalogue;
        const catalogue = await EvidenceGapRepository.listCatalogue(db, ctx, cap + 1);
        const catalogueCut = catalogue.length > cap;
        const target = catalogue.slice(0, cap).find((f) => f.key === frameworkKey);
        if (!target) {
            // A cut catalogue cannot tell "no such framework" from "past the
            // cap"; report the cut rather than a 404 that may be false.
            if (catalogueCut) return { enabled: true as const, catalogueCut: true as const, target: null };
            throw notFound('Framework not found');
        }
        const family = frameworkFamilyId(target);
        const familyRows = catalogue.slice(0, cap).filter((f) => frameworkFamilyId(f) === family);
        const hasCurrentEvidence = await EvidenceGapRepository.hasCurrentEvidenceOnFrameworks(
            db,
            ctx,
            familyRows.map((f) => f.id),
            now,
        );
        return {
            enabled: true as const,
            catalogueCut,
            target,
            familyKeys: new Set(familyRows.map((f) => f.key)),
            hasCurrentEvidence,
        };
    });
    if (!setup.enabled) return { enabled: false };

    const horizon = new Date(now.getTime() + EVIDENCE_GAP_PANEL_HORIZON_DAYS * 86_400_000);
    const framework = setup.target
        ? { key: setup.target.key, name: setup.target.name }
        : { key: frameworkKey, name: frameworkKey };
    const base: EnabledBase = {
        enabled: true,
        framework,
        horizonDays: EVIDENCE_GAP_PANEL_HORIZON_DAYS,
        now: now.toISOString(),
        horizon: horizon.toISOString(),
    };
    if (setup.target === null || setup.catalogueCut) {
        return {
            ...base,
            status: 'INCOMPLETE',
            truncated: true,
            truncatedReads: ['catalogue'],
            cap: caps.catalogue,
        };
    }

    // ── 2. The tenant-wide projection (asserts evidence + framework reads). ──
    const projection = await projectEvidenceGaps(ctx, {
        horizonDays: EVIDENCE_GAP_PANEL_HORIZON_DAYS,
        now,
        caps: options.caps,
    });
    if (projection.status === 'INCOMPLETE') {
        return {
            ...base,
            status: 'INCOMPLETE',
            truncated: true,
            truncatedReads: projection.truncatedReads,
            cap: caps[projection.truncatedReads[0] ?? 'evidence'],
        };
    }
    if (projection.status === 'NOT_ASSESSED') {
        return { ...base, status: 'NOT_ASSESSED', truncated: false, reason: 'NO_QUALIFYING_EVIDENCE' };
    }

    // ── 3. Narrow to this framework family. ──
    const requirements = projection.requirements.filter((r) => setup.familyKeys.has(r.frameworkKey));
    const reachingControls = new Set(requirements.flatMap((r) => r.controlIds));
    const controls = projection.controls.filter((c) => reachingControls.has(c.controlId));

    if (requirements.length === 0) {
        if (!setup.hasCurrentEvidence) {
            return { ...base, status: 'NOT_ASSESSED', truncated: false, reason: 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK' };
        }
        return { ...base, status: 'NO_GAPS', truncated: false, controls: [], requirements: [] };
    }

    // ── 4. Names: requirement titles, the linked requirement of an inherited
    //       route, and evidence titles. Bounded by the ids already in hand. ──
    const linkedIds = requirements
        .filter((r) => r.via === 'INHERITED')
        .map((r) => r.witness.linkedRequirementId);
    const named = await runInTenantContext(ctx, async (db) => {
        const requirementRows = await EvidenceGapRepository.listRequirementNames(db, ctx, [
            ...new Set([...requirements.map((r) => r.requirementId), ...linkedIds]),
        ]);
        const evidenceRows = await EvidenceGapRepository.listEvidenceTitles(db, ctx, [
            ...new Set(controls.flatMap((c) => c.evidence.map((e) => e.evidenceId))),
        ]);
        return { requirementRows, evidenceRows };
    });
    const requirementName = new Map(named.requirementRows.map((r) => [r.id, r]));
    const evidenceTitle = new Map(named.evidenceRows.map((e) => [e.id, e.title]));
    // An inherited route's linked requirement is a requirement the projection
    // already reported for SOME framework when it is itself DIRECT for a losing
    // control; its key and code come from the projection's own list.
    const projected = new Map(projection.requirements.map((r) => [r.requirementId, r]));

    return {
        ...base,
        status: 'GAPS',
        truncated: false,
        controls: controls.map((c) => ({
            controlId: c.controlId,
            code: c.code,
            name: c.name,
            supportNow: c.supportNow,
            evidence: c.evidence.map((e) => ({ ...e, title: evidenceTitle.get(e.evidenceId) ?? null })),
        })),
        requirements: requirements.map((r) => {
            const linked = r.via === 'INHERITED' ? projected.get(r.witness.linkedRequirementId) : undefined;
            return {
                requirementId: r.requirementId,
                frameworkKey: r.frameworkKey,
                code: r.code,
                title: requirementName.get(r.requirementId)?.title ?? null,
                section: requirementName.get(r.requirementId)?.section ?? null,
                via: r.via,
                controlIds: r.controlIds,
                witness: linked
                    ? { ...r.witness, linkedRequirement: { frameworkKey: linked.frameworkKey, code: linked.code } }
                    : r.witness,
            };
        }),
    };
}
