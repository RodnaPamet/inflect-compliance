/**
 * The soft-delete extension's writes and reads, driven through its handlers:
 * a bulk delete inside a tenant transaction goes to that transaction's writer
 * stamped with the actor, outside one it goes to the client's own updateMany
 * with no actor, and a read that names `deletedAt` itself (or has no where)
 * is filtered only as the caller asked.
 */
import { runWithAuditContext, type SoftDeleteWriter } from '@/lib/audit-context';
import { withSoftDeleteExtension } from '@/lib/soft-delete';

type Handler = (a: { model: string; args: Record<string, unknown>; query: (a: unknown) => Promise<unknown> }) => Promise<unknown>;

function extensionOver(client: Record<string, unknown>): Record<string, Handler> {
    let captured: { query: { $allModels: Record<string, Handler> } } | undefined;
    withSoftDeleteExtension({
        ...client,
        $extends: (cfg: unknown) => {
            captured = cfg as { query: { $allModels: Record<string, Handler> } };
            return client;
        },
    });
    if (!captured) throw new Error('extension not built');
    return captured.query.$allModels;
}

describe('soft-delete extension', () => {
    it('sends a bulk delete in a tenant transaction to its writer, stamped with the actor', async () => {
        const updateMany = jest.fn();
        const handlers = extensionOver({ risk: { update: jest.fn(), updateMany } });
        const writer = jest.fn<ReturnType<SoftDeleteWriter>, Parameters<SoftDeleteWriter>>().mockResolvedValue({ count: 2 });
        const query = jest.fn();

        const out = await runWithAuditContext({ tenantId: 't1', actorUserId: 'user-elena', softDeleteWrite: writer }, () =>
            handlers.deleteMany({ model: 'Risk', args: { where: { tenantId: 't1' } }, query }),
        );

        expect(out).toEqual({ count: 2 });
        expect(query).not.toHaveBeenCalled();
        expect(updateMany).not.toHaveBeenCalled();
        const [model, args, many] = writer.mock.calls[0];
        expect([model, many]).toEqual(['Risk', true]);
        expect(args.where).toEqual({ tenantId: 't1' });
        expect(args.data.deletedByUserId).toBe('user-elena');
        expect(args.data.deletedAt).toBeInstanceOf(Date);
    });

    it("sends a bulk delete outside a transaction to the client's own updateMany, with no actor", async () => {
        const updateMany = jest.fn().mockResolvedValue({ count: 1 });
        const handlers = extensionOver({ asset: { update: jest.fn(), updateMany } });

        const out = await handlers.deleteMany({ model: 'Asset', args: { where: { id: 'a-1' } }, query: jest.fn() });

        expect(out).toEqual({ count: 1 });
        const arg = updateMany.mock.calls[0][0] as { where: unknown; data: { deletedByUserId: unknown; deletedAt: unknown } };
        expect(arg.where).toEqual({ id: 'a-1' });
        expect(arg.data.deletedByUserId).toBeNull();
        expect(arg.data.deletedAt).toBeInstanceOf(Date);
    });

    it('sends a single delete in a tenant transaction to its writer as one row', async () => {
        const handlers = extensionOver({ policy: { update: jest.fn(), updateMany: jest.fn() } });
        const writer = jest.fn<ReturnType<SoftDeleteWriter>, Parameters<SoftDeleteWriter>>().mockResolvedValue({ id: 'p-1' });

        await runWithAuditContext({ tenantId: 't1', softDeleteWrite: writer }, () =>
            handlers.delete({ model: 'Policy', args: { where: { id: 'p-1' } }, query: jest.fn() }),
        );

        const [model, args, many] = writer.mock.calls[0];
        expect([model, many]).toEqual(['Policy', false]);
        expect(args.data.deletedByUserId).toBeNull();
    });

    it('leaves a read that names deletedAt itself as the caller wrote it', async () => {
        const handlers = extensionOver({});
        const query = jest.fn().mockResolvedValue([]);
        const args = { where: { tenantId: 't1', deletedAt: { not: null } } };

        await handlers.findMany({ model: 'Control', args, query });

        expect(query).toHaveBeenCalledWith(args);
    });

    it('adds the not-deleted filter to a read with no where at all', async () => {
        const handlers = extensionOver({});
        const query = jest.fn().mockResolvedValue(0);

        await handlers.count({ model: 'Vendor', args: {}, query });

        expect(query).toHaveBeenCalledWith({ where: { deletedAt: null } });
    });
});
