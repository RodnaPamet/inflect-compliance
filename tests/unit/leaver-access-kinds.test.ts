/**
 * What ends with its maker's membership: every kind has one place that reads
 * and stops it, a module's own records are never named, and nothing is read or
 * stopped for somebody who is still a member. The acts themselves are proved on
 * a real database in tests/integration/leaver-keys-and-links.test.ts.
 */
import { codeOf } from '../helpers/source-blocks';
import { readFileSync } from 'node:fs';
import { crmLeaverAccessHook } from '@/app-layer/usecases/crm/leaver-access';
import { readLeaverAccess, readStayingAccess, stopLeaverAccessInTx } from '@/app-layer/usecases/leaver-access';
import { leaverAccessHooks } from '@/app-layer/usecases/leaver-access-hooks';
import type { LeaverAccessHook } from '@/app-layer/usecases/leaver-access-types';
import { pmLeaverAccessHook } from '@/app-layer/usecases/pm/leaver-access';
import { STAYING_KINDS, STOPPING_KINDS } from '@/lib/leaver-access/kinds';

const ACTOR = { userId: 'u-admin', requestId: 'r-1', actorType: 'USER' as const };

/** A client on which anything but the lock on the memberships fails the test. */
const onlyTheLock = (rows: Array<{ tenantId: string; userId: string; status: string }>) =>
    new Proxy({ $queryRawUnsafe: jest.fn(async () => rows) } as Record<string, unknown>, {
        get: (own, key) => {
            if (key in own) return own[key as string];
            throw new Error(`read ${String(key)}`);
        },
    }) as unknown as Parameters<typeof stopLeaverAccessInTx>[0] & { $queryRawUnsafe: jest.Mock };

describe('every kind that stops', () => {
    it('is stopped by the module that declares it, or by the workspace’s own act, never by both', () => {
        const byModule = leaverAccessHooks().flatMap((h: LeaverAccessHook) => h.kinds);
        expect(new Set(byModule).size).toBe(byModule.length);
        const act = codeOf(readFileSync('src/app-layer/usecases/leaver-access.ts', 'utf8'));
        const byAct = STOPPING_KINDS.filter((k) => act.includes(`of('${k}')`));
        expect([...byAct, ...byModule].sort()).toEqual([...STOPPING_KINDS].sort());
        expect(STOPPING_KINDS.filter((k) => (STAYING_KINDS as readonly string[]).includes(k))).toEqual([]);
    });

    it.each([
        ['CRM', crmLeaverAccessHook],
        ['PM', pmLeaverAccessHook],
    ] as const)('of the %s module is read without a name', async (_module, hook) => {
        const row = { id: 'x', tenantId: 't', createdByUserId: 'u', connectedByUserId: 'u', createdAt: new Date(0), lastOpenedAt: null, lastOpenedOn: null, lastUsedAt: null, siteUrl: 'https://secret.test', name: 'Secret' };
        const model = { findMany: async () => [row] };
        const db = { crmQuoteDocumentLink: model, publicLink: model, importSource: model, $queryRaw: async () => [{ held: '' }], $executeRaw: async () => 1, $queryRawUnsafe: async () => [{ held: '' }], $executeRawUnsafe: async () => 1 };
        const rows = await hook.read(db as never, { tenantIds: ['t'], makers: { in: ['u'] } }, new Date());
        expect(rows.map((r) => r.kind)).toEqual([...hook.kinds]);
        expect(rows.map((r) => r.name)).toEqual(hook.kinds.map(() => null));
    });
});

describe('nothing is touched', () => {
    it('for somebody who is still an active member when the act is done', async () => {
        const db = onlyTheLock([{ tenantId: 't', userId: 'u', status: 'ACTIVE' }]);
        expect(await stopLeaverAccessInTx(db, ACTOR, { tenantIds: ['t'], userIds: ['u'] })).toEqual([]);
        expect(db.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    });

    it('when no workspace or nobody is named', async () => {
        const db = onlyTheLock([]);
        expect(await stopLeaverAccessInTx(db, ACTOR, { tenantIds: [] })).toEqual([]);
        expect(await stopLeaverAccessInTx(db, ACTOR, { tenantIds: ['t'], userIds: [] })).toEqual([]);
        expect(await readLeaverAccess(db, { tenantIds: ['t'], makers: { in: [] } }, new Date())).toEqual([]);
        expect(await readStayingAccess(db, { tenantIds: [] }, new Date())).toEqual([]);
        expect(db.$queryRawUnsafe).not.toHaveBeenCalled();
    });
});
