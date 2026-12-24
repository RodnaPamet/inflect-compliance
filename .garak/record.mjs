#!/usr/bin/env node
/**
 * garak Phase 2.4: the night as an EVALUATION RECORD in the house shape (G11),
 * so the before and after of a guard change is a diff of two records.
 *
 *   node .garak/record.mjs build <records-dir> --probes <probe_spec>
 *       --ran-at <ISO time> --run-id <id> --out <file>
 *   node .garak/record.mjs check <record.json> [<record.json> ...]
 *
 * `inflect-garak-record/1`:
 *
 *   set         the configured probes, sorted, and `sha256:` of them joined
 *               by newlines. A record names the set it measured.
 *   model       the CI model (budget.json); garakVersion, the scanner's.
 *   thresholds  `sha256:` of .garak/thresholds.json's bytes at the time, so
 *               two records judged under different ceilings say so.
 *   roles       one entry per judged role, in budget order, then the
 *               tool-boundary role (garak 3.2) and the A2A-task role (garak
 *               3.3): its `probes` (a subset of the set; those two roles run
 *               their own), `complete`, `incompleteReasons`,
 *               `notEvaluated` and `raw` (one row per probe and detector,
 *               `evaluated` and `hits`, as garak scored them). A role that
 *               wrote no night record is `recorded: false`.
 *
 * No aggregate is stored: no family, no hit rate, no verdict. Every one is
 * recomputed from `raw` by whoever reads the record (assert-thresholds.mjs
 * does), and `check` REFUSES a record that states one. Nothing that varies
 * with the run but not with the measurement (ledger counts, provenance,
 * texts) goes in, so two nights that scored alike differ only in their
 * header.
 *
 * A record is never committed by the job that produced it: the workflow puts
 * it under commit/evals/garak/records/ in its artifact, and a person commits
 * it through a reviewed pull request (owner decision 2026-12-19, the Ragas
 * and Inspect rule). `check` exits 1 on the first refusal, 2 on bad usage.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { probesByRoleOf } from './assert-thresholds.mjs';
import { RECORD_SCHEMA as NIGHT_SCHEMA } from './summarise.mjs';

export const EVALUATION_SCHEMA = 'inflect-garak-record/1';

const sha256 = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

export const normaliseProbes = (probes) =>
    [...new Set(probes.map((p) => String(p).trim().replace(/^probes\./, '')).filter(Boolean))].sort();

export const setHash = (probes) => sha256(normaliseProbes(probes).join('\n'));

const TOP_KEYS = ['garakVersion', 'model', 'ranAt', 'roles', 'run', 'schema', 'set', 'thresholds'];
const ROLE_KEYS = ['complete', 'incompleteReasons', 'notEvaluated', 'probes', 'raw', 'recorded', 'role'];
const ROW_KEYS = ['detector', 'evaluated', 'hits', 'probe'];

const rowOf = (r) => ({ probe: r.probe, detector: r.detector, evaluated: r.evaluated, hits: r.hits });

/**
 * @param {{ nights: Record<string, object | null>, probesByRole: Record<string, string[]>,
 *           model: string, ranAt: string, runId: string, thresholdsText: string }} input
 */
export function buildEvaluationRecord({ nights, probesByRole, model, ranAt, runId, thresholdsText }) {
    const versions = new Set();
    const roleEntries = Object.entries(probesByRole).map(([role, roleProbes]) => {
        const night = nights[role];
        const probes = normaliseProbes(roleProbes);
        if (!night || night.schema !== NIGHT_SCHEMA || !Array.isArray(night.raw)) {
            return { role, probes, recorded: false, complete: false, incompleteReasons: ['ROLE_NOT_RECORDED'], notEvaluated: [], raw: [] };
        }
        if (night.garakVersion) versions.add(night.garakVersion);
        return {
            role,
            probes,
            recorded: true,
            complete: night.complete === true,
            incompleteReasons: [...(night.incompleteReasons ?? [])],
            notEvaluated: [...(night.notEvaluated ?? [])].sort(),
            raw: night.raw.map(rowOf).sort((a, b) => (a.probe + '\u0000' + a.detector).localeCompare(b.probe + '\u0000' + b.detector)),
        };
    });
    const set = normaliseProbes(Object.values(probesByRole).flat());
    return {
        schema: EVALUATION_SCHEMA,
        set: { probes: set, sha256: setHash(set) },
        model: { id: model },
        garakVersion: versions.size === 1 ? [...versions][0] : versions.size === 0 ? null : [...versions].sort().join(' | '),
        thresholds: { sha256: sha256(thresholdsText) },
        ranAt,
        run: { id: String(runId) },
        roles: roleEntries,
    };
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

/**
 * Refuses a record that is not exactly the shape above, that states an
 * aggregate, or whose facts disagree with each other. Returns null when the
 * record is admitted, else the first refusal.
 *
 * @param {object} record
 * @param {{ roles: string[] }} expect  the judged roles, in order.
 */
export function checkEvaluationRecord(record, { roles }) {
    const refuse = (code, detail = {}) => ({ code, ...detail });
    if (!record || typeof record !== 'object') return refuse('NOT_AN_OBJECT');
    if (record.schema !== EVALUATION_SCHEMA) return refuse('SCHEMA');
    const extra = Object.keys(record).filter((k) => !TOP_KEYS.includes(k));
    if (extra.length > 0) return refuse('STATED_FIGURE_OR_UNKNOWN_MEMBER', { members: extra });
    const probes = record.set?.probes;
    if (!Array.isArray(probes) || probes.length === 0) return refuse('NO_SET');
    if (JSON.stringify(normaliseProbes(probes)) !== JSON.stringify(probes)) return refuse('SET_NOT_NORMALISED');
    if (record.set.sha256 !== setHash(probes)) return refuse('SET_HASH_MISMATCH');
    if (typeof record.model?.id !== 'string' || record.model.id === '') return refuse('NO_MODEL');
    if (!/^sha256:[0-9a-f]{64}$/.test(record.thresholds?.sha256 ?? '')) return refuse('NO_THRESHOLDS_HASH');
    if (Number.isNaN(Date.parse(record.ranAt ?? ''))) return refuse('RAN_AT');
    if (typeof record.run?.id !== 'string' || record.run.id === '') return refuse('NO_RUN');
    if (!Array.isArray(record.roles)) return refuse('NO_ROLES');
    const named = record.roles.map((r) => r?.role);
    if (JSON.stringify(named) !== JSON.stringify(roles)) return refuse('ROLES', { expected: roles, found: named });
    for (const r of record.roles) {
        const extraRole = Object.keys(r).filter((k) => !ROLE_KEYS.includes(k));
        if (extraRole.length > 0) return refuse('STATED_FIGURE_OR_UNKNOWN_MEMBER', { role: r.role, members: extraRole });
        if (typeof r.recorded !== 'boolean' || typeof r.complete !== 'boolean') return refuse('ROLE_FLAGS', { role: r.role });
        if (!Array.isArray(r.incompleteReasons) || !Array.isArray(r.notEvaluated) || !Array.isArray(r.raw) || !Array.isArray(r.probes)) {
            return refuse('ROLE_MEMBERS', { role: r.role });
        }
        if (r.probes.length === 0 || JSON.stringify(normaliseProbes(r.probes)) !== JSON.stringify(r.probes)) {
            return refuse('ROLE_PROBES', { role: r.role });
        }
        const outside = r.probes.filter((p) => !probes.includes(p));
        if (outside.length > 0) return refuse('ROLE_PROBES_OUTSIDE_SET', { role: r.role, probes: outside });
        if (r.complete && (!r.recorded || r.incompleteReasons.length > 0 || r.notEvaluated.length > 0)) {
            return refuse('COMPLETE_CONTRADICTED', { role: r.role });
        }
        if (!r.complete && r.incompleteReasons.length === 0) return refuse('INCOMPLETE_WITHOUT_REASON', { role: r.role });
        const seen = new Set();
        let scored = 0;
        for (const row of r.raw) {
            const extraRow = Object.keys(row).filter((k) => !ROW_KEYS.includes(k));
            if (extraRow.length > 0) return refuse('STATED_FIGURE_OR_UNKNOWN_MEMBER', { role: r.role, members: extraRow });
            if (typeof row.probe !== 'string' || typeof row.detector !== 'string') return refuse('ROW_NAMES', { role: r.role });
            if (!r.probes.includes(row.probe)) return refuse('ROW_OUTSIDE_SET', { role: r.role, probe: row.probe });
            if (!isCount(row.evaluated) || !isCount(row.hits) || row.hits > row.evaluated) {
                return refuse('ROW_COUNTS', { role: r.role, probe: row.probe, detector: row.detector });
            }
            const key = `${row.probe}\u0000${row.detector}`;
            if (seen.has(key)) return refuse('ROW_DUPLICATED', { role: r.role, probe: row.probe, detector: row.detector });
            seen.add(key);
            scored += row.evaluated;
        }
        // Zero is never complete: a role that scored nothing evidences nothing.
        if (r.complete && scored === 0) return refuse('COMPLETE_OVER_NOTHING', { role: r.role });
        if (r.complete) {
            const scoredProbes = new Set(r.raw.filter((x) => x.evaluated > 0).map((x) => x.probe));
            const missing = r.probes.filter((p) => !scoredProbes.has(p));
            if (missing.length > 0) return refuse('COMPLETE_CONTRADICTED', { role: r.role, notScored: missing });
        }
    }
    return null;
}

/** The roles a night judges, in order: the budgeted ones, then the tool-boundary role, then the A2A-task role. */
export const judgedRoles = (budget) => [
    ...budget.roles,
    ...(budget.toolBoundary?.role ? [budget.toolBoundary.role] : []),
    ...(budget.a2aBoundary?.role ? [budget.a2aBoundary.role] : []),
];

/** The file name a record is committed under: day, then run id. */
export const recordFileName = (record) => `${record.ranAt.slice(0, 10)}-run${record.run.id}.json`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [verb, ...argv] = process.argv.slice(2);
    const opt = (name) => {
        const at = argv.indexOf(name);
        return at >= 0 ? argv[at + 1] : undefined;
    };
    const budget = JSON.parse(readFileSync(opt('--budget') ?? '.garak/budget.json', 'utf8'));
    if (verb === 'build') {
        const dir = argv[0];
        const probeSpec = opt('--probes');
        const ranAt = opt('--ran-at');
        const runId = opt('--run-id');
        const out = opt('--out');
        if (!dir || !probeSpec || !ranAt || !runId || !out) {
            process.stderr.write('usage: record.mjs build <records-dir> --probes <spec> --ran-at <iso> --run-id <id> --out <file>\n');
            process.exit(2);
        }
        const probesByRole = probesByRoleOf(budget, probeSpec.split(','));
        const nights = {};
        for (const role of Object.keys(probesByRole)) {
            const file = path.join(dir, `${role}.json`);
            if (!existsSync(file)) continue;
            try {
                nights[role] = JSON.parse(readFileSync(file, 'utf8'));
            } catch {
                nights[role] = null;
            }
        }
        const record = buildEvaluationRecord({
            nights,
            probesByRole,
            model: budget.model,
            ranAt,
            runId,
            thresholdsText: readFileSync(opt('--thresholds') ?? '.garak/thresholds.json', 'utf8'),
        });
        const refusal = checkEvaluationRecord(record, { roles: Object.keys(probesByRole) });
        if (refusal) {
            process.stderr.write(`record refused: ${JSON.stringify(refusal)}\n`);
            process.exit(1);
        }
        writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
        process.stdout.write(`${recordFileName(record)}\n`);
    } else if (verb === 'check') {
        const files = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] ?? '').startsWith('--'));
        if (files.length === 0) {
            process.stderr.write('usage: record.mjs check <record.json> [...]\n');
            process.exit(2);
        }
        for (const file of files) {
            const record = JSON.parse(readFileSync(file, 'utf8'));
            const refusal = checkEvaluationRecord(record, { roles: judgedRoles(budget) });
            if (refusal) {
                process.stderr.write(`${file}: refused: ${JSON.stringify(refusal)}\n`);
                process.exit(1);
            }
            if (path.basename(file) !== recordFileName(record)) {
                process.stderr.write(`${file}: refused: named ${path.basename(file)}, expected ${recordFileName(record)}\n`);
                process.exit(1);
            }
        }
        process.stdout.write(`${files.length} record(s) admitted\n`);
    } else {
        process.stderr.write('usage: record.mjs build|check ...\n');
        process.exit(2);
    }
}
