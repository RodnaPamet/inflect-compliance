/**
 * The member-removal hooks' order (P8): every module's first pass, then the
 * membership's row lock, then every module's second pass. The database
 * behaviour is `tests/integration/member-removal-hooks.test.ts`.
 */
import {
    MEMBER_REMOVAL_HOOKS,
    runMemberRemovalHooks,
    type MemberRemovalHook,
} from '@/app-layer/usecases/member-removal-hooks';
import { GRANTED_MODULES } from '@/lib/modules/gate';
import { makeRequestContext } from '../helpers/make-context';
import type { PrismaTx } from '@/lib/db-context';

const member = { tenantId: 't-1', userId: 'u-1', membershipId: 'm-1' };

it('names every granted module', () => {
    expect(Object.keys(MEMBER_REMOVAL_HOOKS).sort()).toEqual([...GRANTED_MODULES].sort());
});

it('runs every first pass, then locks the membership, then every second pass', async () => {
    const order: string[] = [];
    const db = {
        $executeRawUnsafe: jest.fn(async (sql: string, ...values: unknown[]) => {
            order.push(`lock ${sql.includes('FOR UPDATE') ? 'FOR UPDATE' : sql} ${values.join(',')}`);
            return 1;
        }),
    } as unknown as PrismaTx;
    const hook = (name: string): MemberRemovalHook => ({
        beforeMembershipLock: async (_db, _ctx, m) => void order.push(`${name} before ${m.userId}`),
        afterMembershipLock: async (_db, _ctx, m) => void order.push(`${name} after ${m.userId}`),
    });
    await runMemberRemovalHooks(db, makeRequestContext('ADMIN', { tenantId: 't-1' }), member, [hook('a'), hook('b'), {}]);
    expect(order).toEqual(['a before u-1', 'b before u-1', 'lock FOR UPDATE m-1,t-1', 'a after u-1', 'b after u-1']);
});

it('locks the membership even when no module registers a hook', async () => {
    const db = { $executeRawUnsafe: jest.fn(async () => 1) } as unknown as PrismaTx;
    await runMemberRemovalHooks(db, makeRequestContext('ADMIN', { tenantId: 't-1' }), member, []);
    expect(db.$executeRawUnsafe).toHaveBeenCalledTimes(1);
});
