/**
 * Where a mapping report's walk starts: every requirement row that means one
 * of a framework's own requirements, with the requirement it answers for.
 *
 * Mapping sets are authored against the LIBRARY row of a framework, and the
 * Frameworks list hides that row behind its installable twin
 * (`withoutReferenceTwins`). A walk from the browsable row's own requirements
 * therefore finds no edge at all, and "Compare with…" said ISO 27001 reaches
 * nothing in SOC 2. `resolveFamilyRequirementAliases` collapses the two for
 * every family whose codes agree; `resolvePairedLibraryRows` adds the one whose
 * codes do not (NIS2).
 */
import type { PrismaTx } from '@/lib/db-context';
import type { FrameworkIdentity } from '../domain/framework-representation';
import { resolveFamilyRequirementAliases } from './framework-representation-aliases';
import { resolvePairedLibraryRows, type RequirementUnderRow } from './paired-library-rows';

/** One of the framework's own requirements a source row stands for. */
export type MappingReportSource = RequirementUnderRow;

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

    const paired = await resolvePairedLibraryRows(db, fw, requirements);
    for (const [rowId, { under }] of paired.rows) sources.set(rowId, [...under]);
    return sources;
}
