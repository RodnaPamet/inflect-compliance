/**
 * The member-removal hooks' order (P8, #6908): every module's rows held, then the
 * membership, the rows read again, and begun anew where one of them is not held;
 * then every module's rows cleared; and, only once the removal has committed,
 * what the clearing left for then. The database behaviour is
 * `tests/integration/member-removal-hooks.test.ts` and, two and three people at
 * once, `tests/integration/pm-member-removal-races.test.ts`.
 */
import {
    MEMBER_REMOVAL_HOOKS,
    runAfterMemberRemoved,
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

/** A database that writes down what is asked of it, the membership's lock by its values. */
function noting(order: string[]): PrismaTx {
    return {
        $executeRawUnsafe: jest.fn(async (sql: string, ...values: unknown[]) => {
            order.push(sql.includes('FOR UPDATE') ? `lock ${values.join(',')}` : sql.replace(/ member_removal$/, ''));
            return 1;
        }),
    } as unknown as PrismaTx;
}

it('holds every row that names the person, then the membership, looks again, and only then clears', async () => {
    const order: string[] = [];
    const hook = (name: string): MemberRemovalHook => ({
        rowsNaming: async (_db, _ctx, m, lock) => {
            order.push(`${name} ${lock ? 'holds' : 'reads'} ${m.userId}`);
            return [`${name}-row`];
        },
        afterMembershipLock: async (_db, _ctx, m) => void order.push(`${name} clears ${m.userId}`),
    });
    await runMemberRemovalHooks(noting(order), makeRequestContext('ADMIN', { tenantId: 't-1' }), member, [hook('a'), hook('b'), {}]);
    expect(order).toEqual(['SAVEPOINT', 'a holds u-1', 'b holds u-1', 'lock m-1,t-1', 'a reads u-1', 'b reads u-1', 'RELEASE SAVEPOINT', 'a clears u-1', 'b clears u-1']);
});

/** A module whose rows are, look by look, `found`: held, read again, held, read again. */
async function removing(found: string[][]): Promise<string[]> {
    const order: string[] = [];
    let at = 0;
    const hook: MemberRemovalHook = {
        rowsNaming: async (_db, _ctx, _m, lock) => {
            order.push(lock ? 'hold' : 'read');
            return found[Math.min(at++, found.length - 1)]!;
        },
        afterMembershipLock: async () => void order.push('clear'),
    };
    await runMemberRemovalHooks(noting(order), makeRequestContext('ADMIN', { tenantId: 't-1' }), member, [hook]);
    return order;
}

it('lets go of the membership and begins again when a row names the person that is not held; one that names them no more is none', async () => {
    const [once, again] = [['hold', 'lock m-1,t-1', 'read'], 'ROLLBACK TO SAVEPOINT'];
    expect(await removing([['x', 'y'], ['x']])).toEqual(['SAVEPOINT', ...once!, 'RELEASE SAVEPOINT', 'clear']);
    expect(await removing([['x'], ['x', 'new'], ['x', 'new']])).toEqual(['SAVEPOINT', ...once!, again, ...once!, 'RELEASE SAVEPOINT', 'clear']);
});

it('is not kept from removing somebody whom others name again and again: the fifth time the rows are held beside the membership', async () => {
    const order = await removing(Array.from({ length: 12 }, (_, i) => [`row-${i}`]));
    expect(order.filter((o) => o === 'ROLLBACK TO SAVEPOINT')).toHaveLength(4);
    expect(order.slice(-6)).toEqual(['hold', 'lock m-1,t-1', 'read', 'hold', 'RELEASE SAVEPOINT', 'clear']);
});

it('hands back what the clearing left for after the commit, and runs it before anyone is told, whatever fails', async () => {
    const order: string[] = [];
    const db = { $executeRawUnsafe: jest.fn(async () => 1) } as unknown as PrismaTx;
    const ctx = makeRequestContext('ADMIN', { tenantId: 't-1' });
    const failing: MemberRemovalHook = {
        afterMembershipLock: async () => async () => {
            order.push('first module');
            throw new Error('redis is down');
        },
    };
    const hook: MemberRemovalHook = {
        afterMembershipLock: async () => async () => void order.push('second module'),
        afterCommit: async () => void order.push('told'),
    };
    const left = await runMemberRemovalHooks(db, ctx, member, [failing, hook, {}]);
    expect(left).toHaveLength(2);
    expect(order).toEqual([]);
    await runAfterMemberRemoved(ctx, member, left, [failing, hook, {}]);
    expect(order).toEqual(['first module', 'second module', 'told']);
});

it('locks the membership even when no module registers a hook', async () => {
    const order: string[] = [];
    expect(await runMemberRemovalHooks(noting(order), makeRequestContext('ADMIN', { tenantId: 't-1' }), member, [])).toEqual([]);
    expect(order).toEqual(['SAVEPOINT', 'lock m-1,t-1', 'RELEASE SAVEPOINT']);
});
