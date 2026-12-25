/**
 * Where a mapping report's walk starts: every requirement row that means one
 * of a framework's own requirements, with the requirement it answers for.
 *
 * Mapping sets are authored against the LIBRARY row of a framework, and the
 * Frameworks list hides that row behind its installable twin
 * (`withoutReferenceTwins`). A walk from the browsable row's own requirements
 * therefore finds no edge at all, and "Compare with…" said ISO 27001 reaches
 * nothing in SOC 2. `resolveFamilyRequirementAliases` collapses the two for
 * every family whose codes agree; `alignedLibraryRow` adds the one whose codes
 * do not (NIS2), for the mapping reports only.
 */
import type { PrismaTx } from '@/lib/db-context';
import { frameworkFamilyId, type FrameworkIdentity } from '../domain/framework-representation';
import { alignedLibraryRow } from '../domain/mapping-report-alignment';
import { resolveFamilyRequirementAliases } from './framework-representation-aliases';

/** Bound on the aligned rows read; the one table has twelve library codes. */
const ALIGNED_ROW_CAP = 500;

/** One of the framework's own requirements a source row stands for. */
export interface MappingReportSource {
    readonly requirementId: string;
    readonly requirementCode: string;
    /** TRUE when that requirement is one part of what the source row covers. */
    readonly part: boolean;
}

/** Source row id → the own requirements it stands for, in the order given. */
export async function resolveMappingReportSources(
    db: PrismaTx,
    fw: FrameworkIdentity & { id: string },
    requirements: readonly { id: string; code: string }[],
): Promise<Map<string, MappingReportSource[]>> {
    const aliases = await resolveFamilyRequirementAliases(db, fw, requirements);
    const codeById = new Map(requirements.map((r) => [r.id, r.code]));
    const sources = new Map<string, MappingReportSource[]>();
    for (const [rowId, ownId] of aliases.toOwnRequirementId) {
        sources.set(rowId, [{ requirementId: ownId, requirementCode: codeById.get(ownId) ?? '', part: false }]);
    }

    const family = frameworkFamilyId(fw);
    const byLibraryCode = new Map<string, MappingReportSource[]>();
    for (const r of requirements) {
        const row = alignedLibraryRow(family, r.code);
        if (!row) continue;
        const source = { requirementId: r.id, requirementCode: r.code, part: row.part };
        byLibraryCode.set(row.code, [...(byLibraryCode.get(row.code) ?? []), source]);
    }
    if (byLibraryCode.size === 0) return sources;

    const rows = await db.frameworkRequirement.findMany({
        where: {
            code: { in: [...byLibraryCode.keys()] },
            deprecatedAt: null,
            framework: { sourceUrn: family },
        },
        select: { id: true, code: true },
        take: ALIGNED_ROW_CAP,
    });
    for (const row of rows) sources.set(row.id, byLibraryCode.get(row.code) ?? []);
    return sources;
}
