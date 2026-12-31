/**
 * Inflect Business P12.2a — the owner export is the one place a context holds
 * a module the workspace no longer holds, and only to read.
 *
 * A module's rows sit behind its RESTRICTIVE `module_visibility` row policy,
 * which admits a transaction only when its context holds the module. When the
 * organization's right ends, nobody holds it, and the workspace's owner must
 * still be able to take the records away. `module-owner-export.ts` builds a
 * context that holds the module, for ONE transaction the database makes READ
 * ONLY, and hands the module's exporter only that transaction. A second place
 * doing the same would be a second way round the module gate. This guard
 * holds the shape:
 *
 *   - only the owner export imports the exporter registry, and only the
 *     registry names a module's exporter, beside the module itself;
 *   - only the owner export asks `readModuleExportStanding`;
 *   - the widened context is built by one unexported function, and used only
 *     as the context of `runInTenantReadContext`; the file never opens a
 *     writable tenant transaction;
 *   - the bytes of a file (Islestone module 8.1b) leave through the same person,
 *     standing and transaction, and one route asks for them;
 *   - a page and a file ask for the restricted access their kind needs before anything
 *     is read (#6956), so an exporter is never asked for a kind the owner does not reach.
 *
 * The behaviour is in `tests/integration/module-owner-export.test.ts`.
 */
import * as fs from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const EXPORT = 'src/app-layer/usecases/module-owner-export.ts';
const REGISTRY = 'src/lib/modules/exports.ts';
const STANDING_HOME = 'src/lib/server/module-grants.server.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const exportCode = sources.find((s) => s.rel === EXPORT)?.code ?? '';

describe('the module owner export', () => {
    it('finds the files it judges', () => {
        expect(exportCode.length).toBeGreaterThan(0);
        expect(sources.some((s) => s.rel === REGISTRY)).toBe(true);
    });

    it('is the only importer of the exporter registry', () => {
        // By alias, or relatively from beside it in `src/lib/modules/`.
        const importers = sources
            .filter(
                (s) =>
                    /from\s+['"]@\/lib\/modules\/exports['"]/.test(s.code) ||
                    (/^src\/lib\/modules\/[^/]+$/.test(s.rel) && /from\s+['"]\.\/exports['"]/.test(s.code)),
            )
            .map((s) => s.rel);
        expect(importers).toEqual([EXPORT]);
    });

    it('is the only reader of a module exporter, through the registry', () => {
        const offenders = sources
            .filter((s) => s.rel !== REGISTRY && /\b(CRM|ERP)_EXPORTER\b/.test(s.code) && !/^src\/lib\/modules\/(crm|erp)\//.test(s.rel))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('leaves the PM module its own export, read in the module’s own context', () => {
        // "Export everything" (8.3a) writes the same contract's name into its files, and
        // no context is widened for it.
        const OWN = 'src/app-layer/usecases/pm/workspace-export-run.ts';
        const offenders = sources
            .filter((s) => s.rel !== REGISTRY && /\bPM_EXPORTER\b/.test(s.code) && !s.rel.startsWith('src/lib/modules/pm/'))
            .map((s) => s.rel);
        expect(offenders).toEqual([OWN]);
        const readingItsOwn = sources.filter((s) => s.rel === OWN && /runInPmReadContext\(reader, \(db\) => readPmExportPage\(/.test(s.code) && !/readOnlyModules|heldModules/.test(s.code)).map((s) => s.rel);
        expect(readingItsOwn).toEqual([OWN]);
    });

    it('is the only caller of the export standing', () => {
        const callers = sources
            .filter((s) => s.rel !== STANDING_HOME && /\breadModuleExportStanding\s*\(/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([EXPORT]);
    });

    it('hands a file out on the terms of a page, to one route', () => {
        const body = functionBodyOf(exportCode, 'exportModuleFile');
        const at = ['await assertExportingPerson(ctx, moduleId)', 'await assertExportOpen(', 'await assertKindReached(ctx, moduleId, exporter, files.kind)', 'await inExport(ctx, moduleId', 'files.find(db', 'MODULE_FILE_EXPORTED', 'return file.read()'].map((s) => body.indexOf(s));
        expect(at.every((i) => i > -1)).toBe(true);
        expect(at).toEqual([...at].sort((a, b) => a - b));
        const callers = sources.filter((s) => s.rel !== EXPORT && /\bexportModuleFile\s*\(/.test(s.code)).map((s) => s.rel);
        expect(callers).toEqual(['src/app/api/t/[tenantSlug]/admin/module-exports/[moduleId]/route.ts']);
    });

    it('asks what a kind needs before a page of it is read', () => {
        const body = functionBodyOf(exportCode, 'exportModuleRecordsPage');
        const at = ['await assertExportOpen(', 'await assertKindReached(ctx, moduleId, exporter, kind)', 'await inExport(ctx, moduleId'].map((s) => body.indexOf(s));
        expect(at.every((i) => i > -1)).toBe(true);
        expect(at).toEqual([...at].sort((a, b) => a - b));
    });

    it('builds the widened context in one unexported function, used only to read', () => {
        const body = functionBodyOf(exportCode, 'exportReadContext');
        expect(body).toBeTruthy();
        expect(body).toMatch(/readOnlyModules:\s*\[moduleId\]/);
        expect(exportCode).not.toMatch(/export\s+function\s+exportReadContext/);
        const uses = [...exportCode.matchAll(/exportReadContext\(/g)].length;
        // The declaration, and one call.
        expect(uses).toBe(2);
        expect(exportCode).toMatch(/runInTenantReadContext\(exportReadContext\(ctx, moduleId\)/);
        expect(exportCode).not.toMatch(/\brunInTenantContext\s*\(/);
        expect(exportCode).not.toMatch(/\bwithTenantDb\s*\(/);
    });
});
