/**
 * #6016 — WHICH PART OF A RELIANCE PACK SUPPORTS EACH AUDITING STANDARD'S EVALUATION.
 *
 * An external auditor deciding whether to rely on the auditor agent's
 * workpapers judges them under four International Standards on Auditing (ISAs,
 * issued by the IAASB): ISA 610 (using the work of internal auditors), ISA 500
 * (audit evidence), ISA 530 (audit sampling) and ISA 230 (audit documentation).
 * This module names, for each, what the auditor evaluates and which fields of
 * the pack are designed to support that evaluation, so the auditor does not
 * have to work it out from the snapshot's shape. See
 * `docs/isa-integration-design.md`, Track 2.
 *
 * Four rules, each one an edit away from being undone:
 *
 *   1. NUMBERS AND PARAPHRASE ONLY (owner decision 2026-11-28). The ISAs are
 *      copyright IFAC. A standard is named by its number and a short factual
 *      title; what it evaluates is our own paraphrase. No requirement or
 *      application-material text is reproduced.
 *   2. NEVER "CONFORMS TO". Only an auditor applies an ISA. The block says the
 *      pack is "designed to support an auditor's evaluation under" a standard,
 *      and whether to rely stays the auditor's conclusion, as the pack's limits
 *      already say.
 *   3. EVERY POINTER RESOLVES. Each basis names the snapshot fields that carry
 *      it (`summary.…` on the summary item, `control.…` on a control item, `[]`
 *      for every element of a list). A unit test walks every path against a
 *      planned pack, so a field the planner renames fails rather than leaving
 *      the auditor a pointer to nothing.
 *   4. LIMITS ARE COPIED, NEVER INVENTED. An entry lists only the pack limits
 *      this pack actually carries that bear on that standard. With none, the
 *      list is empty; it never reads as a clean bill.
 *
 * Pure and client-safe: no Prisma, no clock, no Node built-in. The planner
 * (`audit-reliance.ts`) calls it with the pack's limits.
 */

export const RELIANCE_STANDARD_IDS = ['ISA_610', 'ISA_500', 'ISA_530', 'ISA_230'] as const;
export type RelianceStandardId = (typeof RELIANCE_STANDARD_IDS)[number];

/** One part of the pack, and the fields that carry it. */
export interface RelianceStandardBasis {
    readonly id: string;
    readonly statement: string;
    /** `summary.<path>` or `control.<path>`; `[]` marks every element of a list. */
    readonly supportedBy: readonly string[];
}

export interface RelianceStandardEntry {
    readonly standard: RelianceStandardId;
    /** The standard's number and short title. */
    readonly reference: string;
    /** What the auditor evaluates under it, in our own words. */
    readonly evaluates: string;
    readonly bases: readonly RelianceStandardBasis[];
    /** The limits this pack carries that bear on this standard. */
    readonly packLimits: readonly string[];
}

export interface RelianceStandardsBlock {
    readonly statement: string;
    readonly entries: readonly RelianceStandardEntry[];
}

export const RELIANCE_STANDARDS_STATEMENT =
    'Each entry names a standard an external auditor applies when deciding whether to rely on these workpapers, ' +
    'and the parts of this pack designed to support that evaluation. Whether to rely is the auditor’s conclusion; ' +
    'nothing here states that the pack, the tenant or Inflect meets any standard.';

interface StandardDefinition {
    readonly reference: string;
    readonly evaluates: string;
    readonly bases: readonly RelianceStandardBasis[];
    /** The pack limits that bear on this standard, when the pack carries them. */
    readonly bearingLimits: readonly string[];
}

const STANDARDS: Readonly<Record<RelianceStandardId, StandardDefinition>> = {
    ISA_610: {
        reference: 'ISA 610 (Revised 2013), Using the Work of Internal Auditors',
        evaluates:
            'Whether the work can be used: the objectivity of those who did it, their competence, and whether ' +
            'they applied a systematic and disciplined approach.',
        bases: [
            {
                id: 'AUDITOR_INDEPENDENCE',
                statement:
                    'The auditor agent is owned by a second-line member who owns none of the agents its procedures ' +
                    'examine; an auditor that is not independent records no workpaper.',
                supportedBy: ['summary.scope', 'control.reliance.procedures'],
            },
            {
                id: 'THIRD_LINE_REVIEW',
                statement:
                    'Each workpaper drawn is reviewed by an active third-line member who does not own the auditor ' +
                    'agent; the database refuses any other assignee or answerer.',
                supportedBy: ['control.reliance.workpapers[].sampling.state', 'control.reliance.workpapers[].sampling.unassignedReason'],
            },
            {
                id: 'REPERFORMANCE_AGREEMENT',
                statement:
                    'Internal audit’s re-performance agreement rate over concluded reviews, with its definition, ' +
                    'population and exclusions; no concluded review is no rate.',
                supportedBy: ['summary.agreement', 'summary.definitions', 'control.reliance.sampling'],
            },
            {
                id: 'APPROVED_PROCEDURES',
                statement:
                    'The procedures follow a versioned catalogue, and the pack states the standing of every version ' +
                    'its workpapers were written under.',
                supportedBy: ['summary.catalogue.byVersion', 'summary.catalogue.statement'],
            },
        ],
        bearingLimits: [
            'CATALOGUE_NOT_APPROVED_BY_INTERNAL_AUDIT',
            'CATALOGUE_NOT_AGREED_BY_PROVIDER',
            'NO_CONCLUDED_REVIEW',
        ],
    },
    ISA_500: {
        reference: 'ISA 500, Audit Evidence',
        evaluates:
            'Whether the evidence is sufficient and appropriate, including whether information produced by the ' +
            'entity is complete and accurate enough for the auditor’s purpose.',
        bases: [
            {
                id: 'POPULATION_DIGEST',
                statement:
                    'Each workpaper records its population count and a SHA-256 digest over the procedure, the period ' +
                    'and the sorted unit ids, so the population it tested can be re-derived from stored rows.',
                supportedBy: ['control.reliance.workpapers[].populationCount', 'control.reliance.workpapers[].populationDigest'],
            },
            {
                id: 'CONCLUSION_AND_BASIS',
                statement:
                    'Each workpaper states its conclusion and the coded basis it was reached on, and its exceptions.',
                supportedBy: [
                    'control.reliance.workpapers[].conclusion',
                    'control.reliance.workpapers[].conclusionBasis',
                    'control.reliance.workpapers[].exceptionCount',
                ],
            },
            {
                id: 'CONTROL_ATTRIBUTION',
                statement:
                    'Each workpaper is attributed to the control its test run was on, or marked as attributed through ' +
                    'its procedure’s one live plan when that run is gone.',
                supportedBy: ['control.reliance.workpapers[].attribution', 'control.mappedRequirements'],
            },
        ],
        bearingLimits: ['PROCEDURE_WITHOUT_CONTROL'],
    },
    ISA_530: {
        reference: 'ISA 530, Audit Sampling',
        evaluates:
            'Whether the sample was designed and selected so that every unit had a chance of selection, whether ' +
            'its size was enough, and how deviations found in it were evaluated.',
        bases: [
            {
                id: 'KEYED_SAMPLE',
                statement:
                    'Each workpaper’s sample is drawn by a keyed sampler from an epoch fixed by its procedure and ' +
                    'period, at a size set by a stated rule: 10% of the population, at least one and at most 25, ' +
                    'or a larger size the second line sets, never more than the population.',
                supportedBy: ['control.reliance.workpapers[].sampleSize', 'control.reliance.workpapers[].populationCount'],
            },
            {
                id: 'REVIEW_DRAW',
                statement:
                    'Internal audit’s draw of workpapers re-derives from the epoch, the workpaper id and the rate in ' +
                    'force, each of which the review records with its seed fingerprint.',
                supportedBy: [
                    'control.reliance.workpapers[].sampling.samplePercent',
                    'control.reliance.workpapers[].sampling.samplingEpoch',
                    'control.reliance.workpapers[].sampling.seedFingerprint',
                ],
            },
            {
                id: 'DEVIATIONS_NOT_NETTED',
                statement:
                    'A deviation is counted, never netted: a workpaper concludes PASS only with a non-empty population, ' +
                    'its whole sample tested and no exception.',
                supportedBy: ['control.reliance.workpapers[].exceptionCount', 'control.reliance.workpapers[].conclusion'],
            },
        ],
        bearingLimits: [],
    },
    ISA_230: {
        reference: 'ISA 230, Audit Documentation',
        evaluates:
            'Whether the documentation lets an experienced auditor with no previous connection understand the work ' +
            'done, the evidence obtained and the conclusions reached, and when and by whom it was reviewed.',
        bases: [
            {
                id: 'WRITE_ONCE_WORKPAPER',
                statement:
                    'A workpaper is written once, with its test run, and records its period, population, sample, ' +
                    'item outcomes and conclusion; the database refuses any later change but one-way stamps.',
                supportedBy: ['control.reliance.workpapers[].periodLabel', 'control.reliance.workpapers[].id'],
            },
            {
                id: 'REVIEW_RECORD',
                statement:
                    'Internal audit’s answer is written once by the assigned reviewer, as codes rather than prose, with ' +
                    'when the workpaper was drawn and when it was answered.',
                supportedBy: [
                    'control.reliance.workpapers[].sampling.dissentCodes',
                    'control.reliance.workpapers[].sampling.sampledAt',
                    'control.reliance.workpapers[].sampling.reviewedAt',
                ],
            },
            {
                id: 'CATALOGUE_VERSION',
                statement: 'Each workpaper names the catalogue version it was written under.',
                supportedBy: ['control.reliance.workpapers[].catalogueVersion', 'summary.catalogue.versions'],
            },
        ],
        bearingLimits: [],
    },
};

/** The block for a pack carrying `packLimits`. */
export function relianceStandardsFor(packLimits: readonly string[]): RelianceStandardsBlock {
    const carried = new Set(packLimits);
    return {
        statement: RELIANCE_STANDARDS_STATEMENT,
        entries: RELIANCE_STANDARD_IDS.map((standard) => {
            const def = STANDARDS[standard];
            return {
                standard,
                reference: def.reference,
                evaluates: def.evaluates,
                bases: def.bases.map((b) => ({ ...b, supportedBy: [...b.supportedBy] })),
                packLimits: def.bearingLimits.filter((l) => carried.has(l)),
            };
        }),
    };
}
