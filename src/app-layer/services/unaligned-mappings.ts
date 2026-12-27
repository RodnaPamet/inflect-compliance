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
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import {
    frameworkFamilyId,
    LEGACY_KEY_FAMILY_URNS,
    requirementCodeSpellings,
    type FrameworkIdentity,
} from '../domain/framework-representation';
import { ALIGNED_FAMILIES, alignedCatalogueCodes, alignedLibraryRow } from '../domain/mapping-report-alignment';
import type { RequestContext } from '../types';

export interface UnalignedMappings {
    /** TRUE when live mappings into this framework, from requirements the tenant holds controls on, land on codes it does not list. */
    readonly thisFramework: boolean;
    /** Frameworks the tenant holds controls on whose mappings into this one start from other codes. */
    readonly sources: readonly string[];
}

/** Bound on one family's catalogue rows; the one table has fifteen codes. */
const ALIGNED_CATALOGUE_CAP = 100;

/** The rows of one family: those carrying its urn, and the older ones without any (`frameworkFamilyId`). */
function familyWhere(family: string) {
    const urnless = Object.keys(LEGACY_KEY_FAMILY_URNS).filter((key) => LEGACY_KEY_FAMILY_URNS[key] === family);
    if (family.startsWith('key:')) urnless.push(family.slice('key:'.length));
    return { OR: [{ sourceUrn: family }, { sourceUrn: null, key: { in: urnless } }] };
}

/**
 * Whether the tenant holds a control that one of the mappings landing on
 * `libraryCodes` starts from. Without one, nothing is left out: no control of
 * theirs would have been reached through those mappings.
 */
async function reachesUnlisted(
    db: PrismaTx,
    ctx: RequestContext,
    family: string,
    libraryCodes: readonly string[],
    live: { OR: ({ validTo: null } | { validTo: { gt: Date } })[] },
): Promise<boolean> {
    if (libraryCodes.length === 0) return false;
    const into = await db.requirementMapping.findMany({
        where: {
            ...live,
            targetRequirement: {
                code: { in: [...libraryCodes] },
                deprecatedAt: null,
                framework: { sourceUrn: family },
            },
        },
        select: { sourceRequirement: { select: { code: true, framework: { select: { key: true, sourceUrn: true } } } } },
        orderBy: { id: 'asc' },
        take: MAPPING_EDGE_CAP + 1,
    });
    // Past the limit nobody can say that nothing is left out.
    if (into.length > MAPPING_EDGE_CAP) return true;
    const codesByFamily = new Map<string, Set<string>>();
    for (const { sourceRequirement } of into) {
        const source = frameworkFamilyId(sourceRequirement.framework);
        const codes = codesByFamily.get(source) ?? new Set<string>();
        for (const code of requirementCodeSpellings(source, sourceRequirement.code)) codes.add(code);
        codesByFamily.set(source, codes);
    }
    if (codesByFamily.size === 0) return false;
    const held = await db.controlRequirementLink.findFirst({
        where: {
            tenantId: ctx.tenantId,
            control: { deletedAt: null },
            requirement: {
                deprecatedAt: null,
                OR: [...codesByFamily].map(([source, codes]) => ({
                    code: { in: [...codes] },
                    framework: familyWhere(source),
                })),
            },
        },
        select: { id: true },
    });
    return held !== null;
}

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
    const thisFramework = await reachesUnlisted(db, ctx, family, ownLibraryCodes, live);

    const otherFamilies = ALIGNED_FAMILIES.filter((f) => f !== family);
    if (otherFamilies.length === 0 || lookupIds.length === 0) return { thisFramework, sources: [] };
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
        thisFramework,
        sources: [...new Set(fromHeld.filter((s) => mappedFamilies.has(s.family)).map((s) => s.name))].sort(),
    };
}
