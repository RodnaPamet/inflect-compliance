/**
 * GUARD — the offline snapshot check (`src/lib/audit-snapshot-offline/`)
 * computes on fictional fixtures only, and nothing a person, a job or an agent
 * can reach leads to it (reasoning roadmap F3; owner decision, 25 December 2026).
 *
 * Over every git-listed file, read two ways so neither has to be trusted alone:
 *
 *   1. BY NAME. No tracked file outside the folder, `tests/`, the documents and
 *      the reasoning register (`docs/reasoning/Review.csv`, which cites it) names
 *      the folder, its function or its contract: so no route, page,
 *      job, schedule, permission, MCP tool, message or schema speaks of it.
 *   2. BY IMPORT. No module under `src/`, `scripts/` or `packages/` resolves an
 *      import, a re-export, an `import()` or a `require` into the folder.
 *
 * And the folder reaches nothing back: its own files and `node:crypto`, so no
 * database, no environment and no network.
 *
 * If this fails because the code is wanted in the product: the import of client
 * data (`src/lib/audit-datasets/`) is where such a check belongs, with an owner
 * and a review. It is not an import to allow here. The difference between a book
 * and a count was here too, until the product had its own
 * (`src/lib/audit-inventory/results.ts`).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { EXTENSIONS, resolveSpecifier, specifiersOf, bundledSpecifiers } from '../helpers/client-import-graph';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const FOLDER = 'src/lib/audit-snapshot-offline/';
const NAMES = /audit-snapshot-offline|validateOfflineSnapshot/;
/** Where it may be spoken of: its tests, prose, and the register that cites it, which is a table. */
const MAY_NAME = (rel: string) =>
    rel.startsWith(FOLDER) || rel.startsWith('tests/') || rel === 'docs/reasoning/Review.csv' || rel.endsWith('.md');
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|json|ya?ml|prisma|sql|sh|csv|txt)$/;

const files = repoFiles().map((abs) => ({ abs, rel: repoRelative(abs) }));
const isSource = (rel: string) => EXTENSIONS.includes(path.extname(rel));

/** The specifiers of `source`, written at `rel`, that land in the folder. */
function importsOfTheFolder(rel: string, specifiers: readonly string[]): string[] {
    return specifiers.filter((s) => {
        const target = resolveSpecifier(s, path.join(REPO_ROOT, rel));
        return target !== null && repoRelative(target).startsWith(FOLDER);
    });
}

it('has the folder to guard', () => {
    expect(files.filter((f) => f.rel.startsWith(FOLDER)).map((f) => path.basename(f.rel)).sort()).toEqual(['validate.ts']);
});

it('is named by no route, page, job, permission, tool, message or schema', () => {
    const scanned = files.filter((f) => TEXT.test(f.rel) && !MAY_NAME(f.rel));
    // A population, not a hope: the routes, the job registry, the permissions and the MCP tools are in it.
    expect(scanned.length).toBeGreaterThan(5_000);
    for (const must of ['src/app-layer/jobs/executor-registry.ts', 'src/lib/permissions.ts', 'src/lib/mcp/tool-catalogue.ts', 'messages/en.json']) {
        expect(scanned.map((f) => f.rel)).toContain(must);
    }
    expect(scanned.filter((f) => NAMES.test(fs.readFileSync(f.abs, 'utf8'))).map((f) => f.rel)).toEqual([]);
});

it('lets the register name it, and no other table, script, setting or page', () => {
    for (const rel of ['docs/reasoning/Review.csv', 'docs/reasoning/ROADMAP.md', 'docs/implementation-notes/a-note.md']) {
        expect([rel, MAY_NAME(rel)]).toEqual([rel, true]);
    }
    for (const rel of ['docs/other/Review.csv', 'docs/reasoning.csv', 'docs/reasoning/run.mjs', 'public/openapi.json', 'package.json', 'scripts/run.mjs', 'src/lib/permissions.ts']) {
        expect([rel, MAY_NAME(rel), TEXT.test(rel)]).toEqual([rel, false, true]);
    }
});

it('is imported by no module of the product, its scripts or its packages', () => {
    const modules = files.filter((f) => isSource(f.rel) && /^(src|scripts|packages)\//.test(f.rel) && !f.rel.startsWith(FOLDER));
    expect(modules.length).toBeGreaterThan(3_000);
    expect(modules.filter((f) => importsOfTheFolder(f.rel, specifiersOf(f.abs)).length > 0).map((f) => f.rel)).toEqual([]);
});

it('would catch each way in (the control)', () => {
    const page = 'src/app/t/[tenantSlug]/(app)/audits/page.tsx';
    for (const line of [
        `import { validateOfflineSnapshot } from '@/lib/audit-snapshot-offline/validate';`,
        `export { sha256OfFile } from '@/lib/audit-snapshot-offline/validate';`,
        `const m = await import('@/lib/audit-snapshot-offline/validate');`,
        `const m = require('../../../../../lib/audit-snapshot-offline/validate');`,
    ]) {
        expect([line, importsOfTheFolder(page, bundledSpecifiers(line)).length]).toEqual([line, 1]);
        expect(NAMES.test(line)).toBe(true);
    }
    expect(importsOfTheFolder(page, bundledSpecifiers(`import { canonicalJson } from '@/lib/canonical-json';`))).toEqual([]);
});

it('imports its own files and node:crypto, and nothing else', () => {
    const outside = files
        .filter((f) => f.rel.startsWith(FOLDER))
        .flatMap((f) => specifiersOf(f.abs).filter((s) => s !== 'node:crypto' && importsOfTheFolder(f.rel, [s]).length === 0).map((s) => `${f.rel}: ${s}`));
    expect(outside).toEqual([]);
});
