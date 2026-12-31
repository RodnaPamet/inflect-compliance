/**
 * What inherited coverage would say if it followed the pairing of a
 * framework's two representations (`domain/mapping-report-alignment.ts`, NIS2
 * today) as the two mapping reports already do.
 *
 * NOTHING IN THE PRODUCT FOLLOWS A PAIRING YET, ON PURPOSE. Its one caller is
 * coverage on two dates (`services/coverage-over-time.ts`), with no pairing, as
 * the live figures have none. The owner decided on 31
 * December 2026 that both NIS2 representations shall count in coverage, and to
 * see before-and-after figures before any customer's figures move. Those come
 * from the read-only `nis-pairing-effect` check (`deploy/vm-check/remote.sh`),
 * which works the same rules out in SQL;
 * `tests/integration/nis-pairing-effect-check.test.ts` holds the SQL to this
 * module, and this module with no pairing to `computeInheritedCoverage`. When
 * the owner says yes this is the rule to wire in, there too; if the answer is
 * no, the pairing goes, together with the check.
 *
 * THE RULE. A requirement is one obligation with its own code, plus the library
 * row that covers it. So a control on the library row counts as the
 * requirement's own, and a mapping landing on that row lands on it. A mapping
 * that starts at a library row starts at each article under it too. Two
 * articles under one row are never each other's, and a row reached through two
 * of its articles is one route. That is why the pairing is not a join key:
 * `canonicalRequirementCode` would make them one.
 *
 * A PART OF A ROW. A mapping that speaks about a whole row says less about one
 * part of it, so its strength is composed with that step, exactly as
 * `traceRequirement` and `analyzeGaps` compose it. `pairs: 'WHOLE'` leaves
 * those articles out altogether.
 *
 * Pure: the caller loads the rows.
 */
import { alignedLibraryRow, mappingReportCodes } from '../domain/mapping-report-alignment';
import {
    composeMappingStrengths,
    MAPPING_STRENGTH_RANK,
    type MappingStrengthValue,
} from '../domain/requirement-mapping.types';
import { determineGapStatus, strengthToConfidence } from './cross-framework-traceability';

/** Which pairs to follow: none (today), only an article that is a whole library row, or every one. */
export type PairsFollowed = 'NONE' | 'WHOLE' | 'WHOLE_AND_PART';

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

export interface PairedReach {
    readonly status: 'DIRECT' | 'PARTIALLY_COVERED' | 'REVIEW_NEEDED' | 'NOT_COVERED';
    /** Every (route, control) the panel would list, as `family::code::controlId`. */
    readonly held: ReadonlySet<string>;
}

const keyOf = (family: string, code: string) => `${family}::${code}`;

/** The library row a code stands under, when `pairs` follows it. */
function followedRow(family: string, code: string, pairs: PairsFollowed) {
    const row = alignedLibraryRow(family, code);
    if (!row || pairs === 'NONE' || (row.part && pairs === 'WHOLE')) return null;
    return row;
}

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
    pairs: PairsFollowed,
): ReadonlyMap<string, PairedReach> {
    const on = (f: string, code: string) => controls.get(keyOf(f, code)) ?? new Set<string>();

    return new Map(codes.map((code) => {
        const row = followedRow(family, code, pairs);
        let best: MappingStrengthValue | null = null;
        const held = new Set<string>();
        for (const { from, to, strength } of mappings) {
            if (to.family !== family || (to.code !== code && to.code !== row?.code)) continue;
            const viaRow = to.code !== code;
            const landing = viaRow && row?.part ? composeMappingStrengths(strength, 'SUPERSET') : strength;
            for (const start of mappingReportCodes(from.family, from.code)) {
                const under = followedRow(from.family, start, pairs);
                const isArticle = under?.code === from.code;
                if (start !== from.code && !isArticle) continue;
                const claimed = isArticle && under.part ? composeMappingStrengths('SUBSET', landing) : landing;
                for (const controlId of on(from.family, start)) {
                    held.add(`${keyOf(from.family, from.code)}::${controlId}`);
                    if (!best || MAPPING_STRENGTH_RANK[claimed] > MAPPING_STRENGTH_RANK[best]) best = claimed;
                }
            }
        }
        const direct = on(family, code).size > 0 || (row !== null && on(family, row.code).size > 0);
        return [code, { status: direct ? 'DIRECT' : inheritedStatus(best), held }] as const;
    }));
}

/** A mapping is never coverage: the cap `computeInheritedCoverage` applies. */
function inheritedStatus(best: MappingStrengthValue | null): PairedReach['status'] {
    const status = best && determineGapStatus(strengthToConfidence(best));
    if (status === 'COVERED' || status === 'PARTIALLY_COVERED') return 'PARTIALLY_COVERED';
    return status === 'REVIEW_NEEDED' ? 'REVIEW_NEEDED' : 'NOT_COVERED';
}
