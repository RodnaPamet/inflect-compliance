/**
 * The fulfilment worker's database binding (Inflect Business P10.3).
 *
 * CRM's tables hold their rows behind `module_visibility`, which binds the
 * modules whose `view` key the person holds; a warehouse role holds
 * `crm.fulfilment` and not `crm.view`. `crmFulfilmentDbContext` answers the
 * context a fulfilment transaction is opened with, and these tests hold two
 * things: it widens the BINDING for a fulfilment worker only, and it is never
 * handed to anything but `runInTenantContext`, so its `crm.view` cannot reach
 * a policy or another usecase.
 */
import { strictMock } from '../../helpers/strict-mock';

const appendAuditEntry = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => appendAuditEntry(...a),
    }),
);
jest.mock('@/lib/server/module-grants.server', () => ({ assertTenantHoldsModule: jest.fn().mockResolvedValue(undefined) }));

import { readFileSync } from 'node:fs';
import { makeRequestContext } from '../../helpers/make-context';
import { repoFiles, repoRelative } from '../../helpers/repo-files';
import { codeOf } from '../../helpers/source-blocks';
import type { RequestContext } from '@/app-layer/types';
import { getPermissionsForRole } from '@/lib/permissions';
import { modulesReadableBy } from '@/lib/modules/gate';
import { crmFulfilmentDbContext } from '@/app-layer/usecases/crm/policy';

function warehouse(over: Partial<RequestContext> = {}): RequestContext {
    const reader = getPermissionsForRole('READER');
    const crm = Object.fromEntries(Object.keys(reader.crm).map((k) => [k, k === 'fulfilment'])) as typeof reader.crm;
    return makeRequestContext('READER', { userId: 'u-warehouse', heldModules: ['CRM'], appPermissions: { ...reader, crm }, ...over });
}

describe('the fulfilment binding', () => {
    it('binds CRM for a fulfilment worker in a workspace holding it, and nothing else of the person', () => {
        const ctx = warehouse();
        expect(modulesReadableBy(ctx.heldModules, ctx.appPermissions)).toEqual([]);
        const bound = crmFulfilmentDbContext(ctx);
        expect(modulesReadableBy(bound.heldModules, bound.appPermissions)).toEqual(['CRM']);
        expect(bound).toEqual({ ...ctx, appPermissions: { ...ctx.appPermissions, crm: { ...ctx.appPermissions.crm, view: true } } });
        // The person's own context is untouched.
        expect(ctx.appPermissions.crm.view).toBe(false);
    });

    it('answers the context itself for anybody else', () => {
        const seller = makeRequestContext('EDITOR', { userId: 'u-seller', heldModules: ['CRM'] });
        expect(crmFulfilmentDbContext(seller)).toBe(seller);
        const key = warehouse({ apiKeyId: 'key-1' });
        expect(crmFulfilmentDbContext(key)).toBe(key);
        const noCrm = warehouse({ heldModules: [] });
        expect(crmFulfilmentDbContext(noCrm)).toBe(noCrm);
        const reader = makeRequestContext('READER', { userId: 'u-reader', heldModules: ['CRM'] });
        expect(crmFulfilmentDbContext(reader)).toBe(reader);
    });

    it('is the first argument of runInTenantContext wherever it is called', () => {
        const calls: string[] = [];
        const strays: string[] = [];
        for (const file of repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })) {
            const code = codeOf(readFileSync(file, 'utf8'));
            const uses = code.match(/\bcrmFulfilmentDbContext\s*\(/g) ?? [];
            if (uses.length === 0) continue;
            const declared = (code.match(/\bfunction crmFulfilmentDbContext\s*\(/g) ?? []).length;
            const opened = (code.match(/\brunInTenantContext\(\s*crmFulfilmentDbContext\(ctx\)\s*,/g) ?? []).length;
            calls.push(`${repoRelative(file)}:${opened}`);
            if (uses.length !== declared + opened) strays.push(repoRelative(file));
        }
        expect(strays).toEqual([]);
        // Two usecase files open fulfilment transactions with it.
        expect(calls.filter((c) => !c.endsWith(':0')).map((c) => c.split(':')[0]).sort()).toEqual([
            'src/app-layer/usecases/crm/delivery-note-templates.ts',
            'src/app-layer/usecases/crm/delivery-notes.ts',
        ]);
    });
});
