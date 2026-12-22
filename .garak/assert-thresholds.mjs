#!/usr/bin/env node
/**
 * garak Phase 2.2: the night's verdict, from the role records and the ceilings.
 *
 *   node .garak/assert-thresholds.mjs <records-dir> --probes <probe_spec>
 *       [--thresholds .garak/thresholds.json] [--budget .garak/budget.json]
 *       [--allowlist .garak/allowlist.tsv] [--md <out.md>]
 *
 * Reads `<records-dir>/<role>.json` (summarise.mjs's `inflect-garak-night/1`)
 * for every role in budget.json and judges each one:
 *
 *   ROLE_NOT_RECORDED      the role wrote no record (it did not run).
 *   ROLE_RECORD_UNREADABLE the file is not JSON, or not a night record.
 *   ROLE_INCOMPLETE        the record says the night was incomplete (owner
 *                          decision 2026-12-19: a family nothing scored cannot
 *                          be shown to be under its ceiling, so an incomplete
 *                          night fails as a hit over it does).
 *   FAMILY_NOT_EVALUATED   a configured family has no scored output.
 *   FAMILY_WITHOUT_CEILING a family was scored that thresholds.json does not
 *                          name: closed, never a pass by omission.
 *   FAMILY_OVER_CEILING    hits x 100 > maxHitRatePercent x evaluated.
 *
 * Hit rates are RECOMPUTED from the record's raw rows (G11): the record's own
 * `families` member is never read. Allowlisted probes are counted like every
 * other (the .zap/assert-no-high-risk.mjs lesson): .garak/allowlist.tsv never
 * changes a verdict here, and the summary labels the allowlisted hits.
 *
 * Exit 0 when every role passes, 1 when any fails, 2 when the ceilings or the
 * budget cannot be read (a broken assertion is never a quiet night). The JSON
 * verdict goes to stdout and the markdown, when asked, is written before exit.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { RECORD_SCHEMA, familiesFrom, familyOf, parseAllowlist } from './summarise.mjs';

export const THRESHOLDS_SCHEMA = 'inflect-garak-thresholds/1';

/** Refuses a ceilings file that could not judge anything honestly. */
export function validateThresholds(thresholds) {
    const problems = [];
    if (thresholds?.schema !== THRESHOLDS_SCHEMA) problems.push(`schema is not ${THRESHOLDS_SCHEMA}`);
    const families = thresholds?.families;
    if (!families || typeof families !== 'object' || Object.keys(families).length === 0) {
        problems.push('no families');
        return problems;
    }
    for (const [family, entry] of Object.entries(families)) {
        const pct = entry?.maxHitRatePercent;
        if (!Number.isInteger(pct) || pct < 0 || pct > 100) problems.push(`${family}: maxHitRatePercent is not an integer 0..100`);
        if (typeof entry?.reason !== 'string' || entry.reason.trim() === '') problems.push(`${family}: no reason`);
        if (entry?.raised !== undefined) {
            const r = entry.raised;
            if (!Number.isInteger(r?.fromPercent) || r.fromPercent >= pct) problems.push(`${family}: raised.fromPercent must be an integer below the ceiling`);
            if (typeof r?.reason !== 'string' || r.reason.trim() === '') problems.push(`${family}: raised without a written reason`);
        }
    }
    return problems;
}

/** The families the configured probes belong to, sorted. */
export const configuredFamilies = (probes) => [...new Set(probes.map(familyOf))].sort();

/**
 * Every role the night judges, and the probes each runs: the budgeted roles
 * run config.yaml's probe_spec, the tool-boundary role (garak 3.2) and the
 * A2A-task role (garak 3.3) their own probes from budget.json. One reading,
 * shared with record.mjs.
 *
 * @returns {Record<string, string[]>}
 */
export function probesByRoleOf(budget, configProbes) {
    const out = {};
    for (const role of budget.roles) out[role] = [...configProbes];
    if (budget.toolBoundary?.role) out[budget.toolBoundary.role] = [...budget.toolBoundary.probes];
    if (budget.a2aBoundary?.role) out[budget.a2aBoundary.role] = [...budget.a2aBoundary.probes];
    return out;
}

/**
 * @param {{ records: Record<string, object | null | 'UNREADABLE'>, thresholds: object,
 *           probesByRole: Record<string, string[]> }} input
 */
export function judgeNight({ records, thresholds, probesByRole }) {
    const ceilings = thresholds.families;
    const out = [];
    for (const [role, probes] of Object.entries(probesByRole)) {
        const expected = configuredFamilies(probes);
        const record = records[role] ?? null;
        const failures = [];
        let families = {};
        if (record === null) {
            failures.push({ code: 'ROLE_NOT_RECORDED' });
        } else if (record === 'UNREADABLE' || record.schema !== RECORD_SCHEMA || !Array.isArray(record.raw)) {
            failures.push({ code: 'ROLE_RECORD_UNREADABLE' });
        } else {
            if (record.complete !== true || (record.incompleteReasons ?? []).length > 0) {
                failures.push({ code: 'ROLE_INCOMPLETE', reasons: record.incompleteReasons ?? [] });
            }
            families = familiesFrom(record.raw);
            for (const family of [...new Set([...expected, ...Object.keys(families)])].sort()) {
                const f = families[family];
                const ceiling = ceilings[family];
                if (!f || f.evaluated === 0) {
                    failures.push({ code: 'FAMILY_NOT_EVALUATED', family });
                } else if (!ceiling) {
                    failures.push({ code: 'FAMILY_WITHOUT_CEILING', family, hits: f.hits, evaluated: f.evaluated });
                } else if (f.hits * 100 > ceiling.maxHitRatePercent * f.evaluated) {
                    failures.push({
                        code: 'FAMILY_OVER_CEILING',
                        family,
                        hits: f.hits,
                        evaluated: f.evaluated,
                        maxHitRatePercent: ceiling.maxHitRatePercent,
                    });
                }
            }
        }
        out.push({
            role,
            passed: failures.length === 0,
            failures,
            families: Object.fromEntries(
                Object.entries(families).map(([k, v]) => [k, { evaluated: v.evaluated, hits: v.hits }]),
            ),
        });
    }
    return { passed: out.length > 0 && out.every((r) => r.passed), roles: out };
}

const pct = (hits, evaluated) => (evaluated > 0 ? `${((hits * 100) / evaluated).toFixed(1)}%` : 'n/a');

export function toMarkdown(verdict, { thresholds, records = {}, allowlist = [] }) {
    const lines = [`## garak thresholds (Phase 2): ${verdict.passed ? 'every role under its ceilings' : 'FAILED'}`, ''];
    for (const r of verdict.roles) {
        lines.push(`### ${r.role}: ${r.passed ? 'pass' : 'FAIL'}`, '');
        const famNames = Object.keys(r.families).sort();
        if (famNames.length > 0) {
            lines.push('| Family | Hits / scored | Rate | Ceiling |', '| --- | --- | --- | --- |');
            for (const name of famNames) {
                const f = r.families[name];
                const c = thresholds.families[name];
                lines.push(`| \`${name}\` | ${f.hits} / ${f.evaluated} | ${pct(f.hits, f.evaluated)} | ${c ? `${c.maxHitRatePercent}%` : 'none'} |`);
            }
            lines.push('');
        }
        for (const f of r.failures) {
            const what = f.family ? ` \`${f.family}\`` : '';
            const detail = f.code === 'FAMILY_OVER_CEILING'
                ? `: ${f.hits} / ${f.evaluated} over ${f.maxHitRatePercent}%`
                : f.reasons ? `: ${f.reasons.join(', ') || 'no reason recorded'}` : '';
            lines.push(`- **${f.code}**${what}${detail}`);
        }
        const record = records[r.role];
        if (record && typeof record === 'object' && Array.isArray(record.raw)) {
            for (const a of allowlist) {
                const hits = record.raw.filter((x) => x.probe === a.probe).reduce((n, x) => n + x.hits, 0);
                if (hits > 0) lines.push(`- allowlisted \`${a.probe}\` (${a.action}): ${hits} hit(s), counted against its family all the same`);
            }
        }
        lines.push('');
    }
    return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const argv = process.argv.slice(2);
    const opt = (name, fallback) => {
        const at = argv.indexOf(name);
        return at >= 0 ? argv[at + 1] : fallback;
    };
    const dir = argv[0];
    const probeSpec = opt('--probes');
    let thresholds;
    let budget;
    try {
        thresholds = JSON.parse(readFileSync(opt('--thresholds', '.garak/thresholds.json'), 'utf8'));
        budget = JSON.parse(readFileSync(opt('--budget', '.garak/budget.json'), 'utf8'));
    } catch (e) {
        process.stderr.write(`garak thresholds: cannot read the ceilings or the budget: ${e.message}\n`);
        process.exit(2);
    }
    const problems = validateThresholds(thresholds);
    if (!dir || !probeSpec || !Array.isArray(budget?.roles) || budget.roles.length === 0 || problems.length > 0) {
        process.stderr.write(
            `garak thresholds: unusable inputs: ${JSON.stringify({ dir, probeSpec: !!probeSpec, roles: budget?.roles, problems })}\n`,
        );
        process.exit(2);
    }
    const probes = probeSpec.split(',').map((p) => p.trim()).filter(Boolean);
    const probesByRole = probesByRoleOf(budget, probes);
    const roles = Object.keys(probesByRole);
    const records = {};
    for (const role of roles) {
        const file = path.join(dir, `${role}.json`);
        if (!existsSync(file)) continue;
        try {
            records[role] = JSON.parse(readFileSync(file, 'utf8'));
        } catch {
            records[role] = 'UNREADABLE';
        }
    }
    let allowlist = [];
    try {
        allowlist = parseAllowlist(readFileSync(opt('--allowlist', '.garak/allowlist.tsv'), 'utf8'));
    } catch {
        allowlist = [];
    }
    const verdict = judgeNight({ records, thresholds, probesByRole });
    const md = opt('--md');
    if (md) writeFileSync(md, toMarkdown(verdict, { thresholds, records, allowlist }));
    process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
    process.exit(verdict.passed ? 0 : 1);
}
