/**
 * What a caller writes is text, whatever it looks like.
 *
 * A manifest field that starts with an envelope prefix is a sentence somebody
 * typed, so the write path seals it like any other and a read gives back exactly
 * what was written. The reverse holds on the way out: only a field the write
 * path seals is opened, and a value that cannot be an envelope is text.
 *
 * `tests/integration/field-encryption-caller-text.test.ts` proves the same on a
 * real Postgres through the application's own client.
 */
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { randomBytes } from 'crypto';
import { DecryptIntegrityError, _internals, withEncryptionExtension } from '@/lib/db/encryption-middleware';
import { piiEncryptionMiddleware, withPiiEncryptionExtension } from '@/lib/security/pii-middleware';
import { decryptField, decryptWithKey, encryptField, encryptWithKey } from '@/lib/security/encryption';

type Row = Record<string, unknown>;

const { walkWriteArgument, walkReadResult } = _internals;
const DEK = randomBytes(32);
const pairOf = (dek: Buffer | null) =>
    ({ primary: dek, previous: null, reason: dek ? 'resolved' : 'by-design' }) as const;
const openWith = (dek: Buffer | null, value: unknown) =>
    dek ? decryptWithKey(dek, value as string) : decryptField(value as string);

/** Text that starts like an envelope, up to a value the product itself sealed. */
const LOOKALIKES: [string, string][] = [
    ['a sentence with the old prefix', 'v1: first draft'],
    ['a sentence with the new prefix', 'v2: second draft'],
    ['the prefix alone', 'v2:'],
    ['base64 of the right length', `v2:${randomBytes(48).toString('base64')}`],
    ['a value sealed under the global key', encryptField('sealed elsewhere')],
    ['a value sealed under the workspace key', encryptWithKey(DEK, 'sealed elsewhere')],
];

describe.each([
    ['the workspace key', DEK],
    ['the global key', null],
])('writing under %s', (_label, dek) => {
    it.each(LOOKALIKES)('seals %s and reads it back as written', (_name, text) => {
        // A manifest model, its nested child, both `{ set }` forms, and a model
        // that is sealed by field name.
        const task: Row = {
            description: text,
            resolution: { set: text },
            comments: { create: [{ body: text }], update: { where: { id: 'c' }, data: { body: { set: text } } } },
        };
        const policy: Row = { description: text };
        walkWriteArgument(task, 'Task', dek);
        walkWriteArgument(policy, 'Policy', dek);

        const comments = task.comments as { create: Row[]; update: { data: { body: Row } } };
        const stored = [
            task.description,
            (task.resolution as Row).set,
            comments.create[0].body,
            comments.update.data.body.set,
            policy.description,
        ];
        expect(stored.filter((value) => value === text)).toEqual([]);
        expect(stored.map((value) => openWith(dek, value))).toEqual(stored.map(() => text));

        const read = { description: stored[0], comments: [{ body: stored[2] }] };
        walkReadResult(read, 'Task', pairOf(dek));
        expect(read).toEqual({ description: text, comments: [{ body: text }] });
        walkReadResult(policy, 'Policy', pairOf(dek));
        expect(policy).toEqual({ description: text });
    });
});

describe('one value is sealed once', () => {
    it('when one object is reached by several paths of the same write', () => {
        const comment = { body: 'shared row' };
        const set = { set: 'shared operator' };
        const task: Row = {
            description: set,
            resolution: set,
            comments: { create: [comment, comment], connectOrCreate: { where: { id: 'c' }, create: comment } },
        };
        walkWriteArgument(task, 'Task', DEK);

        expect(openWith(DEK, comment.body)).toBe('shared row');
        expect(openWith(DEK, (task.description as Row).set)).toBe('shared operator');
        expect(openWith(DEK, (task.resolution as Row).set)).toBe('shared operator');
    });

    it('when an upsert gives one object as both halves, in both layers', async () => {
        const half: Row = { description: 'one object' };
        await extensionHandler()({
            model: 'Task',
            operation: 'upsert',
            args: { where: { id: 't' }, create: half, update: half },
            query: async () => null,
        });
        expect(openWith(null, half.description)).toBe('one object');

        const person: Row = { name: 'v1: Ana' };
        await piiEncryptionMiddleware(
            { action: 'upsert', model: 'User', args: { create: person, update: person } },
            async () => null,
        );
        expect(openWith(null, person.name)).toBe('v1: Ana');
    });

    it('when a layer is composed onto a client that already carries it', () => {
        for (const compose of [withEncryptionExtension, withPiiEncryptionExtension]) {
            const once = compose(fakeClient());
            expect(compose(once)).toBe(once);
        }
    });
});

describe('only what the write path seals is opened', () => {
    const sealed = encryptWithKey(DEK, 'sealed elsewhere');

    it.each([
        ['a clear column that shares a name with a sealed one', 'Asset', { risks: [{ risk: { description: sealed } }] }],
        ['the same column read directly', 'Risk', { description: sealed }],
        ['a key inside a Json column', 'Task', { metadataJson: { description: sealed, comments: [{ body: sealed }] } }],
    ])('leaves %s as it is stored', (_name, model, row) => {
        const read = structuredClone(row);
        walkReadResult(read, model, pairOf(DEK));
        expect(read).toEqual(row);
    });

    it('returns text that merely starts with the prefix, and still refuses a damaged envelope', () => {
        const rows = [{ body: 'v2: second draft' }, { body: 'v1:' }, { body: sealed }];
        walkReadResult(rows, 'TaskComment', pairOf(DEK));
        expect(rows.map((r) => r.body)).toEqual(['v2: second draft', 'v1:', 'sealed elsewhere']);

        const damaged = encryptWithKey(randomBytes(32), 'another key');
        expect(() => walkReadResult([{ body: damaged }], 'TaskComment', pairOf(DEK))).toThrow(DecryptIntegrityError);
    });
});

type Operation = (p: {
    model: string;
    operation: string;
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
}) => Promise<unknown>;

interface ExtensionConfig {
    client?: Row;
    query: { $allModels: { $allOperations: Operation } };
}

interface FakeClient {
    $extends(cfg: ExtensionConfig): FakeClient;
}

/** The part of a Prisma client `$extends` uses, keeping what a layer adds. */
function fakeClient(onExtend: (cfg: ExtensionConfig) => void = () => undefined): FakeClient {
    const client: FakeClient = {
        $extends(cfg) {
            onExtend(cfg);
            return { ...client, ...cfg.client };
        },
    };
    return client;
}

function extensionHandler(): Operation {
    let handler: Operation | undefined;
    withEncryptionExtension(fakeClient((cfg) => (handler = cfg.query.$allModels.$allOperations)));
    return handler!;
}
