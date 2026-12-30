/**
 * What ends with its maker's membership: every kind has one place that reads
 * and stops it, a module's own records are never named, and nothing is read or
 * stopped for somebody who is still a member. The acts themselves are proved on
 * a real database in tests/integration/leaver-keys-and-links.test.ts.
 */
import { crmLeaverAccess } from '@/app-layer/usecases/crm/leaver-access';
import { countLeaverAccess, leaverAccessSources, readLeaverAccess, stopLeaverAccessInTx } from '@/app-layer/usecases/leaver-access';
import { leaverAccessHooks } from '@/app-layer/usecases/leaver-access-hooks';
import { countStayingAccess, readStayingAccess } from '@/app-layer/usecases/leaver-access-staying';
import type { LeaverAccessSource } from '@/app-layer/usecases/leaver-access-types';
import { pmLeaverAccess } from '@/app-layer/usecases/pm/leaver-access';
import { LEFT_BEHIND_ORDER, STAYING_KINDS, STOPPING_KINDS, USUALLY_KEPT } from '@/lib/leaver-access/kinds';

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
    it('has one place that counts, reads and stops it, and none of a kind that goes on', () => {
        expect(Object.keys(leaverAccessSources()).sort()).toEqual([...STOPPING_KINDS].sort());
        expect(Object.keys(leaverAccessHooks()).sort()).toEqual(['IMPORT_SOURCE', 'PUBLIC_LINK', 'QUOTE_LINK']);
        expect(STOPPING_KINDS.filter((k) => (STAYING_KINDS as readonly string[]).includes(k))).toEqual([]);
    });

    it.each(Object.entries<LeaverAccessSource>({ ...crmLeaverAccess, ...pmLeaverAccess }))('of a module, a %s, is read without a name', async (_kind, source) => {
        const row = { id: 'x', tenantId: 't', createdByUserId: 'u', connectedByUserId: 'u', createdAt: new Date(0), lastOpenedAt: null, lastOpenedOn: null, lastUsedAt: null, siteUrl: 'https://secret.test', name: 'Secret' };
        const model = { findMany: async () => [row] };
        const db = { crmQuoteDocumentLink: model, publicLink: model, importSource: model, $queryRaw: async () => [{ held: '' }], $executeRaw: async () => 1, $queryRawUnsafe: async () => [{ held: '' }], $executeRawUnsafe: async () => 1 };
        const rows = await source.read(db as never, { tenantIds: ['t'], makers: { in: ['u'] } }, new Date(), 5);
        expect(rows).toHaveLength(1);
        expect(rows.map((r) => [r.name, r.hint ?? null])).toEqual([[null, null]]);
    });
});

describe('every kind that goes on', () => {
    it.each(STAYING_KINDS)('%s is counted and read by one question: live, in these workspaces, made by these people', async (kind) => {
        const asked: unknown[] = [];
        const model = {
            count: async ({ where }: { where: unknown }) => asked.push(where),
            findMany: async ({ where, take }: { where: unknown; take: number }) => {
                asked.push(where);
                expect(take).toBe(5);
                return [];
            },
        };
        const db = new Proxy({}, { get: () => model }) as never;
        const now = new Date(0);
        const scope = { tenantIds: ['t'], makers: { in: ['u'] } };
        await countStayingAccess(db, kind, scope, now);
        await readStayingAccess(db, kind, scope, now, 5);
        expect(asked).toHaveLength(2);
        expect(asked[1]).toEqual(asked[0]);
        const where = JSON.stringify(asked[0]);
        for (const term of ['"tenantId":{"in":["t"]}', '{"in":["u"]}', '"revokedAt":null']) expect(where).toContain(term);
    });
});

describe('the list of what people who left still have', () => {
    it('names every kind once, but the two nobody lists, and folds what normally goes on', () => {
        const listed = [...LEFT_BEHIND_ORDER];
        expect(new Set(listed).size).toBe(listed.length);
        // A quote link and an invitation to another workspace's agent end by themselves within days.
        expect([...listed, 'PEER_INVITATION', 'QUOTE_LINK'].sort()).toEqual([...STOPPING_KINDS, ...STAYING_KINDS].sort());
        // A sync token is to be replaced (owner decision 2), so it is never among what is folded.
        expect([...USUALLY_KEPT].sort()).toEqual(STAYING_KINDS.filter((k) => k !== 'SCIM_TOKEN').sort());
        expect(listed.slice(-USUALLY_KEPT.size).every((k) => USUALLY_KEPT.has(k))).toBe(true);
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
        expect(await countLeaverAccess(db, { tenantIds: ['t'], makers: { in: [] } }, new Date())).toEqual([]);
        expect(await readLeaverAccess(db, { tenantIds: [] }, new Date(), { kinds: STOPPING_KINDS, take: 1 })).toEqual([]);
        expect(db.$queryRawUnsafe).not.toHaveBeenCalled();
    });
});
