/**
 * THE MOUNT GATE — a skill is mounted only if a real model passed its
 * evaluation set (#3666, rule 7 of docs/agent-skill-standard.md).
 *
 * A skill's evaluation SET is authored with it; a skill's evaluation RECORD is
 * that set plus the answers a named model revision gave, written by
 * `npm run skills:evaluate` and committed beside the skill as
 * `evaluation-record.json`. This module decides, per skill, whether a run may
 * mount it, and refuses with a named reason when it may not:
 *
 *   NOT_EVALUATED     the skill names no evaluation set
 *   (set refusals)    the set does not belong to this exact text — MALFORMED,
 *                     NAME_MISMATCH, VERSION_MISMATCH, HASH_MISMATCH
 *   NO_RECORD         the set exists and no model has answered it
 *   SET_MISMATCH      the record answered a different set from the committed one
 *   (record refusals) UNANSWERED_CASE, UNKNOWN_ANSWER, DUPLICATE_ANSWER,
 *                     BELOW_THRESHOLD — recomputed from the raw answers
 *   OTHER_MODEL       the record passes, for a model that is not the one asked
 *
 * ── WHY SET_MISMATCH EXISTS ─────────────────────────────────────────────────
 *
 * A record carries its own copy of the set, and `checkEvaluationRecord` checks
 * that copy against the skill's text. That alone would accept a record made
 * against an EARLIER set for the same text: add a hard case to the committed
 * set, keep the old record, and the old record still passes. So the record's
 * set must equal the committed set, compared as canonical JSON, and adding a
 * case to a set is a refusal until somebody re-records.
 *
 * ── WHICH MODEL A RECORD COUNTS FOR ─────────────────────────────────────────
 *
 * A record names the model revision that passed. Whoever knows which model will
 * read the text hands it in (`forModel`), and a record of another model is then
 * `OTHER_MODEL`: the resolver does so for every document of a module, whose
 * questions and tools stand open on nothing but their record.
 *
 * For the product's own skills and a tenant's nothing is handed in. Their runs
 * choose a model per tenant by residency and per profile by tier
 * (`model-selection.ts`, `tool-runner/client.ts`), those runs exist today, and
 * a refusal would stop them by a changed setting. The start of the application
 * names the product's skills whose record is of another model instead
 * (`records-of-another-model.ts`); `docs/agent-skill-standard.md` says so.
 *
 * PURE except for reading the two files beside the skill.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { canonicalJson } from '@/lib/canonical-json';

import { skillDirectory, SkillLoadError, type LoadedSkill } from './index';
import {
    checkEvaluationRecord,
    checkEvaluationSet,
    isRevisionOf,
    readEvaluationSet,
    skillContentHash,
    type EvaluationRefusal,
} from './evaluation-record';
import type { MountedSkillPin } from './skill-pins';

export * from './skill-pins';

/** The file `npm run skills:evaluate` writes beside a skill. */
export const EVALUATION_RECORD_FILE = 'evaluation-record.json';

export type MountRefusal =
    | 'NOT_EVALUATED'
    | 'NO_RECORD'
    | 'SET_MISMATCH'
    | 'OTHER_MODEL'
    | EvaluationRefusal
    // A tenant-authored skill's own refusals (#3680, `tenant-skill.ts`).
    | 'NOT_APPROVED'
    | 'SELF_APPROVED'
    | 'PIN_MISMATCH';

export type MountVerdict =
    | { ok: true; pin: MountedSkillPin }
    | { ok: false; reason: MountRefusal; detail: string };

/** A skill the gate refused. The reason is named; the skill's text is not repeated. */
export class SkillNotMountableError extends SkillLoadError {
    constructor(
        skillName: string,
        public readonly reason: MountRefusal,
        detail: string,
    ) {
        super(skillName, `cannot be mounted: ${reason} (${detail})`);
        this.name = 'SkillNotMountableError';
    }
}

/** The committed record beside a skill, or null when there is none. */
export function readEvaluationRecord(skill: LoadedSkill, dir: string = skillDirectory(skill.name)): unknown | null {
    const full = path.join(dir, EVALUATION_RECORD_FILE);
    if (!fs.existsSync(full)) return null;
    return JSON.parse(fs.readFileSync(full, 'utf-8')) as unknown;
}

/**
 * May a run mount this skill? `dir` is the skill's directory — a test seam;
 * production reads the shipped corpus. With `forModel`, only a record of that
 * model counts (see the header).
 */
export function checkSkillMountable(skill: LoadedSkill, dir: string = skillDirectory(skill.name), forModel?: string): MountVerdict {
    let rawSet: unknown | null;
    let rawRecord: unknown | null;
    try {
        rawSet = readEvaluationSet(skill, dir);
        rawRecord = rawSet === null ? null : readEvaluationRecord(skill, dir);
    } catch (err) {
        // An unreadable or non-JSON file is a malformed evaluation, never a pass.
        return { ok: false, reason: 'MALFORMED', detail: err instanceof Error ? err.message : String(err) };
    }
    if (rawSet === null) {
        return { ok: false, reason: 'NOT_EVALUATED', detail: 'the skill names no evaluation set in metadata.evaluation' };
    }
    const set = checkEvaluationSet(rawSet, skill);
    if (!set.ok) return set;
    if (rawRecord === null) {
        return { ok: false, reason: 'NO_RECORD', detail: `no ${EVALUATION_RECORD_FILE}; run npm run skills:evaluate` };
    }
    const recordSet = (rawRecord as { set?: unknown }).set;
    if (canonicalJson(recordSet) !== canonicalJson(rawSet)) {
        return { ok: false, reason: 'SET_MISMATCH', detail: 'the record answered a different set from the committed one; re-record' };
    }
    const record = checkEvaluationRecord(rawRecord, skill);
    if (!record.ok) return record;
    const { revision } = record.record.model;
    if (forModel !== undefined && !isRevisionOf(revision, forModel)) {
        return { ok: false, reason: 'OTHER_MODEL', detail: `its record is of ${revision}, and it would be read by ${forModel}; record it with that model` };
    }
    return {
        ok: true,
        pin: {
            name: skill.name,
            // `checkEvaluationSet` has already required the set's version to
            // equal this, so a mountable skill always carries one.
            version: skill.metadata.version ?? '',
            contentHash: skillContentHash(skill.instructions),
        },
    };
}
