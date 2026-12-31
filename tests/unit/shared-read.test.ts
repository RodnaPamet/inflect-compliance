/**
 * The reads of one request go through one read-only transaction, one after another
 * (`src/lib/db/shared-read.ts`): who joins, who never does, and what an answer kept in the
 * transaction may stand for. That it is one transaction of Postgres too, bound to the
 * workspace, is `tests/integration/pm-reads-together.test.ts`.
 */
import type { PrismaTx } from '@/lib/db-context';
import { JOIN_WITHIN_MS, endSharedRead, inReadTransaction, onceInRead, readsInTurn } from '@/lib/db/shared-read';

/** A database whose transactions are counted: `t1`, `t2`, … */
function database() {
    const log: string[] = [];
    let n = 0;
    const open = async (within: (tx: PrismaTx) => Promise<unknown>) => {
        const name = `t${(n += 1)}`;
        log.push(`+${name}`);
        await Promise.resolve();
        try {
            return await within({ name } as unknown as PrismaTx);
        } finally {
            log.push(`-${name}`);
        }
    };
    const nameOf = async (tx: PrismaTx) => (tx as unknown as { name: string }).name;
    return { log, open, read: (bound = 'acme') => inReadTransaction(bound, open, nameOf) };
}

afterEach(() => jest.restoreAllMocks());

describe('reads one after another', () => {
    it('share a transaction, which ends with the request', async () => {
        const { log, read } = database();
        expect(await readsInTurn(async () => [await read(), await read(), await read()])).toEqual(['t1', 't1', 't1']);
        expect(log).toEqual(['+t1', '-t1']);
    });

    it('have one each outside of a request that says so', async () => {
        const { log, read } = database();
        expect([await read(), await read()]).toEqual(['t1', 't2']);
        expect(log).toEqual(['+t1', '-t1', '+t2', '-t2']);
    });

    it('never share it with another workspace, person or set of modules, and hold one at a time', async () => {
        const { log, read } = database();
        expect(await readsInTurn(async () => [await read('acme'), await read('beta'), await read('acme')])).toEqual(['t1', 't2', 't3']);
        expect(log).toEqual(['+t1', '-t1', '+t2', '-t2', '+t3', '-t3']);
    });

    it('never join one that is older than a second', async () => {
        const { read } = database();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000);
        await readsInTurn(async () => {
            expect(await read()).toBe('t1');
            clock.mockReturnValue(1_000 + JOIN_WITHIN_MS);
            expect(await read()).toBe('t1');
            clock.mockReturnValue(1_001 + JOIN_WITHIN_MS);
            expect(await read()).toBe('t2');
        });
    });

    it('let go of it before a transaction of another kind', async () => {
        const { log, read } = database();
        await readsInTurn(async () => {
            await read();
            await endSharedRead();
            expect(log).toEqual(['+t1', '-t1']);
            expect(await read()).toBe('t2');
        });
    });
});

describe('a read never harms another', () => {
    it('two at once have one each, and neither waits', async () => {
        const { open } = database();
        const inside: string[] = [];
        const slow = (name: string) => inReadTransaction('acme', open, async (tx) => {
            inside.push(name);
            await new Promise((resolve) => setImmediate(resolve));
            inside.push(name);
            return tx;
        });
        const [a, b] = await readsInTurn(() => Promise.all([slow('a'), slow('b')]));
        expect(a).not.toBe(b);
        expect([...inside].sort()).toEqual(['a', 'a', 'b', 'b']);
        expect(inside.slice(0, 2).sort()).toEqual(['a', 'b']);
    });

    it('one inside another has its own', async () => {
        const { open, read } = database();
        const inner = await readsInTurn(() => inReadTransaction('acme', open, async () => read()));
        expect(inner).toBe('t2');
    });

    it('one that fails ends the shared transaction, and the next has a new one', async () => {
        const { log, open, read } = database();
        await readsInTurn(async () => {
            await read();
            await expect(inReadTransaction('acme', open, async () => Promise.reject(new Error('not found')))).rejects.toThrow('not found');
            expect(log).toEqual(['+t1', '-t1']);
            expect(await read()).toBe('t2');
        });
    });

    it('one that cannot open its transaction says so, and the next tries again', async () => {
        const { read } = database();
        await readsInTurn(async () => {
            await expect(inReadTransaction('acme', async () => Promise.reject(new Error('no connection')), async () => 1)).rejects.toThrow('no connection');
            expect(await read()).toBe('t1');
        });
    });

    it('a request that fails lets go of it too', async () => {
        const { log, read } = database();
        await expect(readsInTurn(async () => {
            await read();
            throw new Error('gone');
        })).rejects.toThrow('gone');
        expect(log).toEqual(['+t1', '-t1']);
    });

    it('one that nobody waited for shares nothing once the request is over, and leaves nothing open', async () => {
        const { log, read } = database();
        let late: Promise<string[]> | undefined;
        await expect(readsInTurn(async () => {
            late = read().then(async (first) => [first, await read()]);
            throw new Error('gone');
        })).rejects.toThrow('gone');
        expect(await late).toEqual(['t1', 't2']);
        expect(log).toEqual(['+t1', '-t1', '+t2', '-t2']);
    });

    it('a shared transaction is told that it is one, so that the read which joins last keeps its time', async () => {
        const { open } = database();
        const told: boolean[] = [];
        const read = () => inReadTransaction('acme', (within, shared) => (told.push(shared), open(within)), async () => undefined);
        await readsInTurn(read);
        await read();
        expect(told).toEqual([true, false]);
    });
});

describe('an answer kept in a transaction', () => {
    const counted = () => {
        let asked = 0;
        return { make: async () => (asked += 1), times: () => asked };
    };

    it('is asked once in one read-only transaction, by what was asked', async () => {
        const { open } = database();
        const one = counted();
        const other = counted();
        await inReadTransaction('acme', open, async (tx) => {
            expect(await Promise.all([onceInRead(tx, 'one', one.make), onceInRead(tx, 'one', one.make), onceInRead(tx, 'other', other.make)])).toEqual([1, 1, 1]);
        });
        await inReadTransaction('acme', open, async (tx) => onceInRead(tx, 'one', one.make));
        expect([one.times(), other.times()]).toEqual([2, 1]);
    });

    it('and at every call in any other', async () => {
        const one = counted();
        const db = {} as PrismaTx;
        await onceInRead(db, 'one', one.make);
        await onceInRead(db, 'one', one.make);
        expect(one.times()).toBe(2);
    });
});
