/**
 * Planning the move of a Started record onto a newer version of its
 * checklist (Islestone module A33b; Islestone's `src/lib/checklists/record-move.ts`,
 * sub-phase 4.5b, same licensor; its owner decision 468). Pure and client-safe: the
 * preview answers this plan, and `moveChecklistRecordToVersion` writes exactly
 * what it says, planned again under the record's lock.
 *
 * - **Results** go by `checkKey`. A live result whose key the new version has
 *   is **carried** (repointed, nothing of it changed); one whose key it lacks
 *   is **removed** (kept on its old version, read-only, not counted). A check
 *   the old version lacked is **new**. A carried result its new check refuses
 *   **needs a new answer** and is reported with what it lacks; it is carried
 *   all the same, and completion refuses until a person changes it.
 * - **Sign-offs** go by `sectionKey`. A signed section's sign-off **carries**
 *   only when the new version has a section of that key that still asks for a
 *   sign-off and whose `contentHash` equals the old section's; otherwise it is
 *   **withdrawn**. Every live row of the version left is superseded; every
 *   section of the new version that asks for a sign-off gets one row.
 * - **Signers.** A row that is not carried takes the signer the move's body
 *   names for its section; else the signer the old row named, when still
 *   eligible; else the checklist's suggestion, when eligible; else the move
 *   needs a signer named (zero is never complete).
 *
 * Results a former move removed are not the planner's: they stay where they
 * are.
 */
import { resultGaps, type RuledCheck } from './completion';
import type { CheckResultValueName, EvidenceCounts, ResultGap } from './record-types';

export interface MoveCheck extends RuledCheck {
    checkKey: string;
}

export interface MoveSection {
    id: string;
    sectionKey: string;
    signOffRequired: boolean;
    contentHash: string;
    /** The checklist's suggested signer (the new version's is the one read). */
    defaultSignerUserId: string | null;
    checks: readonly MoveCheck[];
}

export interface MoveVersion {
    sections: readonly MoveSection[];
}

/** A live result of the record, on the version it is leaving. */
export interface MoveResult {
    id: string;
    checkId: string;
    value: CheckResultValueName;
    hasWorkItem: boolean;
    evidence: EvidenceCounts;
}

/** A live sign-off row of the record, on the version it is leaving. */
export interface MoveSignOff {
    id: string;
    sectionId: string;
    signerUserId: string | null;
    signed: boolean;
}

export interface MoveInput {
    from: MoveVersion;
    to: MoveVersion;
    results: readonly MoveResult[];
    signOffs: readonly MoveSignOff[];
    /** The signers the move's body names, by the new version's `sectionKey`. */
    namedSigners: Readonly<Record<string, string>>;
    /** Who may sign in this project now, among everyone the plan could name. */
    eligibleSignerIds: ReadonlySet<string>;
}

export interface PlannedSignOff {
    /** The new version's section. */
    sectionId: string;
    sectionKey: string;
    /** The superseded row a carried sign-off copies. */
    carriedFromSignOffId: string | null;
    /** `null` only when `signerRequired` names the section. */
    signerUserId: string | null;
}

export interface MovePlan {
    carried: Array<{ resultId: string; fromCheckId: string; toCheckId: string }>;
    removed: Array<{ resultId: string; checkId: string }>;
    /** The new version's checks whose key the version left did not have. */
    newCheckIds: string[];
    needsNewAnswer: Array<{ resultId: string; toCheckId: string; gaps: ResultGap[] }>;
    /** Every live row of the version left. */
    supersededSignOffIds: string[];
    /** One row per section of the new version that asks for a sign-off. */
    signOffs: PlannedSignOff[];
    /** Signed sections whose sign-off does not carry, by the old section's key. */
    withdrawn: Array<{ signOffId: string; sectionKey: string; signerUserId: string | null }>;
    /** The new version's sections that still need a signer named. */
    signerRequired: string[];
}

/** The gaps a move reports: the ones only a person's new answer closes. */
const NEW_ANSWER_GAPS: ReadonlySet<ResultGap> = new Set(['NEEDS_NEW_ANSWER', 'WORK_ITEM_REQUIRED', 'EVIDENCE_REQUIRED']);

export function planChecklistRecordMove(input: MoveInput): MovePlan {
    const oldCheckKey = new Map<string, string>();
    for (const s of input.from.sections) for (const c of s.checks) oldCheckKey.set(c.id, c.checkKey);
    const newCheckByKey = new Map<string, MoveCheck>();
    for (const s of input.to.sections) for (const c of s.checks) newCheckByKey.set(c.checkKey, c);

    const carried: MovePlan['carried'] = [];
    const removed: MovePlan['removed'] = [];
    const needsNewAnswer: MovePlan['needsNewAnswer'] = [];
    for (const r of input.results) {
        const key = oldCheckKey.get(r.checkId);
        const target = key === undefined ? undefined : newCheckByKey.get(key);
        if (!target) {
            removed.push({ resultId: r.id, checkId: r.checkId });
            continue;
        }
        carried.push({ resultId: r.id, fromCheckId: r.checkId, toCheckId: target.id });
        const gaps = resultGaps(target, r).filter((g) => NEW_ANSWER_GAPS.has(g));
        if (gaps.length > 0) needsNewAnswer.push({ resultId: r.id, toCheckId: target.id, gaps });
    }
    const oldKeys = new Set(oldCheckKey.values());
    const newCheckIds = [...newCheckByKey.values()].filter((c) => !oldKeys.has(c.checkKey)).map((c) => c.id);

    const oldSectionById = new Map(input.from.sections.map((s) => [s.id, s]));
    const oldRowByKey = new Map<string, { row: MoveSignOff; section: MoveSection }>();
    for (const row of input.signOffs) {
        const section = oldSectionById.get(row.sectionId);
        if (section) oldRowByKey.set(section.sectionKey, { row, section });
    }

    const signOffs: PlannedSignOff[] = [];
    const signerRequired: string[] = [];
    const carriedKeys = new Set<string>();
    const eligible = (id: string | null | undefined): id is string => typeof id === 'string' && input.eligibleSignerIds.has(id);
    for (const section of input.to.sections) {
        if (!section.signOffRequired) continue;
        const old = oldRowByKey.get(section.sectionKey);
        if (old && old.row.signed && old.section.contentHash === section.contentHash) {
            carriedKeys.add(section.sectionKey);
            signOffs.push({ sectionId: section.id, sectionKey: section.sectionKey, carriedFromSignOffId: old.row.id, signerUserId: old.row.signerUserId });
            continue;
        }
        const named = input.namedSigners[section.sectionKey];
        const signer = named ?? (eligible(old?.row.signerUserId) ? old!.row.signerUserId : eligible(section.defaultSignerUserId) ? section.defaultSignerUserId : null);
        if (signer === null) signerRequired.push(section.sectionKey);
        signOffs.push({ sectionId: section.id, sectionKey: section.sectionKey, carriedFromSignOffId: null, signerUserId: signer });
    }

    const withdrawn: MovePlan['withdrawn'] = [];
    for (const [key, { row }] of oldRowByKey) {
        if (row.signed && !carriedKeys.has(key)) withdrawn.push({ signOffId: row.id, sectionKey: key, signerUserId: row.signerUserId });
    }

    return {
        carried,
        removed,
        newCheckIds,
        needsNewAnswer,
        supersededSignOffIds: input.signOffs.map((s) => s.id),
        signOffs,
        withdrawn,
        signerRequired,
    };
}
