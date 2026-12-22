/**
 * The imports' switch (Islestone module A39a; Islestone's
 * `tests/unit/import/switch.test.ts`, sub-phase 5.5a, same licensor):
 * `PM_IMPORTS=1` opens, anything else is closed; closed, an import route
 * answers 404 before its handler, and so before its permission check. A
 * production start with the switch open needs the staging volume.
 */
import * as fs from 'node:fs';

import type { NextRequest } from 'next/server';

import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { isPmImportsOpen } from '@/lib/pm/import/switch';
import { checkProductionPmImports } from '@/lib/security/startup-pm-imports-check';

import { repoFiles, repoRelative } from '../../helpers/repo-files';

describe('the imports switch', () => {
    const saved = process.env.PM_IMPORTS;
    afterEach(() => {
        if (saved === undefined) delete process.env.PM_IMPORTS;
        else process.env.PM_IMPORTS = saved;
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

    it('wraps every handler of every import route', () => {
        const routes = repoFiles().filter((f) => repoRelative(f).startsWith('src/app/api/t/[tenantSlug]/pm/imports/') && f.endsWith('/route.ts'));
        expect(routes.length).toBeGreaterThanOrEqual(13);
        const open = routes.filter((file) => {
            const code = fs.readFileSync(file, 'utf8');
            const handlers = code.match(/withApiErrorHandling\(/g)?.length ?? 0;
            const wrapped = code.match(/withApiErrorHandling\(\s*whenPmImportsOpen\(\s*requirePermission/g)?.length ?? 0;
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
});
