import { Prisma, TaskStatus } from '@prisma/client';
import { frameworkHasStatementOfApplicability } from '@/lib/compliance/statement-of-applicability';
import { RequestContext } from '../../types';
import { canViewDomain } from '../../policies/discovery.policies';
import { assertCanViewFrameworks } from '../../policies/framework.policies';
import { runInTenantContext } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { prisma } from '@/lib/prisma';
import { rollUpRequirementVerdict } from '@/lib/compliance/requirement-status-rollup';
import { isCoverageQualifyingEvidence } from '@/lib/compliance/coverage-evidence';
import { toCsv } from '@/lib/csv/format-csv';
import { LIVE_TEMPLATE_TASKS } from '../../repositories/ControlTemplateRepository';
import { listFrameworks } from './catalog';
import { partitionByScope, resolveRequirementScope, summariseScope } from './pack-scope';
import {
    collapseLinksToOwnRequirements,
    resolveFamilyRequirementAliases,
} from '../../services/framework-representation-aliases';
import { escapeLike } from '@/lib/db/like-text';

// ─── Two representations of one framework ───
//
// Every framework in this repo can exist TWICE in `Framework`: the row
// `prisma/seed.ts` writes, and the row `library-importer.ts` writes from the
// YAML in `src/data/libraries/`. Their `key` values MUST differ because
// `Framework.key` is `@unique`, and a tenant's `ControlRequirementLink` rows
// hang off whichever representation its database happened to get.
//
// Both surfaces below joined links on requirement id alone, so a tenant whose
// controls hang off one representation read as covering NOTHING of the other.
// The failure is a WRONG NUMBER rather than an error — the coverage percent on
// the Frameworks list page, the framework JSON + CSV exports, the readiness
// report and the MCP framework tools all reported a mapped control as a gap,
// which is indistinguishable from a customer who has done no work.
//
// The reconciliation itself lives in
// `services/framework-representation-aliases.ts` because `getSoA` and
// `getFrameworkTree` read the SAME links and have to give the same answer:
// fixing this file alone would leave two compliance surfaces contradicting
// each other about one tenant. Read that module's header for the two axes,
// the tie-break, and why the denominator does not move.

// в”Ђв”Ђв”Ђ Coverage Computation в”Ђв”Ђв”Ђ

export async function computeCoverage(ctx: RequestContext, frameworkKey: string, version?: string) {
    assertCanViewFrameworks(ctx);
    const db = prisma;

    const fw = version
        ? await db.framework.findUnique({ where: { key_version: { key: frameworkKey, version } } })
        : await db.framework.findFirst({ where: { key: frameworkKey } });
    if (!fw) throw notFound('Framework not found');

    // `deprecatedAt: null` — the third instance of the same divergence the
    // `control: { deletedAt: null }` comment below describes, on the other
    // side of the join. `generateReadinessReport` (this file) and `getSoA`
    // (soa.ts) both exclude deprecated requirements; this query did not, so
    // the SAME field name — `coveragePercent`, same formula — was computed
    // over a LARGER denominator here than in the two reports beside it.
    //
    // Deprecation is a live, default-on write path: `library-importer.ts`
    // ships `deprecateMissing: true` in its defaults and stamps
    // `deprecatedAt` on every requirement absent from a re-imported library,
    // so any tenant that has re-imported a framework has rows this excludes.
    // The drift was one-directional: a requirement no longer in the framework
    // stayed in the denominator forever, and could never be mapped, so this
    // surface reported a permanently LOWER coverage percentage than the
    // readiness report and the SoA for the same tenant at the same moment.
    //
    // This is the number on the Frameworks list page, the framework JSON +
    // CSV exports, and the MCP framework tools/resources.
    const allRequirements = await db.frameworkRequirement.findMany({
        where: { frameworkId: fw.id, deprecatedAt: null },
        orderBy: { sortOrder: 'asc' },
    });

    // Get all tenant control requirement links for this framework — and for
    // every OTHER representation of it, via `aliases.lookupIds`.
    //
    // `control: { deletedAt: null }` for the same reason as
    // `generateReadinessReport` below: a soft-deleted control kept satisfying
    // the requirement it used to cover, so coverage counted rows the product
    // considers deleted and drifted UPWARD as data was removed. `getSoA`
    // filters, so the two disagreed about the same tenant at the same moment.
    //
    // The alias resolution reads only GLOBAL tables and runs in the same
    // transaction as the links query, so the two cannot see different
    // catalogues.
    //
    // A framework with several packs counts only the requirements of the packs
    // this workspace chose (`pack-scope.ts`); the rest are reported as outside
    // the scope, never as unmapped. Resolved first, in the same transaction,
    // so the links read are the in-scope requirements' links.
    const { rawLinks, aliases, scope, requirements, outOfScope } = await runInTenantContext(ctx, async (tdb) => {
        const scope = await resolveRequirementScope(tdb, ctx.tenantId, fw.id);
        const { inScope, outOfScope } = partitionByScope(scope, allRequirements);
        const resolved = await resolveFamilyRequirementAliases(tdb, fw, inScope);
        const rows = await tdb.controlRequirementLink.findMany({
            where: {
                tenantId: ctx.tenantId,
                requirementId: { in: resolved.lookupIds },
                control: { deletedAt: null },
            },
            include: {
                control: { select: { id: true, code: true, name: true, status: true } },
            },
        });
        return { rawLinks: rows, aliases: resolved, scope, requirements: inScope, outOfScope };
    });

    const requirementById = new Map(requirements.map((r) => [r.id, r]));

    // Re-point every link at the REQUESTED framework's own requirement row, so
    // a link held against the other representation counts for the obligation
    // it actually satisfies — at most one link per (requirement, control), or
    // a control linked to BOTH representations would emit two identical
    // `controlMappings` entries and two identical CSV rows. `requirement` is
    // read back from the requested framework's rows rather than the link's
    // own, so the output reports one spelling instead of a mixture of two.
    const links = collapseLinksToOwnRequirements(rawLinks, aliases).flatMap((l) => {
        const requirement = requirementById.get(l.requirementId);
        return requirement ? [{ ...l, requirement }] : [];
    });

    const mappedReqIds = new Set(links.map((l) => l.requirementId));
    const mapped = requirements.filter((r) => mappedReqIds.has(r.id));
    const unmapped = requirements.filter((r) => !mappedReqIds.has(r.id));
    const total = requirements.length;
    const coveragePercent = total > 0 ? Math.round((mapped.length / total) * 100) : 0;

    // Group by section
    const sections = [...new Set(requirements.map((r) => r.section || r.category || 'Other'))];
    const bySection = sections.map((s) => {
        const sectionReqs = requirements.filter((r) => (r.section || r.category || 'Other') === s);
        const sectionMapped = sectionReqs.filter((r) => mappedReqIds.has(r.id));
        return {
            section: s,
            total: sectionReqs.length,
            mapped: sectionMapped.length,
            coveragePercent: sectionReqs.length > 0 ? Math.round((sectionMapped.length / sectionReqs.length) * 100) : 0,
        };
    });

    return {
        framework: { key: fw.key, name: fw.name, version: fw.version },
        total,
        mapped: mapped.length,
        unmapped: unmapped.length,
        coveragePercent,
        bySection,
        unmappedRequirements: unmapped.map((r) => ({ code: r.code, title: r.title, section: r.section || r.category })),
        // Requirements of packs this workspace did not choose. Not in `total`,
        // `unmapped` or any percentage; always empty unless `scope` is
        // CHOSEN_PACKS.
        scope: summariseScope(scope),
        outOfScope: outOfScope.length,
        outOfScopeRequirements: outOfScope.map((r) => ({ code: r.code, title: r.title, section: r.section || r.category })),
        controlMappings: links.map((l) => ({
            requirementCode: l.requirement.code,
            requirementTitle: l.requirement.title,
            // #2620 — the CSV declares a Section column and the Mapped rows
            // left it blank, because this projection dropped the field even
            // though `l.requirement` is the framework's own requirement row and
            // has carried it all along. Same `section || category` fallback as
            // `bySection` and `unmappedRequirements` above: one Section column
            // in the export, one derivation behind it.
            section: l.requirement.section || l.requirement.category,
            controlCode: l.control.code,
            controlName: l.control.name,
            controlStatus: l.control.status,
        })),
    };
}


// ─── Frameworks in use (#4129) ───

/**
 * Whether a framework is IN USE in this workspace: at least one of the
 * workspace's live controls is mapped to one of its live requirements.
 *
 * This is the rule behind the Frameworks page's "Installed" label, which reads
 * `computeCoverage(...).mapped > 0`, asked of the same rows — the framework's
 * non-deprecated requirements, the links held against every representation of
 * it (`resolveFamilyRequirementAliases`), and controls that are not deleted —
 * with a `findFirst` instead of loading every link. `mapped > 0` holds exactly
 * when such a link exists: every id in `lookupIds` maps to one of the
 * framework's own requirements, so no link the query finds is dropped by the
 * collapse `computeCoverage` applies afterwards.
 *
 * It asserts no permission of its own: `listFrameworksInUse` asserts
 * `frameworks.view`, and `createAuditCycle` asserts the cycle writer's role,
 * whose refusal a custom role without `frameworks.view` must not change.
 */
export async function isFrameworkInUse(ctx: RequestContext, frameworkKey: string): Promise<boolean> {
    if (!frameworkKey) return false;
    const fw = await prisma.framework.findFirst({ where: { key: frameworkKey } });
    if (!fw) return false;
    const requirements = await prisma.frameworkRequirement.findMany({
        where: { frameworkId: fw.id, deprecatedAt: null },
        select: { id: true, code: true },
    });
    if (requirements.length === 0) return false;
    return runInTenantContext(ctx, async (tdb) => {
        // Over the same requirements `computeCoverage` counts: a framework with
        // several packs is scoped to the packs this workspace chose
        // (`pack-scope.ts`), or "Installed" could sit beside 0 mapped (#4373).
        const scope = await resolveRequirementScope(tdb, ctx.tenantId, fw.id);
        const { inScope } = partitionByScope(scope, requirements);
        if (inScope.length === 0) return false;
        const { lookupIds } = await resolveFamilyRequirementAliases(tdb, fw, inScope);
        const link = await tdb.controlRequirementLink.findFirst({
            where: {
                tenantId: ctx.tenantId,
                requirementId: { in: lookupIds },
                control: { deletedAt: null },
            },
            select: { id: true },
        });
        return link !== null;
    });
}

/**
 * The frameworks the Frameworks page offers (`listFrameworks`: not retired, no
 * reference twin) that are in use in this workspace — what an audit cycle can
 * be created for. One `isFrameworkInUse` per framework, as the Frameworks page
 * runs one `computeCoverage` per framework; the catalogue is tens of rows.
 */
export async function listFrameworksInUse(ctx: RequestContext) {
    const frameworks = await listFrameworks(ctx);
    const inUse = await Promise.all(frameworks.map((fw) => isFrameworkInUse(ctx, fw.key)));
    return frameworks.filter((_, i) => inUse[i]);
}

// в”Ђв”Ђв”Ђ Template Library (global catalog with tenant install status) в”Ђв”Ђв”Ђ

export async function listTemplates(
    ctx: RequestContext,
    filters: { frameworkKey?: string; section?: string; category?: string; search?: string }
) {
    assertCanViewFrameworks(ctx);
    const db = prisma;

    const where: Prisma.ControlTemplateWhereInput = {};
    if (filters.frameworkKey) {
        const fw = await db.framework.findFirst({ where: { key: filters.frameworkKey } });
        if (!fw) throw notFound('Framework not found');
        where.requirementLinks = { some: { requirement: { frameworkId: fw.id } } };
    }
    if (filters.category) {
        where.category = filters.category;
    }
    if (filters.search) {
        where.OR = [
            { code: { contains: escapeLike(filters.search) } },
            { title: { contains: escapeLike(filters.search) } },
        ];
    }

    const templates = await db.controlTemplate.findMany({
        where,
        include: {
            tasks: LIVE_TEMPLATE_TASKS,
            requirementLinks: { include: { requirement: { include: { framework: true } } } },
            packLinks: { include: { pack: true } },
        },
        orderBy: { code: 'asc' },
    });

    // Check install status per template for this tenant
    const existingControls = await runInTenantContext(ctx, (tdb) =>
        tdb.control.findMany({
            where: { tenantId: ctx.tenantId, code: { in: templates.map((t) => t.code) } },
            select: { code: true },
        })
    );
    const installedCodes = new Set(existingControls.map((c) => c.code));

    // Filter by section if specified (section comes from linked requirement)
    let result = templates;
    if (filters.section) {
        result = templates.filter((t) =>
            t.requirementLinks.some((rl) => (rl.requirement.section || rl.requirement.category) === filters.section)
        );
    }

    return result.map((t) => ({
        id: t.id,
        code: t.code,
        title: t.title,
        description: t.description,
        category: t.category,
        defaultFrequency: t.defaultFrequency,
        isGlobal: t.isGlobal,
        installed: installedCodes.has(t.code),
        // `evidenceHint` is the proof artefact the task produces, as authored
        // in the catalogue. The template library's "Suggested evidence" lists
        // these; it used to print the same three hardcoded type names for
        // every template.
        tasks: t.tasks.map((tt) => ({
            id: tt.id,
            title: tt.title,
            description: tt.description,
            evidenceHint: tt.evidenceHint,
        })),
        requirements: t.requirementLinks.map((rl) => ({
            code: rl.requirement.code,
            title: rl.requirement.title,
            section: rl.requirement.section || rl.requirement.category,
            framework: { key: rl.requirement.framework.key, name: rl.requirement.framework.name },
        })),
        packs: t.packLinks.map((pl) => ({ key: pl.pack.key, name: pl.pack.name })),
    }));
}

// в”Ђв”Ђв”Ђ Export Coverage Data в”Ђв”Ђв”Ђ

export async function exportCoverageData(
    ctx: RequestContext,
    frameworkKey: string,
    format: 'json' | 'csv' = 'json'
) {
    assertCanViewFrameworks(ctx);
    const coverage = await computeCoverage(ctx, frameworkKey);

    if (format === 'json') {
        return coverage;
    }

    // CSV export
    const rows: string[][] = [
        ['Status', 'Requirement Code', 'Requirement Title', 'Section', 'Control Code', 'Control Name', 'Control Status'],
    ];

    for (const m of coverage.controlMappings) {
        rows.push(['Mapped', m.requirementCode, m.requirementTitle, m.section || '', m.controlCode || '', m.controlName, m.controlStatus]);
    }
    for (const r of coverage.unmappedRequirements) {
        rows.push(['Unmapped', r.code, r.title, r.section || '', '', '', '']);
    }
    for (const r of coverage.outOfScopeRequirements) {
        rows.push(['Not in chosen packs', r.code, r.title, r.section || '', '', '', '']);
    }

    const csv = toCsv(rows);
    return { csv, filename: `${frameworkKey}-coverage.csv` };
}

// в”Ђв”Ђв”Ђ Readiness Report в”Ђв”Ђв”Ђ

export async function generateReadinessReport(ctx: RequestContext, frameworkKey: string) {
    assertCanViewFrameworks(ctx);
    const db = prisma;

    const fw = await db.framework.findFirst({ where: { key: frameworkKey } });
    if (!fw) throw notFound('Framework not found');

    // Get all active requirements
    const allRequirements = await db.frameworkRequirement.findMany({
        where: { frameworkId: fw.id, deprecatedAt: null },
        orderBy: { sortOrder: 'asc' },
    });

    // R2-P5 — resolve in-force exceptions relative to now (auto-reverts on
    // expiry). Shared by the exception filter below and the overdue-task check.
    const now = new Date();

    // Get tenant control-requirement mappings, with the same
    // two-representation reconciliation as `computeCoverage` above — the
    // readiness report reads the SAME links and would otherwise report a
    // mapped control as a gap on exactly the tenants that surface does.
    //
    // Scoped exactly as `computeCoverage` is (`pack-scope.ts`), so the two
    // never disagree about which requirements a multi-pack framework counts.
    const { rawLinks, aliases, scope, requirements, outOfScope } = await runInTenantContext(ctx, async (tdb) => {
        const scope = await resolveRequirementScope(tdb, ctx.tenantId, fw.id);
        const { inScope, outOfScope } = partitionByScope(scope, allRequirements);
        const resolved = await resolveFamilyRequirementAliases(tdb, fw, inScope);
        const rows = await tdb.controlRequirementLink.findMany({
            // `control: { deletedAt: null }` is the second half of the same fix
            // the evidence filter below already made.
            //
            // Without it, a soft-deleted control still arrived through its link
            // and still counted toward `mapped`, `coveragePercent`,
            // `readinessScore` and `controlsMissingEvidence` — while `getSoA`
            // filters soft-deleted controls (soa.ts), so the SoA and the
            // readiness report gave DIFFERENT compliance numbers for the same
            // tenant at the same moment. Readiness was the optimistic one: a
            // deleted control kept satisfying the requirement it used to cover.
            where: {
                tenantId: ctx.tenantId,
                requirementId: { in: resolved.lookupIds },
                control: { deletedAt: null },
            },
            include: {
                control: {
                    include: {
                        // Bounded: an unbounded per-control task load is the
                        // dominant cost of this query on a large tenant, and
                        // only status/dueAt are read — the overdue check below
                        // does not need every task ever created.
                        // `orderBy` is not cosmetic here. Without it Postgres
                        // returns an ARBITRARY 500, so the overdue check below
                        // could miss overdue tasks that happened to fall
                        // outside the window — and miss DIFFERENT ones on each
                        // run. `dueAt: 'asc'` puts the most overdue first
                        // (NULLs sort last, and a task with no due date can
                        // never be overdue), so the rows the check actually
                        // needs are the ones guaranteed to be present.
                        //
                        // Measured 2026-08-15: max 7 tasks on any production
                        // control, so the cap does not bind today. This makes
                        // the day it does bind produce a correct answer rather
                        // than an optimistic one.
                        tasks: {
                            select: { id: true, status: true, dueAt: true, title: true },
                            orderBy: { dueAt: 'asc' },
                            take: 500,
                        },
                        // Evidence↔Control is a many-to-many join now; read the
                        // linked Evidence through it (flattened at the consumer).
                        // PR-I — exclude soft-deleted evidence at the query
                        // level so readiness agrees with the SoA rollup (which
                        // filters `evidence: { deletedAt: null }`). The
                        // isCoverageQualifyingEvidence predicate below also
                        // drops deleted rows; this makes the exclusion explicit
                        // + query-efficient and keeps the two report families
                        // from diverging on what evidence "counts".
                        evidenceControlLinks: {
                            where: { tenantId: ctx.tenantId, evidence: { deletedAt: null } },
                            select: { evidence: { select: { id: true, status: true, title: true, expiredAt: true, isArchived: true, deletedAt: true } } },
                            // Same reasoning as `tasks` above: an unordered
                            // `take` makes the truncation arbitrary, so a
                            // control WITH qualifying evidence could be
                            // reported as missing it — pessimistic here, but
                            // still wrong, and irreproducible between runs.
                            //
                            // Newest first: the consumer only asks whether ANY
                            // linked row is coverage-qualifying, and a recent
                            // row is likelier to be APPROVED and unexpired than
                            // an old one. Max 3 per control in production, so
                            // this does not bind today either.
                            orderBy: { createdAt: 'desc' },
                            take: 500,
                        },
                        // In-force exceptions: APPROVED and not yet expired.
                        exceptions: {
                            where: { status: 'APPROVED', expiresAt: { gt: now } },
                            select: { id: true },
                            // Only `.length > 0` is read, so one row settles it.
                            take: 1,
                        },
                    },
                },
            },
        });
        return { rawLinks: rows, aliases: resolved, scope, requirements: inScope, outOfScope };
    });

    // Re-point every link at this framework's own requirement row (see
    // `collapseLinksToOwnRequirements`); everything below then reads exactly
    // as it did when links could only ever name this framework's rows —
    // including the "at most one link per (requirement, control)" guarantee
    // `@@unique([controlId, requirementId])` used to provide on its own, which
    // the per-requirement rollup and the N/A lists both lean on.
    const links = collapseLinksToOwnRequirements(rawLinks, aliases);

    const mappedReqIds = new Set(links.map((l) => l.requirementId));
    const mapped = requirements.filter((r) => mappedReqIds.has(r.id));
    const unmapped = requirements.filter((r) => !mappedReqIds.has(r.id));
    const total = requirements.length;
    const coveragePercent = total > 0 ? Math.round((mapped.length / total) * 100) : 0;

    // Unique controls involved
    type LinkControl = (typeof links)[0]['control'];
    const controlsMap = new Map<string, LinkControl>();
    for (const l of links) {
        if (!controlsMap.has(l.control.id)) {
            controlsMap.set(l.control.id, l.control);
        }
    }
    const controls = Array.from(controlsMap.values());

    // Per-requirement implementation verdict — via the SHARED rollup helper
    // so this per-framework readiness recognises the full status vocabulary
    // (PLANNED / IMPLEMENTING included) and produces the identical verdict as
    // the ISO SoA. Mirrors SoA semantics: only APPLICABLE mapped controls
    // count; a requirement is "implemented" iff its worst applicable control
    // is IMPLEMENTED, else it's a gap. (P5 layers EXCEPTED on this seam.)
    const rollupControlsByReq = new Map<string, { status: string; applicability: string; hasInForceException: boolean }[]>();
    for (const l of links) {
        const arr = rollupControlsByReq.get(l.requirementId) || [];
        arr.push({
            status: l.control.status,
            // EFFECTIVE applicability — per-framework link override ?? control global.
            applicability: l.applicability ?? l.control.applicability,
            hasInForceException: (l.control.exceptions ?? []).length > 0,
        });
        rollupControlsByReq.set(l.requirementId, arr);
    }
    let implementedRequirements = 0;
    let gapRequirements = 0;
    let exceptedRequirements = 0; // R2-P5 — risk-accepted via in-force exception
    for (const reqId of mappedReqIds) {
        const { verdict } = rollUpRequirementVerdict(rollupControlsByReq.get(reqId) || []);
        if (verdict === 'implemented') implementedRequirements++;
        else if (verdict === 'excepted') exceptedRequirements++;
        else if (verdict === 'gap') gapRequirements++;
        // 'not-applicable' / 'unmapped' → neither implemented nor a gap
    }

    // EFFECTIVE applicability per control — the per-framework link override
    // (`ControlRequirementLink.applicability`) falling back to the control's
    // global column, resolved exactly as `getSoA` (soa.ts) and the shared
    // rollup 20 lines above already resolve it.
    //
    // These two lists used to key on `Control.status === 'NOT_APPLICABLE'`,
    // which is the SAME divergence class the `deletedAt` comment on the links
    // query above describes: the SoA and the readiness report answering
    // "is this control applicable?" from two different columns, so they gave
    // DIFFERENT compliance numbers for the same tenant at the same moment.
    //
    // Here the readiness side was the PESSIMISTIC one, and silently so.
    // Marking a control N/A is an `applicability` write — `setApplicability`
    // (ControlRepository) writes `applicability` + justification + decided-by
    // + decided-at and never touches `status`, and all three status-write
    // schemas exclude NOT_APPLICABLE on purpose (src/lib/schemas/index.ts).
    // So no current write path can produce the state this filter tested for:
    // `notApplicableControls` could only ever list rows left behind by a
    // pre-hardening writer, while every properly-decided N/A control fell
    // through to `controlsMissingEvidence` and was billed as a gap.
    //
    // A control counts as N/A for this framework only when EVERY link that
    // brings it in says so — if it is applicable against any requirement
    // here, it still owes evidence.
    const applicableSomewhere = new Set<string>();
    for (const l of links) {
        if ((l.applicability ?? l.control.applicability) !== 'NOT_APPLICABLE') {
            applicableSomewhere.add(l.control.id);
        }
    }
    const isNotApplicable = (c: LinkControl) => !applicableSomewhere.has(c.id);

    // NOT_APPLICABLE controls
    const notApplicable = controls.filter(isNotApplicable).map((c) => ({
        code: c.code,
        name: c.name,
        justification: c.applicabilityJustification || 'No justification provided',
    }));

    // Controls missing evidence — a control "has evidence" only when at
    // least one attached row is coverage-qualifying (APPROVED + unexpired +
    // not archived/deleted). Reuses the `now` resolved above.
    //
    // DELIBERATELY UNCAPPED, and the same goes for `overdueTasks` below.
    // Measured against production on 2026-08-15 before deciding:
    //
    //   worst tenant           308 control→requirement links
    //   tasks per control      max 7      (the include caps at 500)
    //   evidence per control   max 3      (the include caps at 500)
    //
    // The fan-out is ~2 orders of magnitude under the caps already in place,
    // so there is no cost here to reclaim — capping these would be optimising
    // a number nobody is paying.
    //
    // It would also be WRONG. These two arrays feed an auditor-facing report
    // and its CSV export. A `take` makes a truncated list look like a complete
    // one, so the report would UNDERSTATE gaps — the same failure class as the
    // soft-deleted-control bug documented at the links query above, where
    // "readiness was the optimistic one". A compliance number that errs
    // optimistic is a correctness regression, not a performance win.
    //
    // If this ever does get slow, the honest fixes are to narrow the SELECT or
    // paginate the RENDER while keeping the count whole — never to silently
    // shorten the list. The failure mode today is a 60s timeout on an
    // admin-triggered report: visible, and far preferable to a quiet undercount.
    //
    // (Layer D2's unbounded-findMany budget scans `repositories/` only, so
    // this file has never been in its scope — the absence of a
    // `guardrail-allow` pragma here is not a prior decision.)
    const missingEvidence = controls.filter((c) =>
        !isNotApplicable(c) &&
        !(c.evidenceControlLinks ?? []).some((l) => isCoverageQualifyingEvidence(l.evidence, now))
    ).map((c) => ({ code: c.code, name: c.name, status: c.status }));

    // Overdue tasks (reuses `now` defined above for the exception filter)
    const overdueTasks: Array<{ taskTitle: string; taskStatus: string; dueDate: Date; controlCode: string | null; controlName: string }> = [];
    for (const ctrl of controls) {
        for (const task of (ctrl.tasks || [])) {
            if (task.dueAt && new Date(task.dueAt) < now && task.status !== TaskStatus.RESOLVED && task.status !== TaskStatus.CLOSED && task.status !== TaskStatus.CANCELED) {
                overdueTasks.push({
                    taskTitle: task.title,
                    taskStatus: task.status,
                    dueDate: task.dueAt,
                    controlCode: ctrl.code,
                    controlName: ctrl.name,
                });
            }
        }
    }

    // By section
    const sections = [...new Set(requirements.map((r) => r.section || r.category || 'Other'))];
    const bySection = sections.map((s) => {
        const sectionReqs = requirements.filter((r) => (r.section || r.category || 'Other') === s);
        const sectionMapped = sectionReqs.filter((r) => mappedReqIds.has(r.id));
        return {
            section: s,
            total: sectionReqs.length,
            mapped: sectionMapped.length,
            coveragePercent: sectionReqs.length > 0 ? Math.round((sectionMapped.length / sectionReqs.length) * 100) : 0,
        };
    });

    // PR-I — readiness must reward IMPLEMENTATION, not mapping density. The
    // headline `readinessScore` is based on the implemented-requirement share
    // (from the shared verdict rollup), not `coveragePercent` (link-existence).
    // A framework with 80% mapped but 0 implemented reads as ~0 readiness, not
    // 80. `coveragePercent` remains the separate "Mapped %" metric.
    const implementedPercent =
        total > 0 ? Math.round((implementedRequirements / total) * 100) : 0;

    // ─── readinessScore: a 0-100 quantity, which it previously was not (#2618)
    //
    // It used to be `implementedPercent - missingEvidence*2 - overdueTasks*3`:
    // a percentage minus an UNBOUNDED COUNT. The two terms had different units,
    // so the score had no fixed dynamic range and its meaning varied with
    // catalogue size. On a large catalogue it saturated: 50 applicable controls
    // without evidence pinned it at 0 no matter the posture, and the
    // audit-readiness PDF then printed "Audit-ready — readiness score 0/100.
    // Every requirement is mapped and implemented."
    //
    // Both penalties are now SHARES of their own population, so each is a real
    // 0..1 rate and the score cannot leave [0, 100]:
    //
    //   evidence  missingEvidence / applicable controls   — same population,
    //             both exclude N/A controls
    //   overdue   overdueTasks / overdue-ELIGIBLE tasks — same population,
    //             both require a due date and a live status
    //
    // Matched numerator/denominator is the point. Dividing overdue TASKS by
    // CONTROLS would be the original bug in a new unit (a control holds up to
    // seven tasks, so the ratio can exceed 1).
    //
    // THE WEIGHTS ARE A NEW CHOICE, NOT THE OLD ONES RESCALED. The old 2-and-3
    // were points-per-item on a quantity with no maximum; there is no ratio to
    // carry over, so the ceilings below had to be picked rather than derived.
    // Evidence weighs twice overdue because it is the artifact an audit
    // actually consumes, while an overdue task is a leading indicator of a gap
    // rather than the gap itself.
    //
    // Set by the product owner on 2026-09-19 (#2618), choosing the steeper of
    // the options put to them: a fully-implemented framework with nothing
    // evidenced and everything overdue floors at 25, not 40. The reading is
    // that an unevidenced catalogue is close to unready rather than merely
    // weakened. Change these two numbers to re-tune; nothing else depends on
    // their magnitude.
    const MAX_EVIDENCE_PENALTY = 50;
    const MAX_OVERDUE_PENALTY = 25;

    const applicableControls = controls.filter((c) => !isNotApplicable(c)).length;
    // OVERDUE-ELIGIBLE tasks, not every task row. The numerator above counts
    // only tasks with a past `dueAt` in a live status, so a denominator of all
    // tasks is a different population — and the score would then RISE when
    // work is ADDED. Concretely: a control whose single task is overdue scores
    // 1/1 → the full 25-point penalty; create three undated placeholder tasks
    // and the share falls to 1/4, handing back 18 points for doing nothing.
    // A task with no due date, or already RESOLVED/CLOSED/CANCELED, can never
    // reach the numerator, so it must not sit in the denominator either
    // (#2618, found in pre-merge review).
    const overdueEligibleTasks = controls.reduce(
        (n, c) =>
            n +
            (c.tasks || []).filter(
                (task) =>
                    task.dueAt &&
                    task.status !== TaskStatus.RESOLVED &&
                    task.status !== TaskStatus.CLOSED &&
                    task.status !== TaskStatus.CANCELED,
            ).length,
        0,
    );

    const evidenceGapShare =
        applicableControls > 0 ? missingEvidence.length / applicableControls : 0;
    const overdueShare = overdueEligibleTasks > 0 ? overdueTasks.length / overdueEligibleTasks : 0;

    const readinessScore = Math.max(
        0,
        Math.min(
            100,
            Math.round(
                implementedPercent -
                    MAX_EVIDENCE_PENALTY * evidenceGapShare -
                    MAX_OVERDUE_PENALTY * overdueShare,
            ),
        ),
    );

    // The three lists are rows of other registers, so each is named only for a
    // caller who may view that register. The counts in `summary`, and the score
    // built from them, are the same for every reader of the report.
    const showControls = canViewDomain(ctx, 'controls');
    const showTasks = canViewDomain(ctx, 'tasks');

    return {
        framework: { key: fw.key, name: fw.name, version: fw.version },
        // PR-U — the SoA flag, so the report EXPORTS (audit-readiness / gap PDFs)
        // that compute off THIS payload gate Annex-A wording exactly as the SoA
        // CSV route does, keeping exports free of an annex the standard lacks.
        // Same derivation as the SoA DTO — which is a DECLARED per-framework
        // fact, not `kind`: ISO 9001/28000/39001 are `ISO_STANDARD` and have no
        // Annex A, ISO 42001 is one and has one (#2617).
        hasStatementOfApplicability: frameworkHasStatementOfApplicability(fw.key),
        generatedAt: now.toISOString(),
        coverage: { total, mapped: mapped.length, unmapped: unmapped.length, coveragePercent },
        bySection,
        unmappedRequirements: unmapped.map((r) => ({
            code: r.code, title: r.title, section: r.section || r.category,
        })),
        scope: summariseScope(scope),
        outOfScopeRequirements: outOfScope.map((r) => ({
            code: r.code, title: r.title, section: r.section || r.category,
        })),
        notApplicableControls: showControls ? notApplicable : [],
        controlsMissingEvidence: showControls ? missingEvidence : [],
        overdueTasks: showTasks ? overdueTasks : [],
        summary: {
            totalRequirements: total,
            mappedRequirements: mapped.length,
            coveragePercent,
            // Per-requirement implementation verdict from the shared rollup
            // (recognises every control status; identical to the ISO SoA).
            implementedRequirements,
            gapRequirements,
            // R2-P5 — risk-accepted via an in-force exception (flows to every
            // framework's readiness, not just the ISO SoA).
            exceptedRequirements,
            notApplicableCount: notApplicable.length,
            missingEvidenceCount: missingEvidence.length,
            overdueTaskCount: overdueTasks.length,
            readinessScore,
        },
    };
}

export async function exportReadinessReport(
    ctx: RequestContext,
    frameworkKey: string,
    format: 'json' | 'csv' = 'json'
) {
    const report = await generateReadinessReport(ctx, frameworkKey);

    if (format === 'json') return report;

    const rows: string[][] = [
        ['Section', 'Type', 'Code', 'Title/Description', 'Status', 'Due Date'],
    ];

    for (const r of report.unmappedRequirements) {
        rows.push([r.section || '', 'Unmapped Requirement', r.code, r.title, '', '']);
    }
    for (const r of report.outOfScopeRequirements) {
        rows.push([r.section || '', 'Not in Chosen Packs', r.code, r.title, '', '']);
    }
    for (const c of report.notApplicableControls) {
        rows.push(['', 'Not Applicable Control', c.code || '', `${c.name} — ${c.justification}`, 'NOT_APPLICABLE', '']);
    }
    for (const c of report.controlsMissingEvidence) {
        rows.push(['', 'Missing Evidence', c.code || '', c.name, c.status, '']);
    }
    for (const t of report.overdueTasks) {
        rows.push(['', 'Overdue Task', t.controlCode || '', `${t.taskTitle} (${t.controlName})`, t.taskStatus, t.dueDate?.toString() || '']);
    }
    // A list left out for this reader is said, with its count: a file that is
    // short without saying so is a wrong document.
    const { notApplicableCount, missingEvidenceCount, overdueTaskCount } = report.summary;
    const leftOut = [
        { type: 'Not Applicable Control', count: notApplicableCount - report.notApplicableControls.length },
        { type: 'Missing Evidence', count: missingEvidenceCount - report.controlsMissingEvidence.length },
        { type: 'Overdue Task', count: overdueTaskCount - report.overdueTasks.length },
    ];
    for (const { type, count } of leftOut) {
        if (count > 0) rows.push(['', type, '', `${count} not listed: your role does not include this register`, '', '']);
    }

    const csv = toCsv(rows);
    return { csv, filename: `${frameworkKey}-readiness-report.csv`, summary: report.summary };
}
