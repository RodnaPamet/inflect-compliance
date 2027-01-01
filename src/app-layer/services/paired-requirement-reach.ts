/**
 * The pairing of a framework's two representations, as everything that says
 * what a mapping reaches follows it (`domain/mapping-report-alignment.ts`, NIS2
 * today; owner decisions of 31 December 2026 and 1 January 2027: both NIS2
 * representations count, for all fifteen paired articles).
 *
 * THE RULE. NIS2's articles are what a workspace links its controls to; every
 * mapping is written against the library's rows. So:
 *   - a mapping that starts at a library row starts at each article under it;
 *   - a mapping that lands on a library row lands on each article under it.
 * Two articles under one row are never each other's, and a row reached through
 * two of its articles is one route. That is why the pairing is not a join key:
 * `canonicalRequirementCode` would make them one.
 *
 * A PART OF A ROW. A mapping that speaks about a whole row says less about one
 * part of it, so its strength is composed with that step, exactly as
 * `traceRequirement` and `analyzeGaps` compose it.
 *
 * WHAT IS A REQUIREMENT'S OWN IS NOT MOVED. A control on the library row is not
 * an article's own control for anything that counts coverage: the owner's decision
 * moves what mappings reach and no percentage, and `DIRECT` must mean what
 * `computeCoverage`, the Statement of Applicability and readiness count. The one
 * place that does list it beside the article's own is the comparison of two
 * frameworks (`usecases/framework/mapping-reports.ts`), which counts no coverage.
 * Such a control still starts the library row's own mappings into other
 * frameworks, as it always has.
 *
 * WHO READS THIS. The live loader (`inherited-requirement-coverage.ts`), the
 * evidence-gap projection and, through `pairedRequirementReach`, coverage on two
 * dates. `tests/integration/nis2-pairing-coverage.test.ts` holds
 * `pairedRequirementReach` to `computeInheritedCoverage` on the same rows.
 *
 * Pure: the caller loads the rows.
 */
import { alignedCatalogueCodes, alignedLibraryRow, type AlignedLibraryRow } from '../domain/mapping-report-alignment';
import {
    composeMappingStrengths,
    MAPPING_STRENGTH_RANK,
    type MappingStrengthValue,
} from '../domain/requirement-mapping.types';
import { determineGapStatus, strengthToConfidence } from './cross-framework-traceability';

/** Every pair, or none: what the same rows said before the owner's decision, which the tests compare with. */
export type PairsFollowed = 'NONE' | 'WHOLE_AND_PART';

/** A requirement as its family (`frameworkFamilyId`) and canonical code. */
export interface ObligationRef {
    readonly family: string;
    readonly code: string;
}

export interface MappingBetween {
    readonly from: ObligationRef;
    readonly to: ObligationRef;
    readonly strength: MappingStrengthValue;
}

/** One obligation of another framework with a mapping here, whether or not the tenant holds anything on it. */
export interface PairedRoute {
    readonly from: ObligationRef;
    /** What the mapping says of this requirement. */
    readonly mapped: MappingStrengthValue;
    /** What the tenant's controls bring through it, or NULL when they hold none there. */
    readonly reached: MappingStrengthValue | null;
}

export interface PairedReach {
    readonly status: 'DIRECT' | 'PARTIALLY_COVERED' | 'REVIEW_NEEDED' | 'NOT_COVERED';
    /** Every (route, control) the panel would list, as `family::code::controlId`. */
    readonly held: ReadonlySet<string>;
    /** By `family::code` of where the mapping starts. */
    readonly routes: ReadonlyMap<string, PairedRoute>;
}

/**
 * A code and the library row it stands under: every code whose mappings are
 * also this one's, whichever end of the mapping it is.
 */
export function withLibraryRow(family: string, code: string): readonly AlignedLibraryRow[] {
    const row = alignedLibraryRow(family, code);
    return [{ code, part: false }, ...(row ? [row] : [])];
}

/** A code and, for a library row, each article under it: every code this one's mappings speak for. */
export function withArticles(family: string, code: string): readonly AlignedLibraryRow[] {
    return [
        { code, part: false },
        ...alignedCatalogueCodes(family).flatMap((article) => {
            const row = alignedLibraryRow(family, article);
            return row?.code === code ? [{ code: article, part: row.part }] : [];
        }),
    ];
}

/** A mapping's strength, for a requirement that is one part of the row it lands on. */
export function landingStrength(strength: MappingStrengthValue, part: boolean): MappingStrengthValue {
    return part ? composeMappingStrengths(strength, 'SUPERSET') : strength;
}

/** A mapping's strength, from a requirement that is one part of the row it starts at. */
export function startingStrength(strength: MappingStrengthValue, part: boolean): MappingStrengthValue {
    return part ? composeMappingStrengths('SUBSET', strength) : strength;
}

export const strongerMapping = (a: MappingStrengthValue | null, b: MappingStrengthValue): MappingStrengthValue =>
    a && MAPPING_STRENGTH_RANK[a] >= MAPPING_STRENGTH_RANK[b] ? a : b;

const keyOf = ({ family, code }: ObligationRef) => `${family}::${code}`;

/**
 * The status of each of `codes`, a framework's own canonical requirement codes.
 * `controls` is the tenant's live controls per `family::code`, every
 * representation and spelling of an obligation under its canonical code.
 */
export function pairedRequirementReach(
    family: string,
    codes: readonly string[],
    mappings: readonly MappingBetween[],
    controls: ReadonlyMap<string, ReadonlySet<string>>,
    pairs: PairsFollowed = 'WHOLE_AND_PART',
): ReadonlyMap<string, PairedReach> {
    const alone = (_family: string, code: string) => [{ code, part: false }];
    const [landsOn, startsAt] = pairs === 'NONE' ? [alone, alone] : [withLibraryRow, withArticles];

    const into = new Map<string, MappingBetween[]>();
    for (const mapping of mappings) {
        if (mapping.to.family !== family) continue;
        into.set(mapping.to.code, [...(into.get(mapping.to.code) ?? []), mapping]);
    }

    return new Map(codes.map((code) => {
        const routes = new Map<string, PairedRoute>();
        const held = new Set<string>();
        for (const landing of landsOn(family, code)) {
            for (const { from, strength } of into.get(landing.code) ?? []) {
                const mapped = landingStrength(strength, landing.part);
                const route = routes.get(keyOf(from));
                let reached = route?.reached ?? null;
                for (const start of startsAt(from.family, from.code)) {
                    for (const controlId of controls.get(keyOf({ family: from.family, code: start.code })) ?? []) {
                        held.add(`${keyOf(from)}::${controlId}`);
                        reached = strongerMapping(reached, startingStrength(mapped, start.part));
                    }
                }
                routes.set(keyOf(from), { from, mapped: strongerMapping(route?.mapped ?? null, mapped), reached });
            }
        }
        const best = [...routes.values()].reduce<MappingStrengthValue | null>(
            (held, { reached }) => (reached ? strongerMapping(held, reached) : held), null,
        );
        const direct = (controls.get(keyOf({ family, code }))?.size ?? 0) > 0;
        return [code, { status: direct ? 'DIRECT' : inheritedStatus(best), held, routes }] as const;
    }));
}

/** A mapping is never coverage: the cap `computeInheritedCoverage` applies. */
function inheritedStatus(best: MappingStrengthValue | null): PairedReach['status'] {
    const status = best && determineGapStatus(strengthToConfidence(best));
    if (status === 'COVERED' || status === 'PARTIALLY_COVERED') return 'PARTIALLY_COVERED';
    return status === 'REVIEW_NEEDED' ? 'REVIEW_NEEDED' : 'NOT_COVERED';
}
