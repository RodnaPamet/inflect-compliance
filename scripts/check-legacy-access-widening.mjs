#!/usr/bin/env node
/**
 * A pull request that WIDENS what a legacy workspace reaches says so, row by
 * row (Inflect Business, module-boundary checks).
 *
 * `docs/inflect-business/legacy-access-baseline.tsv` (P00, #6347) records, for
 * every page, every method of every API route, every side door and every
 * tenant role, what the gates admit for each legacy workspace profile
 * (ungrouped, Compliance, audit firm). Its own header asks that "a pull
 * request that adds or changes a row says why, row by row", and the Jest test
 * beside it only proves the file is current: a regenerated file passes it
 * whatever moved. Whether a PR explained the move is a question about the
 * PR's DESCRIPTION, which no Jest suite can read. So, as for the
 * rollback-analysis gate, a workflow step makes the check.
 *
 * Two rules, and the second is the one the module work depends on:
 *
 *   1. WIDENING IS DECLARED. A row present on both sides whose answer for a
 *      profile moves towards admission (REFUSE or N/A → ADMIT → UNGATED) is a
 *      widening. The description carries a "Legacy access changes" heading,
 *      and every widened row's id is written in that section. Narrowing, new
 *      rows of legacy routes and removed rows are reported, never required:
 *      a new GRC route inherits its prefix's edition rule, and requiring a
 *      list for every new route would make the list noise nobody reads.
 *
 *   2. A MODULE ROUTE NEVER REACHES A LEGACY WORKSPACE. A row whose key is a
 *      CRM or ERP path (the same rule as `local/module-boundaries`, read from
 *      `eslint-rules/module-boundaries.js`), that is NEW in this PR or WIDENED
 *      by it, and that reads ADMIT or UNGATED for a profile without that
 *      module, FAILS whatever the description says. That is the deny-by-default
 *      module gate (P01) seen from its result: a CRM route admitted to a
 *      Compliance workspace is the leak, not a change to explain. The
 *      reserved-root probe rows read ADMIT until P01 lands; they are in the
 *      base, unchanged, and so judged by neither rule — the gate never fails a
 *      PR for a row it did not move.
 *
 * Every profile column must be classified in PROFILE_MODULES. A column the
 * script does not know FAILS: a new profile (a CRM workspace, say) changes
 * which rows may admit it, and reading it as legacy or as all-modules would
 * each be a guess.
 *
 * Usage:
 *   node scripts/check-legacy-access-widening.mjs <body-file> --base <base tsv> --head <head tsv> [--base-absent]
 *   node scripts/check-legacy-access-widening.mjs --self-test
 *
 * Exit 0 when nothing undeclared widened, 1 when it did (or an input could not
 * be read), 2 on a usage error.
 */
import { readFileSync } from 'node:fs';
import boundaries from '../eslint-rules/module-boundaries.js';

const { modulesOfPath } = boundaries;

/**
 * The modules each profile column's workspaces hold. The three legacy profiles
 * hold none. A profile added to the baseline is classified here in the same
 * diff, with the modules its workspaces are entitled to.
 */
const PROFILE_MODULES = {
    ungrouped: [],
    compliance: [],
    'audit-firm': [],
};

/** Towards admission: REFUSE and N/A admit nobody; UNGATED leaves no gate at all. */
const RANK = { REFUSE: 0, 'N/A': 0, ADMIT: 1, UNGATED: 2 };
const ID_COLUMNS = ['surface', 'key', 'method'];
const PAGE_METHOD = '-';

/** The baseline row id, as `baselineRowId` in tests/helpers/module-ownership.ts spells it. */
export function rowId(surface, key, method) {
    return method === PAGE_METHOD ? `${surface}:${key}` : `${surface}:${key} ${method}`;
}

/**
 * Parses a baseline. Throws on anything it cannot vouch for: no header, a
 * header that does not start with the id columns, an unclassified profile, a
 * value outside the four, a short row, a duplicate id. `allowEmpty` admits a
 * file with no header at all (the base of the PR that adds the baseline).
 */
export function parseBaseline(text, { allowEmpty = false } = {}) {
    const lines = String(text).split('\n').filter((l) => l !== '' && !l.startsWith('#'));
    if (lines.length === 0) {
        if (allowEmpty) return { profiles: [], rows: new Map() };
        throw new Error('the baseline has no header row');
    }
    const header = lines[0].split('\t');
    if (ID_COLUMNS.some((c, i) => header[i] !== c)) {
        throw new Error(`the baseline header must start with ${ID_COLUMNS.join(', ')}; it reads ${header.slice(0, 3).join(', ')}`);
    }
    const profiles = header.slice(ID_COLUMNS.length);
    const unknown = profiles.filter((p) => !Object.hasOwn(PROFILE_MODULES, p));
    if (unknown.length) {
        throw new Error(
            `profile column(s) ${unknown.join(', ')} are not classified: add each to PROFILE_MODULES in ` +
                'scripts/check-legacy-access-widening.mjs with the modules its workspaces hold',
        );
    }
    const rows = new Map();
    for (const line of lines.slice(1)) {
        const cells = line.split('\t');
        if (cells.length !== header.length) throw new Error(`a row has ${cells.length} cells, the header ${header.length}: ${line}`);
        const [surface, key, method, ...values] = cells;
        const id = rowId(surface, key, method);
        if (rows.has(id)) throw new Error(`row ${id} appears twice`);
        const decisions = {};
        profiles.forEach((p, i) => {
            if (!Object.hasOwn(RANK, values[i])) throw new Error(`row ${id} reads "${values[i]}" for ${p}; expected ${Object.keys(RANK).join(', ')}`);
            decisions[p] = values[i];
        });
        rows.set(id, { key, decisions });
    }
    return { profiles, rows };
}

/** Profiles whose answer for this module row admits a workspace that does not hold the module. */
function foreignAdmissions(row, profiles, onlyThese) {
    const modules = modulesOfPath(row.key);
    if (modules.length === 0) return [];
    return profiles.filter(
        (p) =>
            (!onlyThese || onlyThese.includes(p)) &&
            RANK[row.decisions[p]] > 0 &&
            !modules.every((m) => PROFILE_MODULES[p].includes(m)),
    );
}

/** Compares two parsed baselines. Pure: the decision, nothing printed. */
export function compareBaselines(base, head) {
    const shared = head.profiles.filter((p) => base.profiles.includes(p));
    const widened = [];
    const narrowed = [];
    const leaks = [];
    const added = [];
    const removed = [...base.rows.keys()].filter((id) => !head.rows.has(id));
    for (const [id, row] of head.rows) {
        const before = base.rows.get(id);
        if (!before) {
            added.push(id);
            const foreign = foreignAdmissions(row, head.profiles);
            if (foreign.length) leaks.push({ id, profiles: foreign, change: 'new row' });
            continue;
        }
        const moves = [];
        for (const p of shared) {
            const a = before.decisions[p];
            const b = row.decisions[p];
            if (RANK[b] > RANK[a]) moves.push({ profile: p, from: a, to: b });
            else if (RANK[b] < RANK[a]) narrowed.push(`${id} ${p}: ${a} → ${b}`);
        }
        if (moves.length === 0) continue;
        widened.push({ id, moves });
        const foreign = foreignAdmissions(row, head.profiles, moves.map((m) => m.profile));
        if (foreign.length) leaks.push({ id, profiles: foreign, change: 'widened' });
    }
    return { widened, narrowed, leaks, added, removed };
}

const SECTION_HEADING = /^\s{0,3}(#{1,6})\s*.*\blegacy[\s-]+access\b.*$/im;

/** The text under the "Legacy access …" heading, up to the next heading of its level or higher; null without one. */
export function declarationSection(body) {
    const text = String(body ?? '');
    const m = SECTION_HEADING.exec(text);
    if (!m) return null;
    const level = m[1].length;
    const rest = text.slice(m.index + m[0].length);
    const end = new RegExp(`^\\s{0,3}#{1,${level}}\\s`, 'm').exec(rest);
    // Escaped brackets (`\[probe\]`) read as the id they spell.
    return (end ? rest.slice(0, end.index) : rest).replace(/\\([[\]])/g, '$1');
}

/**
 * Whether the section names this exact id: bounded on both sides, so
 * `page:access-reviews/[reviewId]` does not also declare `page:access-reviews`,
 * nor `org-page:x` declare `page:x`.
 */
const ID_CHAR = /[A-Za-z0-9_.\-/[\]:]/;
function namesId(section, id) {
    for (let at = section.indexOf(id); at >= 0; at = section.indexOf(id, at + 1)) {
        const before = at === 0 ? '' : section[at - 1];
        const after = section[at + id.length] ?? '';
        if (!ID_CHAR.test(before) && !ID_CHAR.test(after)) return true;
    }
    return false;
}

/** The widened row ids the description does not list in its section. */
export function undeclared(widened, body) {
    const section = declarationSection(body);
    if (section === null) return widened.map((w) => w.id);
    return widened.map((w) => w.id).filter((id) => !namesId(section, id));
}

if (process.argv.includes('--self-test')) {
    const H = 'surface\tkey\tmethod\tungrouped\tcompliance\taudit-firm';
    const tsv = (...rows) => ['# comment', H, ...rows, ''].join('\n');
    const parse = (t, o) => parseBaseline(t, o);
    const cmp = (a, b) => compareBaselines(parse(a), parse(b));
    const throws = (fn) => {
        try {
            fn();
            return false;
        } catch {
            return true;
        }
    };
    const base = tsv('page\tcontrols\t-\tADMIT\tADMIT\tREFUSE', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE');
    const widenOne = tsv('page\tcontrols\t-\tADMIT\tADMIT\tADMIT', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE');
    const widenTwo = tsv('page\tcontrols\t-\tADMIT\tADMIT\tADMIT', 'api\tcontrols\tGET\tADMIT\tADMIT\tADMIT', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE');
    const declared = '## Summary\nx\n\n## Legacy access changes\n- `page:controls` — the audit firm reads controls now.\n';
    const T = [
        ['an unchanged baseline widens nothing', cmp(base, base).widened.length, 0],
        ['narrowing is not widening', cmp(widenOne, base).widened.length, 0],
        ['narrowing is reported', cmp(widenOne, base).narrowed.length, 1],
        ['REFUSE → ADMIT widens', cmp(base, widenOne).widened.length, 1],
        ['ADMIT → UNGATED widens', cmp(base, tsv('page\tcontrols\t-\tUNGATED\tADMIT\tREFUSE', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE')).widened.length, 1],
        ['N/A → ADMIT widens', cmp(tsv('org-page\tx\t-\tN/A\tADMIT\tADMIT'), tsv('org-page\tx\t-\tADMIT\tADMIT\tADMIT')).widened.length, 1],
        ['N/A → REFUSE does not', cmp(tsv('org-page\tx\t-\tN/A\tADMIT\tADMIT'), tsv('org-page\tx\t-\tREFUSE\tADMIT\tADMIT')).widened.length, 0],
        ['an undeclared widening is caught', undeclared(cmp(base, widenOne).widened, 'no section').length, 1],
        ['a declared widening passes', undeclared(cmp(base, widenOne).widened, declared).length, 0],
        ['a section listing one of two widened rows misses one', undeclared(cmp(base, widenTwo).widened, declared).length, 1],
        // A mention outside the section, or a prose mention of the words, is not a declaration.
        ['the id outside the section does not count', undeclared(cmp(base, widenOne).widened, '## Legacy access changes\nnone\n## Notes\n`page:controls`').length, 1],
        ['prose naming legacy access is not a heading', undeclared(cmp(base, widenOne).widened, 'This changes legacy access for `page:controls`.').length, 1],
        ['a sub-heading stays inside the section', undeclared(cmp(base, widenOne).widened, '## Legacy access changes\n### Why\n- `page:controls`\n## Next').length, 0],
        ['a longer id does not declare its prefix', undeclared([{ id: 'page:access-reviews' }], '## Legacy access\n- `page:access-reviews/[reviewId]`').length, 1],
        ['another surface does not declare it', undeclared([{ id: 'page:x' }], '## Legacy access\n- `org-page:x`').length, 1],
        ['an id at a line end counts', undeclared([{ id: 'page:x' }], '## Legacy access\npage:x').length, 0],
        ['escaped brackets read as the id', undeclared([{ id: 'api:crm/[probe] GET' }], '## Legacy access\n- api:crm/\\[probe\\] GET').length, 0],
        ['a new legacy row is reported, not required', cmp(base, tsv('page\tcontrols\t-\tADMIT\tADMIT\tREFUSE', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE', 'page\trisks\t-\tADMIT\tADMIT\tADMIT')).added.length, 1],
        ['a new legacy row is no leak', cmp(base, tsv('page\tcontrols\t-\tADMIT\tADMIT\tREFUSE', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE', 'page\trisks\t-\tADMIT\tADMIT\tADMIT')).leaks.length, 0],
        ['a removed row is reported', cmp(base, tsv('page\tcontrols\t-\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE')).removed.length, 1],
        // The module rule.
        ['a new CRM row admitting a legacy profile leaks', cmp(base, tsv('page\tcontrols\t-\tADMIT\tADMIT\tREFUSE', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE', 'api\tcrm/leads\tGET\tADMIT\tREFUSE\tREFUSE')).leaks.length, 1],
        ['a new CRM row refused everywhere is no leak', cmp(base, tsv('page\tcontrols\t-\tADMIT\tADMIT\tREFUSE', 'api\tcontrols\tGET\tADMIT\tADMIT\tREFUSE', 'page\tcrm\t-\tADMIT\tADMIT\tREFUSE', 'api\tcrm/leads\tGET\tREFUSE\tREFUSE\tREFUSE')).leaks.length, 0],
        ['an ERP path below a legacy root is a module row', cmp(tsv(), tsv('page\tadmin/erp-settings\t-\tADMIT\tADMIT\tREFUSE')).leaks.length, 1],
        ['a lookalike is not a module row', cmp(tsv(), tsv('page\tcrmish\t-\tADMIT\tADMIT\tREFUSE')).leaks.length, 0],
        // The probe rows read ADMIT until P01; unchanged, they are judged by neither rule.
        ['an unchanged admitting probe row is no leak', cmp(base, widenOne).leaks.length, 0],
        ['a CRM row widened towards a legacy profile leaks', cmp(tsv('page\tcrm\t-\tREFUSE\tREFUSE\tREFUSE'), tsv('page\tcrm\t-\tREFUSE\tADMIT\tREFUSE')).leaks.length, 1],
        ['a CRM row narrowed is no leak', cmp(tsv('page\tcrm\t-\tADMIT\tADMIT\tREFUSE'), tsv('page\tcrm\t-\tREFUSE\tREFUSE\tREFUSE')).leaks.length, 0],
        // Parsing fails closed.
        ['an unclassified profile column refuses', throws(() => parse('surface\tkey\tmethod\tungrouped\tcrm-workspace\nx\ty\t-\tADMIT\tADMIT')), true],
        ['an unknown value refuses', throws(() => parse(tsv('page\tx\t-\tADMIT\tMAYBE\tREFUSE'))), true],
        ['a duplicate row refuses', throws(() => parse(tsv('page\tx\t-\tADMIT\tADMIT\tREFUSE', 'page\tx\t-\tADMIT\tADMIT\tREFUSE'))), true],
        ['a short row refuses', throws(() => parse(tsv('page\tx\t-\tADMIT\tADMIT'))), true],
        ['an empty base refuses unless absent', throws(() => parse('# only a comment\n')), true],
        ['an absent base is no rows', parse('', { allowEmpty: true }).rows.size, 0],
        ['against an absent base every row is new', compareBaselines(parse('', { allowEmpty: true }), parse(base)).added.length, 3],
        ['the API row id carries its method', rowId('api', 'crm/[probe]', 'GET'), 'api:crm/[probe] GET'],
        ['the page row id does not', rowId('page', 'crm', '-'), 'page:crm'],
    ];
    const failed = T.filter(([, a, e]) => a !== e);
    for (const [l, a, e] of failed) console.error(`self-test FAILED: ${l} — expected ${e}, got ${a}`);
    console.log(`self-test: ${T.length - failed.length}/${T.length} passed`);
    process.exit(failed.length ? 1 : 0);
}

const flag = (name) => {
    const ix = process.argv.indexOf(name);
    return ix >= 0 ? process.argv[ix + 1] : undefined;
};
const VALUE_FLAGS = new Set(['--base', '--head']);
const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !VALUE_FLAGS.has(all[i - 1]));
const [bodyFile] = positional;
const baseFile = flag('--base');
const headFile = flag('--head');
const baseAbsent = process.argv.includes('--base-absent');

if (!bodyFile || !baseFile || !headFile) {
    console.error('usage: check-legacy-access-widening.mjs <body-file> --base <tsv> --head <tsv> [--base-absent]');
    process.exit(2);
}

// An input that cannot be read FAILS: a check that has not read its subject has not passed.
let body, base, head;
try {
    body = readFileSync(bodyFile, 'utf8');
    base = parseBaseline(readFileSync(baseFile, 'utf8'), { allowEmpty: baseAbsent });
    head = parseBaseline(readFileSync(headFile, 'utf8'));
} catch (err) {
    console.error(`::error title=Legacy-access gate could not run::${err.message}`);
    process.exit(1);
}

const { widened, narrowed, leaks, added, removed } = compareBaselines(base, head);
const sample = (list) => `${list.slice(0, 10).join(', ')}${list.length > 10 ? ` (+${list.length - 10})` : ''}`;
console.log(`Legacy access baseline: ${base.rows.size} rows before, ${head.rows.size} after.`);
if (added.length) console.log(`  new rows (reported, not required): ${sample(added)}`);
if (removed.length) console.log(`  removed rows (reported, not required): ${sample(removed)}`);
if (narrowed.length) console.log(`  narrowed (reported, not required): ${sample(narrowed)}`);
for (const w of widened) console.log(`  WIDENED ${w.id}: ${w.moves.map((m) => `${m.profile} ${m.from} → ${m.to}`).join('; ')}`);

let failed = false;
if (leaks.length) {
    failed = true;
    console.error(
        `::error title=A CRM or ERP route reaches a legacy workspace::${leaks.length} row(s) of a module path admit a ` +
            'workspace that does not hold the module. This is never declared away: the module gate (P01) must refuse ' +
            `them. ${leaks.map((l) => `${l.id} (${l.change}; ${l.profiles.join(', ')})`).slice(0, 20).join('; ')}`,
    );
}
const missing = undeclared(widened, body);
if (missing.length) {
    failed = true;
    console.error(
        `::error title=Legacy access widened without saying so::${missing.length} widened row(s) are not listed under a ` +
            '"Legacy access changes" heading in the description. List each row id there with why it widens ' +
            `(docs/inflect-business/ownership-map.md, "Changing a row"). Missing: ${sample(missing)}`,
    );
    console.log('\nPaste under a "## Legacy access changes" heading, then say why for each:');
    for (const id of missing) console.log(`- \`${id}\` — `);
}
if (!failed) console.log(widened.length ? 'OK: every widened row is declared.' : 'OK: nothing widened.');
process.exit(failed ? 1 : 0);
