/**
 * Which cross-framework mappings the two coverage-side panels do not follow,
 * so they can say so instead of showing nothing.
 *
 * Inherited coverage and the evidence-gap projection join a mapping to a
 * tenant's controls by (family, canonical code). NIS2's two representations
 * share no code: a tenant's controls hang off the articles (`Art.21(2)(a)`),
 * every mapping is written against the library's domains (`NIS2-RM`). So a
 * mapping into NIS2 lands on rows the page does not list, and a mapping out of
 * it starts from rows no control is linked to, and both panels used to be
 * silent about it.
 *
 * WHY THE FIGURES ARE NOT CHANGED. The mapping reports do join the two, through
 * `domain/mapping-report-alignment.ts`, and that table is many-to-one: as a
 * coverage join it would count a control on one article for its neighbours.
 * Changing what counts as reached is the owner's decision. This module reads the
 * same table only to NAME the mappings left out; it reaches nothing through
 * them.
 */
import type { PrismaTx } from '@/lib/db-context';
import { frameworkFamilyId, type FrameworkIdentity } from '../domain/framework-representation';
import { ALIGNED_FAMILIES, alignedCatalogueCodes, alignedLibraryRow } from '../domain/mapping-report-alignment';
import type { RequestContext } from '../types';

export interface UnalignedMappings {
    /** TRUE when live mappings into this framework land on codes it does not list. */
    readonly thisFramework: boolean;
    /** Frameworks the tenant holds controls on whose mappings into this one start from other codes. */
    readonly sources: readonly string[];
}

/** Bound on one family's catalogue rows; the one table has fifteen codes. */
const ALIGNED_CATALOGUE_CAP = 100;

export async function findUnalignedMappings(
    db: PrismaTx,
    ctx: RequestContext,
    fw: FrameworkIdentity,
    requirements: readonly { readonly code: string }[],
    /** Every row standing for this framework's own requirements (`resolveFamilyRequirementAliases`). */
    lookupIds: readonly string[],
    now: Date,
): Promise<UnalignedMappings> {
    const family = frameworkFamilyId(fw);
    const live = { OR: [{ validTo: null }, { validTo: { gt: now } }] };

    const ownLibraryCodes = [
        ...new Set(requirements.flatMap((r) => alignedLibraryRow(family, r.code)?.code ?? [])),
    ];
    const intoThis =
        ownLibraryCodes.length > 0
            ? await db.requirementMapping.findFirst({
                  where: {
                      ...live,
                      targetRequirement: {
                          code: { in: ownLibraryCodes },
                          deprecatedAt: null,
                          framework: { sourceUrn: family },
                      },
                  },
                  select: { id: true },
              })
            : null;

    const otherFamilies = ALIGNED_FAMILIES.filter((f) => f !== family);
    if (otherFamilies.length === 0 || lookupIds.length === 0) return { thisFramework: intoThis !== null, sources: [] };
    const held = await db.frameworkRequirement.findMany({
        where: {
            deprecatedAt: null,
            OR: otherFamilies.map((f) => ({
                framework: { sourceUrn: f },
                code: { in: alignedCatalogueCodes(f) },
            })),
            controlLinks: { some: { tenantId: ctx.tenantId, control: { deletedAt: null } } },
        },
        select: { code: true, framework: { select: { key: true, name: true, sourceUrn: true } } },
        orderBy: { id: 'asc' },
        take: ALIGNED_CATALOGUE_CAP,
    });
    const fromHeld = held.flatMap((r) => {
        const sourceFamily = frameworkFamilyId(r.framework);
        const row = alignedLibraryRow(sourceFamily, r.code);
        return row ? [{ name: r.framework.name, family: sourceFamily, code: row.code }] : [];
    });
    const outOfHeld =
        fromHeld.length > 0
            ? await db.requirementMapping.findMany({
                  where: {
                      ...live,
                      targetRequirementId: { in: [...lookupIds] },
                      sourceRequirement: {
                          deprecatedAt: null,
                          code: { in: [...new Set(fromHeld.map((s) => s.code))] },
                          framework: { sourceUrn: { in: [...new Set(fromHeld.map((s) => s.family))] } },
                      },
                  },
                  select: { sourceRequirement: { select: { framework: { select: { sourceUrn: true } } } } },
                  distinct: ['mappingSetId'],
                  take: ALIGNED_CATALOGUE_CAP,
              })
            : [];
    const mappedFamilies = new Set(outOfHeld.map((m) => m.sourceRequirement.framework.sourceUrn));

    return {
        thisFramework: intoThis !== null,
        sources: [...new Set(fromHeld.filter((s) => mappedFamilies.has(s.family)).map((s) => s.name))].sort(),
    };
}
