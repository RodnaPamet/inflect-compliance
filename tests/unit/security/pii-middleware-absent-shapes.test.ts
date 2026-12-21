/**
 * `src/lib/security/pii-middleware.ts` given the shapes its sibling
 * tests never send: a query with no model, an action with no
 * arguments, an upsert carrying only one half, an update with no data,
 * a WHERE predicate that is neither a string nor an operator object,
 * a compound clause holding something that is not a clause, and a
 * result nested deeper than the relation walk follows.
 *
 * Each is a call Prisma can make (an IS NULL lookup, a raw
 * `update({ where })`, a relation-only include), so each must reach the
 * database unchanged where nothing is managed, and still be encrypted
 * or rewritten where something is. Real encryption throughout, as in
 * `pii-middleware-bulk-and-nested.test.ts`.
 */
import { piiEncryptionMiddleware } from '@/lib/security/pii-middleware';
import {
    hashForLookup,
    encryptField,
    decryptField,
    isEncryptedValue,
} from '@/lib/security/encryption';

type MiddlewareParams = Parameters<typeof piiEncryptionMiddleware>[0];

async function run(
    params: MiddlewareParams,
    dbResult: unknown = null,
): Promise<{ sent: MiddlewareParams; received: unknown }> {
    let sent: MiddlewareParams | undefined;
    const received = await piiEncryptionMiddleware(params, async (p) => {
        sent = p;
        return dbResult;
    });
    if (!sent) throw new Error('next() was never called');
    return { sent, received };
}

describe('the first call through the middleware', () => {
    it('logs its first invocation once, naming no model when the call had none', async () => {
        await jest.isolateModulesAsync(async () => {
            // A fresh copy, so this is genuinely the first call it sees.
            const { logger } = await import('@/lib/observability/logger');
            const fresh = await import('@/lib/security/pii-middleware');
            const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);
            const next = async () => null;

            try {
                await fresh.piiEncryptionMiddleware({ action: 'queryRaw', args: {} }, next);
                await fresh.piiEncryptionMiddleware({ action: 'findMany', model: 'User', args: {} }, next);

                const firsts = info.mock.calls.filter(([event]) => event === 'pii.middleware_first_invocation');
                expect(firsts).toEqual([
                    ['pii.middleware_first_invocation', {
                        component: 'pii-middleware',
                        firstAction: 'queryRaw',
                        firstModel: null,
                    }],
                ]);
            } finally {
                info.mockRestore();
            }
        });
    });
});

describe('a query that names no model', () => {
    it('reaches the database unchanged and leaves its result as it came back', async () => {
        const stored = encryptField('raw@example.com');
        const row = { email: stored, tenantMemberships: [{ user: { email: stored } }] };

        const { sent, received } = await run(
            { action: 'findMany', args: { where: { email: 'raw@example.com' } } },
            [row],
        );

        // No model, so no field list: nothing rewritten…
        expect(sent.args.where).toEqual({ email: 'raw@example.com' });
        // …and no relations known, so nothing below is walked either.
        expect(received).toEqual([{ email: stored, tenantMemberships: [{ user: { email: stored } }] }]);
    });
});

describe('a managed model called with no arguments at all', () => {
    it('a findMany with no args reaches the database and still decrypts the rows', async () => {
        const { sent, received } = await run(
            { action: 'findMany', model: 'User', args: undefined as unknown as MiddlewareParams['args'] },
            [{ email: encryptField('a@b.com') }],
        );

        expect(sent.args).toBeUndefined();
        expect(received).toEqual([{ email: 'a@b.com' }]);
    });

    it('a createMany with no args reaches the database untouched', async () => {
        const { sent } = await run({
            action: 'createMany',
            model: 'User',
            args: undefined as unknown as MiddlewareParams['args'],
        });

        expect(sent.args).toBeUndefined();
    });
});

describe('an upsert carrying only one half', () => {
    it('encrypts the update when there is no create, and still rewrites the where', async () => {
        const { sent } = await run({
            action: 'upsert',
            model: 'User',
            args: { where: { email: 'old@b.com' }, update: { email: 'new@b.com' } },
        });

        expect(sent.args.create).toBeUndefined();
        const update = sent.args.update as Record<string, unknown>;
        expect(isEncryptedValue(update.email as string)).toBe(true);
        expect(decryptField(update.email as string)).toBe('new@b.com');
        expect(update.emailHash).toBe(hashForLookup('new@b.com'));
        expect(sent.args.where).toEqual({ emailHash: hashForLookup('old@b.com') });
    });

    it('encrypts the create when there is no update', async () => {
        const { sent } = await run({
            action: 'upsert',
            model: 'User',
            args: { where: { id: 'u1' }, create: { email: 'c@b.com', name: 'Petar' } },
        });

        expect(sent.args.update).toBeUndefined();
        const create = sent.args.create as Record<string, unknown>;
        expect(decryptField(create.email as string)).toBe('c@b.com');
        expect(decryptField(create.name as string)).toBe('Petar');
        expect(create.emailHash).toBe(hashForLookup('c@b.com'));
    });
});

describe('an update with no data', () => {
    it('still redirects its where to the hash column', async () => {
        const { sent } = await run({
            action: 'update',
            model: 'User',
            args: { where: { email: 'x@b.com' } },
        });

        expect(sent.args.data).toBeUndefined();
        expect(sent.args.where).toEqual({ emailHash: hashForLookup('x@b.com') });
    });
});

describe('a where predicate that is neither a string nor an operator object', () => {
    it.each([
        ['null (an IS NULL lookup)', null],
        ['a number', 7],
        ['an array', ['a@b.com']],
    ])('leaves %s on the field as it was, rather than inventing a hash', async (_label, predicate) => {
        const { sent } = await run({
            action: 'findFirst',
            model: 'User',
            args: { where: { email: predicate } },
        });

        expect(sent.args.where).toEqual({ email: predicate });
    });
});

describe('a compound clause holding something that is not a clause', () => {
    it('steps over it and still rewrites the clauses beside it', async () => {
        const { sent } = await run({
            action: 'findFirst',
            model: 'User',
            args: { where: { OR: [null, 'stray', { email: 'a@b.com' }] } },
        });

        expect(sent.args.where).toEqual({
            OR: [null, 'stray', { emailHash: hashForLookup('a@b.com') }],
        });
    });
});

describe('a result nested deeper than the relation walk follows', () => {
    /**
     * User → tenantMemberships → user → … alternates User and
     * TenantMembership, so the User at an even depth is managed. The
     * walk decrypts a record at the last depth it follows (8) and walks
     * nothing below it.
     */
    function chainOfUsers(): { root: Record<string, unknown>; deepest: Record<string, unknown>; below: Record<string, unknown> } {
        const below = { emailAtLinkTime: encryptField('link@b.com') };
        const deepest: Record<string, unknown> = { email: encryptField('d8@b.com'), identityLinks: [below] };
        let node: Record<string, unknown> = deepest;
        for (let depth = 6; depth >= 0; depth -= 2) {
            node = { email: encryptField(`d${depth}@b.com`), tenantMemberships: [{ user: node }] };
        }
        return { root: node, deepest, below };
    }

    it('decrypts every User down to depth 8 and leaves the record at depth 9 as stored', async () => {
        const { root, deepest, below } = chainOfUsers();
        const storedBelow = below.emailAtLinkTime;

        await run({ action: 'findUnique', model: 'User', args: { where: { id: 'u0' } } }, root);

        let node: Record<string, unknown> = root;
        for (let depth = 0; depth < 8; depth += 2) {
            expect(node.email).toBe(`d${depth}@b.com`);
            node = ((node.tenantMemberships as Array<Record<string, unknown>>)[0].user) as Record<string, unknown>;
        }
        expect(node).toBe(deepest);
        expect(deepest.email).toBe('d8@b.com');
        expect(below.emailAtLinkTime).toBe(storedBelow);
    });

    it('decrypts that same identity link when it sits within the walk', async () => {
        const link = { emailAtLinkTime: encryptField('near@b.com') };

        await run(
            { action: 'findUnique', model: 'User', args: { where: { id: 'u0' } } },
            { email: encryptField('top@b.com'), identityLinks: [link] },
        );

        expect(link.emailAtLinkTime).toBe('near@b.com');
    });
});
