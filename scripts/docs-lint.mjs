#!/usr/bin/env node
/**
 * docs:lint — advisory documentation-index checks.
 *
 * NOT WIRED INTO CI, DELIBERATELY. These checks answer "is the doc index
 * still complete?", which is a question about prose. Gating CI on it was
 * actively harmful: `tests/guards/rq3-11-capstone.test.ts` required every
 * `rq3-*.test.ts` filename to appear as a substring in a markdown file, so
 * shipping an RQ3 follow-up made CI red until the filename was pasted into
 * the doc — and since the convention also asked for a ratchet per PR, the
 * cheapest path to green was writing another ratchet. The loop rewarded
 * exactly the thing it should have discouraged.
 *
 * It also verified MENTION, not accuracy: a row describing behaviour that
 * had since changed passed, because the filename was still spelled there.
 *
 * So this reports, and a human decides. Run it when you touch an indexed
 * cohort. Exit code is always 0 unless a path it needs is missing entirely.
 *
 *   node scripts/docs-lint.mjs      (or: npm run docs:lint)
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Doc indexes that name a cohort of files, and how to find that cohort. */
const INDEXES = [
    {
        label: 'RQ3 roadmap capstone',
        doc: 'docs/rq3-roadmap-complete.md',
        cohorts: [
            {
                what: 'implementation notes',
                dir: 'docs/implementation-notes',
                match: /^2026-06-(11|12|13)-rq3-.*\.md$/,
                // The capstone indexes the cohort, not itself.
                skip: ['2026-06-13-rq3-11-capstone.md'],
            },
        ],
    },
];

let findings = 0;

for (const index of INDEXES) {
    const docPath = path.join(ROOT, index.doc);
    if (!existsSync(docPath)) {
        console.error(`✗ ${index.label}: ${index.doc} does not exist`);
        process.exit(1);
    }
    const doc = readFileSync(docPath, 'utf8');

    for (const cohort of index.cohorts) {
        const dir = path.join(ROOT, cohort.dir);
        if (!existsSync(dir)) continue;
        const files = readdirSync(dir)
            .filter((f) => cohort.match.test(f))
            .filter((f) => !(cohort.skip ?? []).includes(f))
            .sort();
        const missing = files.filter((f) => !doc.includes(f));
        if (missing.length === 0) {
            console.log(`✓ ${index.label}: all ${files.length} ${cohort.what} are named in ${index.doc}`);
        } else {
            findings += missing.length;
            console.log(`• ${index.label}: ${missing.length} ${cohort.what} not named in ${index.doc}`);
            for (const m of missing) console.log(`    ${cohort.dir}/${m}`);
            console.log('  Add them to the index, or leave them out on purpose — this is advisory.');
        }
    }
}

/**
 * The PM module's documents (docs/pm/README.md) and PROVENANCE.md: every
 * relative link leads to a file, a link's `#part` to a heading of it, and
 * every path of this repository that a guide names exists. A decision record
 * is a text of Islestone's, whose paths were that repository's, so only its
 * links are asked.
 */
const PM_DOCS = 'docs/pm';
const headingIds = (text) =>
    new Set(
        [...text.matchAll(/^#{1,6} +(.+)$/gm)].map((m) =>
            m[1]
                .toLowerCase()
                .replace(/[^\p{L}\p{N} _-]/gu, '')
                .replace(/ /g, '-'),
        ),
    );
const pmDocs = ['PROVENANCE.md'];
for (const dir of [PM_DOCS, `${PM_DOCS}/adr`]) {
    if (!existsSync(path.join(ROOT, dir))) continue;
    for (const f of readdirSync(path.join(ROOT, dir))) if (f.endsWith('.md')) pmDocs.push(`${dir}/${f}`);
}
const broken = [];
for (const rel of pmDocs.filter((f) => existsSync(path.join(ROOT, f)))) {
    const text = readFileSync(path.join(ROOT, rel), 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const [file, part] = target.split('#');
        const at = file === '' ? path.join(ROOT, rel) : path.resolve(ROOT, path.dirname(rel), file);
        if (!existsSync(at)) broken.push(`${rel}: link to ${target}`);
        else if (part && !headingIds(readFileSync(at, 'utf8')).has(part)) broken.push(`${rel}: no heading for ${target}`);
    }
    if (rel.startsWith(`${PM_DOCS}/adr/`)) continue;
    for (const [, named] of text.matchAll(/`((?:src|prisma|tests|scripts|public|deploy|docs|patches|packages)\/[^`\s]+)`/g)) {
        if (/[*…<>{}]/.test(named)) continue;
        const file = named.replace(/:\d+(-\d+)?$/, '');
        if (!existsSync(path.join(ROOT, file))) broken.push(`${rel}: names ${named}`);
    }
}
findings += broken.length;
console.log(
    broken.length === 0
        ? `✓ PM module: every link and path in ${pmDocs.length} documents resolves`
        : `• PM module: ${broken.length} link(s) or path(s) that lead nowhere`,
);
for (const b of broken) console.log(`    ${b}`);

console.log(
    findings === 0
        ? '\ndocs:lint — no gaps.'
        : `\ndocs:lint — ${findings} advisory finding(s). Not a build failure.`,
);
