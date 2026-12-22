/**
 * The imports' switches (Islestone modules A39a, A39d and A40a; Islestone's
 * `tests/unit/import/switch.test.ts`, sub-phase 5.5a, same licensor):
 * `PM_IMPORTS=1` opens, anything else is closed; closed, an import route
 * answers 404 before its handler, and so before its permission check. A
 * production start with the switch open needs the staging volume.
 */
import * as fs from 'node:fs';

import type { NextRequest } from 'next/server';

import { whenPmImportsOpen, whenPmSourceImportsOpen } from '@/lib/pm/import/http';
import { isPmImportKindOpen, isPmImportsOpen, isPmJiraImportOpen, isPmLinearImportOpen } from '@/lib/pm/import/switch';
import { checkProductionPmImports } from '@/lib/security/startup-pm-imports-check';

import { repoFiles, repoRelative } from '../../helpers/repo-files';

describe('the imports switch', () => {
    const saved = { PM_IMPORTS: process.env.PM_IMPORTS, PM_IMPORT_JIRA: process.env.PM_IMPORT_JIRA, PM_IMPORT_LINEAR: process.env.PM_IMPORT_LINEAR };
    const set = (name: keyof typeof saved, value: string | undefined) => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    };
    afterEach(() => {
        set('PM_IMPORTS', saved.PM_IMPORTS);
        set('PM_IMPORT_JIRA', saved.PM_IMPORT_JIRA);
        set('PM_IMPORT_LINEAR', saved.PM_IMPORT_LINEAR);
    });

    it('opens with 1 alone', () => {
        const open = [undefined, '0', '1', 'true'].map((value) => {
            if (value === undefined) delete process.env.PM_IMPORTS;
            else process.env.PM_IMPORTS = value;
            return isPmImportsOpen();
        });
        expect(open).toEqual([false, false, true, false]);
    });

    it('answers 404 before the handler while closed, and calls it while open', async () => {
        const handler = jest.fn(async () => new Response('ok'));
        const route = whenPmImportsOpen(handler);
        delete process.env.PM_IMPORTS;
        // `withApiErrorHandling`, outside it, answers the refusal as a 404.
        await expect(route({} as NextRequest)).rejects.toMatchObject({ status: 404 });
        expect(handler).not.toHaveBeenCalled();
        process.env.PM_IMPORTS = '1';
        expect((await route({} as NextRequest)).status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it("opens Jira with both switches, and answers 404 before a Jira route's handler otherwise", async () => {
        const handler = jest.fn(async () => new Response('ok'));
        const route = whenPmSourceImportsOpen(handler);
        const open = [
            ['1', undefined],
            [undefined, '1'],
            ['1', 'true'],
            ['1', '1'],
        ].map(([imports, jira]) => {
            set('PM_IMPORTS', imports);
            set('PM_IMPORT_JIRA', jira);
            return isPmJiraImportOpen();
        });
        expect(open).toEqual([false, false, false, true]);
        expect((await route({} as NextRequest)).status).toBe(200);
        set('PM_IMPORT_JIRA', '0');
        await expect(route({} as NextRequest)).rejects.toMatchObject({ status: 404 });
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('opens Linear with a switch of its own, which opens no Jira, and the sources\' routes with either', async () => {
        const handler = jest.fn(async () => new Response('ok'));
        const route = whenPmSourceImportsOpen(handler);
        set('PM_IMPORT_JIRA', undefined);
        const open = [
            ['1', undefined],
            [undefined, '1'],
            ['1', 'true'],
            ['1', '1'],
        ].map(([imports, linear]) => {
            set('PM_IMPORTS', imports);
            set('PM_IMPORT_LINEAR', linear);
            return isPmLinearImportOpen();
        });
        expect(open).toEqual([false, false, false, true]);
        expect((['CSV', 'JIRA', 'LINEAR'] as const).map(isPmImportKindOpen)).toEqual([true, false, true]);
        expect((await route({} as NextRequest)).status).toBe(200);
        set('PM_IMPORT_LINEAR', '0');
        await expect(route({} as NextRequest)).rejects.toMatchObject({ status: 404 });
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('keeps each act of a connected source behind its own switch, the list and the removal behind the imports one', () => {
        const wraps = (path: string) => [...fs.readFileSync(`src/app/api/t/[tenantSlug]/pm/${path}/route.ts`, 'utf8').matchAll(/export const (\w+) = withApiErrorHandling\(\s*(\w+)\(/g)].map((m) => `${m[1]} ${m[2]}`);
        expect([wraps('imports'), wraps('import-sources'), wraps('import-sources/[sourceId]'), wraps('import-sources/[sourceId]/catalogue')]).toEqual([
            ['GET whenPmImportsOpen', 'POST whenPmSourceImportsOpen'],
            ['GET whenPmImportsOpen', 'POST whenPmSourceImportsOpen'],
            ['DELETE whenPmImportsOpen'],
            ['GET whenPmSourceImportsOpen'],
        ]);
    });

    it('wraps every handler of every import route', () => {
        const routes = repoFiles().filter((f) => /^src\/app\/api\/t\/\[tenantSlug\]\/pm\/import(s|-sources)\//.test(repoRelative(f)) && f.endsWith('/route.ts'));
        expect(routes.length).toBeGreaterThanOrEqual(16);
        const open = routes.filter((file) => {
            const code = fs.readFileSync(file, 'utf8');
            const handlers = code.match(/withApiErrorHandling\(/g)?.length ?? 0;
            const wrapped = code.match(/withApiErrorHandling\(\s*whenPm(?:Source)?ImportsOpen\(\s*requirePermission/g)?.length ?? 0;
            return handlers === 0 || handlers !== wrapped;
        });
        expect(open.map(repoRelative)).toEqual([]);
    });

    it('a production start with the switch open needs the staging volume', () => {
        const ok = (env: Record<string, string>) => checkProductionPmImports(env as never).ok;
        expect([
            ok({ NODE_ENV: 'production', PM_IMPORTS: '1' }),
            ok({ NODE_ENV: 'production', PM_IMPORTS: '1', PM_FILE_UPLOAD_STAGING_PATH: '/data/staging' }),
            ok({ NODE_ENV: 'production' }),
            ok({ NODE_ENV: 'development', PM_IMPORTS: '1' }),
        ]).toEqual([false, true, true, true]);
    });

    it('a production start with Jira or Linear open needs the files their attachments become', () => {
        const ok = (env: Record<string, string>) => checkProductionPmImports({ NODE_ENV: 'production', PM_IMPORTS: '1', PM_FILE_UPLOAD_STAGING_PATH: '/data/staging', ...env } as never).ok;
        expect([ok({ PM_IMPORT_JIRA: '1' }), ok({ PM_IMPORT_JIRA: '1', PM_FILES: '1' }), ok({ PM_IMPORT_JIRA: '0' })]).toEqual([false, true, true]);
        expect([ok({ PM_IMPORT_LINEAR: '1' }), ok({ PM_IMPORT_LINEAR: '1', PM_FILES: '1' }), ok({ PM_IMPORT_LINEAR: '0' })]).toEqual([false, true, true]);
    });
});
