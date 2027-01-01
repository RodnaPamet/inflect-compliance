/**
 * Requirement codes that whatever follows a mapping has to join and
 * `framework-representation.ts` deliberately does not.
 *
 * NIS2's two representations share no code. The catalogue row a tenant
 * installs carries the directive's articles (`Art.21(2)(a)`); the library row
 * every mapping set is authored against groups them into twelve domains
 * (`NIS2-RM`). So a trace from an article found no mapping, and a comparison
 * with NIS2 listed every article as an addition, although `nis2-to-iso27001`
 * and `dora-to-nis2` map the same obligations.
 *
 * WHY THIS IS NOT IN `canonicalRequirementCode`. That function is a join KEY,
 * and coverage, the SoA and readiness count a tenant's controls through it.
 * This relation is many-to-one: three articles make up `NIS2-RE` and two make
 * up `NIS2-GOV`, so as a key it would merge a control on the 72-hour
 * notification with one on the final report.
 *
 * WHO READS IT. Everything that says what a MAPPING reaches: the two mapping
 * reports (`services/mapping-report-sources.ts`, `analyzeGaps`,
 * `controlsOnTargets`) and, since the owner's decision of 1 January 2027,
 * inherited coverage, the evidence-gap panel and coverage on two dates
 * (`services/paired-requirement-reach.ts`, `services/paired-library-rows.ts`).
 * Nothing that counts a requirement's OWN controls may: the coverage percentage,
 * the Statement of Applicability and readiness do not move by it.
 *
 * An article that is only PART of its library row is marked, because the
 * mapping then speaks about more than the article: something overlapping
 * incident reporting as a whole need not touch the early warning. The reports
 * compose that part-of step into the strength (`composeMappingStrengths`).
 *
 * `tests/unit/mapping-report-alignment.test.ts` holds the table to the shipped
 * fixture, library and `nis2-library-map.json`, and names the five articles
 * the library has no row for.
 */
import { requirementCodeSpellings } from './framework-representation';

/** NIS2 (Directive (EU) 2022/2555). */
export const NIS2_FAMILY_URN = 'urn:inflect:library:nis2-2022';

export interface AlignedLibraryRow {
    /** The library representation's code for the obligation. */
    readonly code: string;
    /** TRUE when the catalogue row is one part of what the library row covers. */
    readonly part: boolean;
}

const whole = (code: string): AlignedLibraryRow => ({ code, part: false });
const partOf = (code: string): AlignedLibraryRow => ({ code, part: true });

/** Family → catalogue requirement code → the library row that covers it. */
const LIBRARY_ROW_BY_CATALOGUE_CODE: Readonly<Record<string, Readonly<Record<string, AlignedLibraryRow>>>> = {
    [NIS2_FAMILY_URN]: {
        'Art.20(1)': partOf('NIS2-GOV'),
        'Art.20(2)': partOf('NIS2-GOV'),
        'Art.21(2)(a)': whole('NIS2-RM'),
        'Art.21(2)(b)': whole('NIS2-IR'),
        'Art.21(2)(c)': whole('NIS2-BC'),
        'Art.21(2)(d)': whole('NIS2-SC'),
        'Art.21(2)(e)': whole('NIS2-SD'),
        'Art.21(2)(f)': whole('NIS2-AS'),
        'Art.21(2)(g)': whole('NIS2-CH'),
        'Art.21(2)(h)': whole('NIS2-CR'),
        'Art.21(2)(i)': whole('NIS2-HR'),
        'Art.21(2)(j)': whole('NIS2-AM'),
        'Art.23(1)': partOf('NIS2-RE'),
        'Art.23(2)': partOf('NIS2-RE'),
        'Art.23(3)': partOf('NIS2-RE'),
    },
};

/** Every family the table aligns. */
export const ALIGNED_FAMILIES: readonly string[] = Object.keys(LIBRARY_ROW_BY_CATALOGUE_CODE);

/** The catalogue codes of a family that stand for a differently coded library row. */
export function alignedCatalogueCodes(familyId: string): string[] {
    return Object.keys(LIBRARY_ROW_BY_CATALOGUE_CODE[familyId] ?? {});
}

/** The library row covering a catalogue requirement, when the codes alone do not say so. */
export function alignedLibraryRow(familyId: string, code: string): AlignedLibraryRow | null {
    return LIBRARY_ROW_BY_CATALOGUE_CODE[familyId]?.[code] ?? null;
}

/**
 * Every code whose requirement row a mapping report reads as `code`: its own
 * spellings, the library row covering it, and — for a library row — each
 * catalogue row it covers. Two articles under one library row are never each
 * other's.
 */
export function mappingReportCodes(familyId: string, code: string): string[] {
    const table = LIBRARY_ROW_BY_CATALOGUE_CODE[familyId] ?? {};
    const covered = Object.keys(table).filter((article) => table[article].code === code);
    const row = alignedLibraryRow(familyId, code);
    return [...requirementCodeSpellings(familyId, code), ...(row ? [row.code] : []), ...covered];
}
