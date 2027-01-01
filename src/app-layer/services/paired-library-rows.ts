/**
 * The library rows a framework's own requirements stand under when the two
 * share no code (`domain/mapping-report-alignment.ts`, NIS2 today): where the
 * mappings into and out of those requirements are written.
 *
 * Read by everything that follows a mapping to or from the open framework. A
 * read of its own, apart from `resolveFamilyRequirementAliases`, because these
 * rows are NOT the requirement's own: coverage, the Statement of Applicability
 * and readiness count through the aliases and must never see them.
 */
import type { PrismaTx } from '@/lib/db-context';
import { INHERITED_REQUIREMENT_CAP } from '@/lib/inherited-reach-bounds';
import { frameworkFamilyId, type FrameworkIdentity } from '../domain/framework-representation';
import { alignedLibraryRow } from '../domain/mapping-report-alignment';

/** One of the framework's own requirements that stands under a library row. */
export interface RequirementUnderRow {
    readonly requirementId: string;
    readonly requirementCode: string;
    /** TRUE when it is one part of what the library row covers. */
    readonly part: boolean;
}

export interface PairedLibraryRows {
    /** Library row id → its code and the requirements under it, in the order given. */
    readonly rows: ReadonlyMap<string, { readonly code: string; readonly under: readonly RequirementUnderRow[] }>;
    /** TRUE when there were more rows than the limit, so some mappings may not be followed. */
    readonly truncated: boolean;
}

export async function resolvePairedLibraryRows(
    db: PrismaTx,
    fw: FrameworkIdentity,
    requirements: readonly { readonly id: string; readonly code: string }[],
    cap: number = INHERITED_REQUIREMENT_CAP,
): Promise<PairedLibraryRows> {
    const family = frameworkFamilyId(fw);
    const byCode = new Map<string, RequirementUnderRow[]>();
    for (const r of requirements) {
        const row = alignedLibraryRow(family, r.code);
        if (!row) continue;
        byCode.set(row.code, [...(byCode.get(row.code) ?? []), { requirementId: r.id, requirementCode: r.code, part: row.part }]);
    }
    if (byCode.size === 0) return { rows: new Map(), truncated: false };

    const read = await db.frameworkRequirement.findMany({
        where: { code: { in: [...byCode.keys()] }, deprecatedAt: null, framework: { sourceUrn: family } },
        select: { id: true, code: true },
        orderBy: { id: 'asc' },
        take: cap + 1,
    });
    return {
        rows: new Map(read.slice(0, cap).map((row) => [row.id, { code: row.code, under: byCode.get(row.code) ?? [] }])),
        truncated: read.length > cap,
    };
}
