/**
 * A nested write is encrypted exactly as the same write made directly on the
 * model it reaches.
 *
 * Prisma runs the encryption extension once, for the outermost model, so every
 * payload below it is encrypted only if the write walk finds it. A shape the
 * walk does not know stores plaintext in a column that is meant to hold
 * ciphertext, and nothing fails: the write succeeds, and a read returns the
 * plaintext as if it had been decrypted. So the shapes are proved here over
 * every relation Prisma's own data model holds, not over a few examples.
 */

jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { Prisma } from '@prisma/client';
import { _internals, withEncryptionExtension } from '@/lib/db/encryption-middleware';
import { encryptField, isEncryptedValue } from '@/lib/security/encryption';
import { ENCRYPTED_FIELDS, isEncryptedModel } from '@/lib/security/encrypted-fields';

const { walkWriteArgument } = _internals;

type Row = Record<string, unknown>;

// ─── Prisma's nested-write shapes ─────────────────────────────────────

const WHERE = { id: 'row-1', description: 'filter text', body: 'filter text' };

/** How each nested operation carries the data it writes. */
const NESTED_WRITES: Record<string, (data: () => Row) => Row> = {
    'create, one': (d) => ({ create: d() }),
    'create, a list': (d) => ({ create: [d(), d()] }),
    'createMany, a list': (d) => ({ createMany: { data: [d(), d()] } }),
    'createMany, one row': (d) => ({ createMany: { data: d() } }),
    'connectOrCreate, one': (d) => ({ connectOrCreate: { where: WHERE, create: d() } }),
    'connectOrCreate, a list': (d) => ({
        connectOrCreate: [
            { where: WHERE, create: d() },
            { where: WHERE, create: d() },
        ],
    }),
    'upsert, one': (d) => ({ upsert: { where: WHERE, create: d(), update: d() } }),
    'upsert, a list': (d) => ({
        upsert: [
            { where: WHERE, create: d(), update: d() },
            { where: WHERE, create: d(), update: d() },
        ],
    }),
    'update, the data itself': (d) => ({ update: d() }),
    'update, where and data': (d) => ({ update: { where: WHERE, data: d() } }),
    'update, a list of where and data': (d) => ({
        update: [
            { where: WHERE, data: d() },
            { where: WHERE, data: d() },
        ],
    }),
    'updateMany, one': (d) => ({ updateMany: { where: WHERE, data: d() } }),
    'updateMany, a list': (d) => ({
        updateMany: [
            { where: WHERE, data: d() },
            { where: WHERE, data: d() },
        ],
    }),
};

const models = Prisma.dmmf.datamodel.models;

/** Every relation in the schema: the parent, its field, and the model reached. */
const relations = models.flatMap((m) =>
    m.fields
        .filter((f) => f.kind === 'object')
        .map((f) => ({ parent: m.name, field: f.name, target: f.type })),
);

/** A row of `model` with text in every string column it has. */
function rowOf(model: string): Row {
    const fields = models.find((m) => m.name === model)!.fields;
    return Object.fromEntries(
        fields
            .filter((f) => f.kind === 'scalar' && f.type === 'String')
            .map((f) => [f.name, `text of ${f.name}`]),
    );
}

function encryptedKeysOf(row: Row): string[] {
    return Object.keys(row).filter((k) => isEncryptedValue(row[k] as string));
}

/** What a write made directly on `model` encrypts. */
const directWrites = new Map(
    [...new Set(relations.map((r) => r.target))].map((target) => {
        const row = rowOf(target);
        walkWriteArgument(row, target, null);
        return [target, encryptedKeysOf(row)];
    }),
);

describe('every relation, every nested-write shape', () => {
    it('has relations into encrypted models to prove it on', () => {
        // The cases below pass over an empty list too.
        expect(relations.filter((r) => isEncryptedModel(r.target)).length).toBeGreaterThan(100);
        expect(directWrites.get('TaskComment')).toEqual(['body']);
    });

    it.each(Object.keys(NESTED_WRITES))('%s: encrypts what a direct write encrypts', (shape) => {
        const wrong: string[] = [];
        for (const { parent, field, target } of relations) {
            const rows: Row[] = [];
            const nested = NESTED_WRITES[shape](() => {
                const row = rowOf(target);
                rows.push(row);
                return row;
            });

            walkWriteArgument({ [field]: nested }, parent, null);

            const direct = directWrites.get(target)!.join();
            if (!rows.every((row) => encryptedKeysOf(row).join() === direct)) {
                wrong.push(`${parent}.${field} (${target})`);
            }
        }
        expect(wrong).toEqual([]);
        // Ciphertext in a filter matches no row, so no `where` is ever touched.
        expect(WHERE).toEqual({ id: 'row-1', description: 'filter text', body: 'filter text' });
    });
});

describe('what a nested write must leave as it is', () => {
    it('leaves a field the reached model reads as plaintext, though another model encrypts it', () => {
        // `description` is encrypted on Task and not on Risk. Encrypting it on
        // the way into a Risk stores text no Risk read decrypts.
        const payload = {
            risk: { update: { description: 'shown in the register', threat: 'insider' } },
        };

        walkWriteArgument(payload, 'RiskTreatmentPlan', null);

        expect(ENCRYPTED_FIELDS.Task).toContain('description');
        expect(payload.risk.update.description).toBe('shown in the register');
        expect(isEncryptedValue(payload.risk.update.threat)).toBe(true);
    });

    it('leaves every argument that selects rows', () => {
        const filter = { body: 'filter text' };
        const payload = {
            comments: {
                connect: [{ id: 'c1' }],
                disconnect: [{ id: 'c2' }],
                set: [{ id: 'c3' }],
                delete: [{ id: 'c4', ...filter }],
                deleteMany: [filter],
            },
        };
        const before = structuredClone(payload);

        walkWriteArgument(payload, 'Task', null);

        expect(payload).toEqual(before);
    });

    it('leaves the content of a Json column that looks like a nested write', () => {
        const metadataJson = {
            update: { description: 'a change log entry' },
            createMany: { data: [{ body: 'text' }] },
        };
        const payload = { description: 'the task', metadataJson: structuredClone(metadataJson) };

        walkWriteArgument(payload, 'Task', null);

        expect(isEncryptedValue(payload.description)).toBe(true);
        expect(payload.metadataJson).toEqual(metadataJson);
    });

    it('leaves a `set` key inside a Json column whose name is an encrypted field name', () => {
        // A webhook's body is the sender's: `payloadJson` is encrypted text on
        // other models and Json here, where `{ set }` is not an operator.
        const payload = { payloadJson: { set: 'their value' } };

        walkWriteArgument(payload, 'IntegrationWebhookEvent', null);

        expect(payload).toEqual({ payloadJson: { set: 'their value' } });
    });
});

describe('deeper than one level', () => {
    it('follows each relation from the model it was reached through', () => {
        // Plan → risk → plans: `description` is plaintext on the risk at the
        // second level, `closingRemark` is encrypted on the plan at the third.
        const plan = { closingRemark: 'third level' };
        const risk = {
            description: 'second level, shown in the register',
            threat: 'second level',
            treatmentPlans: { update: [{ where: { id: 'p2' }, data: plan }] },
        };
        const payload = { closingRemark: 'top level', risk: { update: { data: risk } } };

        walkWriteArgument(payload, 'RiskTreatmentPlan', null);

        expect(isEncryptedValue(payload.closingRemark)).toBe(true);
        expect(risk.description).toBe('second level, shown in the register');
        expect(isEncryptedValue(risk.threat)).toBe(true);
        expect(isEncryptedValue(plan.closingRemark)).toBe(true);

        // One level further down, a model that leaves `description` in plaintext
        // is still told apart from one that encrypts it.
        const deepRisk = { description: 'fourth level', vulnerability: 'fourth level' };
        const deep = {
            treatmentPlans: { create: { milestones: { create: { description: 'a step' } }, risk: { update: deepRisk } } },
        };
        walkWriteArgument({ risk: { update: deep } }, 'AssetRiskLink', null);

        expect(isEncryptedValue(deep.treatmentPlans.create.milestones.create.description)).toBe(true);
        expect(deepRisk.description).toBe('fourth level');
        expect(isEncryptedValue(deepRisk.vulnerability)).toBe(true);
    });

    it('still encrypts below a field the data model does not know', () => {
        const payload = { notInTheSchema: { update: [{ where: {}, data: { threat: 'text' } }] } };

        walkWriteArgument(payload, 'Task', null);

        expect(isEncryptedValue(payload.notInTheSchema.update[0].data.threat)).toBe(true);
    });
});

describe('a value written as { set }', () => {
    it.each(['Task', '*'])('is encrypted like the bare value (%s)', (model) => {
        const payload = {
            description: { set: 'written with set' },
            title: { set: 'a title' },
            comments: { update: { where: { id: 'c1' }, data: { body: { set: 'nested set' } } } },
        };

        walkWriteArgument(payload, model, null);

        expect(isEncryptedValue(payload.description.set)).toBe(true);
        expect(isEncryptedValue(payload.comments.update.data.body.set)).toBe(true);
        expect(payload.title.set).toBe('a title');
    });

    it('is left alone when there is nothing to encrypt', () => {
        const sealed = encryptField('already sealed');
        for (const set of [null, '', sealed, undefined]) {
            const payload = { description: { set } };
            walkWriteArgument(payload, 'Task', null);
            expect(payload).toEqual({ description: { set } });
        }
    });
});

// ─── The operation dispatch ───────────────────────────────────────────

type Operation = (p: {
    model: string;
    operation: string;
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
}) => Promise<unknown>;

function extensionHandler(): Operation {
    let handler: Operation | undefined;
    const client = {
        $extends(cfg: { query: { $allModels: { $allOperations: Operation } } }) {
            handler = cfg.query.$allModels.$allOperations;
            return client;
        },
    };
    withEncryptionExtension(client);
    return handler!;
}

describe('through the client extension', () => {
    it.each([
        ['update', ['data']],
        ['upsert', ['create', 'update']],
    ])('resolves nested relations for an outer model that is not encrypted (%s)', async (operation, parts) => {
        // The outer model must reach the walk under its own name: without it,
        // `risk` cannot be resolved and `description` is encrypted by name.
        const args: Row = { where: { id: 'l1' } };
        for (const part of parts) {
            args[part] = { risk: { update: { description: 'kept', threat: 'sealed' } } };
        }
        let sent: Row = {};
        await extensionHandler()({
            model: 'AssetRiskLink',
            operation,
            args,
            query: async (a) => {
                sent = structuredClone(a) as Row;
                return null;
            },
        });

        for (const part of parts) {
            const { update } = (sent[part] as { risk: { update: Record<string, string> } }).risk;
            expect(update.description).toBe('kept');
            expect(isEncryptedValue(update.threat)).toBe(true);
        }
    });

    it('encrypts what updateManyAndReturn writes and decrypts what it returns', async () => {
        let sent: { data: Row } | undefined;
        const result = await extensionHandler()({
            model: 'Task',
            operation: 'updateManyAndReturn',
            args: { where: { status: 'OPEN' }, data: { resolution: 'closed together' } },
            query: async (args) => {
                sent = structuredClone(args) as { data: Row };
                return [{ id: 't1', ...sent.data }];
            },
        });

        expect(isEncryptedValue(sent!.data.resolution as string)).toBe(true);
        expect(result).toEqual([{ id: 't1', resolution: 'closed together' }]);
    });
});
