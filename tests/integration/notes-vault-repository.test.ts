/**
 * The notes vault's two tables over a real database, through
 * `NotesVaultRepository` with RLS live (`runInTenantContext`).
 *
 *   - Two workspaces: B reads, counts, changes and deletes nothing of A's, and
 *     the composite FK refuses a B note in A's vault even for a superuser.
 *   - At rest: folders, paths and texts are ciphertext.
 *   - A batch keeps a note's row, and writes its text again only when it changed.
 *   - A removed note takes its chunks, and nobody else's, in one transaction.
 *   - The index page and its stamp follow the digest, not the row.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup, keyedChangeDigest } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import { NotesVaultRepository, type NoteUpsert } from '@/app-layer/repositories/NotesVaultRepository';
import type { RequestContext } from '@/app-layer/types';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `nvault-${randomUUID().slice(0, 8)}`;
const TA = `t-${SUITE}-a`;
const TB = `t-${SUITE}-b`;
const USER = `u-${SUITE}`;
const ctxOf = (tenantId: string): RequestContext =>
    makeRequestContext('ADMIN', { tenantId, tenantSlug: tenantId, userId: USER });
const A = ctxOf(TA);
const B = ctxOf(TB);

const inA = <T,>(fn: (db: PrismaTx) => Promise<T>): Promise<T> => runInTenantContext(A, fn);
const inB = <T,>(fn: (db: PrismaTx) => Promise<T>): Promise<T> => runInTenantContext(B, fn);

const note = (path: string, text: string): NoteUpsert => ({
    path,
    text,
    pathDigest: keyedChangeDigest('knowledge-note-path', path),
    contentDigest: keyedChangeDigest('knowledge-note-text', `${path}\u0000${text}`),
    bytes: Buffer.byteLength(text, 'utf8'),
    passagesLeftOut: 0,
});

async function start(ctx: RequestContext, importId: string, folders: string[] = ['People']): Promise<string> {
    const vault = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        return NotesVaultRepository.startImport(db, ctx, {
            importId,
            folders,
            expectedNotes: 2,
            importedByUserId: ctx.userId,
            at: new Date(),
        });
    });
    return vault.id;
}

async function store(ctx: RequestContext, vaultId: string, importId: string, notes: NoteUpsert[]) {
    return runInTenantContext(ctx, (db) => NotesVaultRepository.upsertNotes(db, ctx, vaultId, importId, notes));
}

/** Each stored note by its text, as its own workspace reads it. */
async function notesOf(ctx: RequestContext) {
    const rows = await runInTenantContext(ctx, (db) =>
        db.knowledgeNote.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { id: 'asc' }, take: 50 }),
    );
    return new Map(rows.map((r) => [r.vaultNotePath, r]));
}

async function addChunk(ctx: RequestContext, sourceModel: string, sourceId: string): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        db.knowledgeChunk.create({
            data: {
                tenantId: ctx.tenantId,
                sourceModel,
                sourceId,
                chunkIndex: 0,
                text: 'a chunk',
                contentHash: 'a'.repeat(64),
                chunkerRevision: 'paragraph@1',
            },
        }),
    );
}

async function chunkSources(tenantId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ sourceId: string }[]>`
        SELECT "sourceId" FROM "KnowledgeChunk" WHERE "tenantId" = ${tenantId} ORDER BY "sourceId"`;
    return rows.map((r) => r.sourceId);
}

describeFn('the notes vault store', () => {
    beforeAll(async () => {
        await prisma.$connect();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        // The audit trail names its actor by foreign key, so without a real one no row is written.
        const email = `${USER}@example.test`;
        await prisma.user.create({ data: { id: USER, email, emailHash: hashForLookup(email) } });
    });

    beforeEach(async () => {
        await prisma.knowledgeChunk.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
        await prisma.knowledgeVault.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [TA, TB]);
        await deleteAuditRowsForUsers(prisma, [USER]);
        for (const t of [TA, TB]) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.delete({ where: { id: USER } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('keeps folders, paths and texts as ciphertext and reads them back in its own workspace', async () => {
        const vaultId = await start(A, 'i1', ['People', 'Audit', 'People']);
        await store(A, vaultId, 'i1', [note('People/Maria Petrova.md', 'Maria runs the access review.')]);

        const [vault] = await prisma.$queryRaw<{ vaultFolders: string }[]>`
            SELECT "vaultFolders" FROM "KnowledgeVault" WHERE "id" = ${vaultId}`;
        const [row] = await prisma.$queryRaw<{ vaultNotePath: string; vaultNoteText: string }[]>`
            SELECT "vaultNotePath", "vaultNoteText" FROM "KnowledgeNote" WHERE "vaultId" = ${vaultId}`;
        const sealed = [vault.vaultFolders, row.vaultNotePath, row.vaultNoteText].filter((v) => v.startsWith('v2:'));
        expect(sealed).toHaveLength(3);

        const read = await inA((db) => NotesVaultRepository.findVault(db, A));
        expect(read).toMatchObject({ id: vaultId, vaultFolders: ['Audit', 'People'], currentImportId: 'i1', expectedNotes: 2 });
        const back = (await notesOf(A)).get('People/Maria Petrova.md');
        expect(back?.vaultNoteText).toBe('Maria runs the access review.');
    });

    it('no audit row carries a folder, a path or a text', async () => {
        const vaultId = await start(A, 'i1', ['Secret folder']);
        await store(A, vaultId, 'i1', [note('Secret folder/x.md', 'secret words')]);
        await store(A, vaultId, 'i1', [note('Secret folder/x.md', 'secret words, changed')]);
        const rows = await prisma.$queryRaw<{ row: string }[]>`
            SELECT row_to_json(a)::text AS row FROM "AuditLog" a WHERE a."tenantId" = ${TA}`;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.filter((r) => /secret/i.test(r.row))).toEqual([]);
    });

    it('B reads, counts, changes and deletes nothing of A, and deleting B’s vault leaves A’s chunks', async () => {
        const vaultA = await start(A, 'i1');
        const one = note('People/a.md', 'text of A');
        await store(A, vaultA, 'i1', [one]);
        const noteA = (await notesOf(A)).get('People/a.md')!;
        await addChunk(A, 'KnowledgeNote', noteA.id);

        await inB(async (db) => {
            expect(await NotesVaultRepository.findVault(db, B)).toBeNull();
            expect(await NotesVaultRepository.findByPathDigests(db, B, vaultA, [one.pathDigest])).toEqual([]);
            expect(await NotesVaultRepository.countAndBytes(db, B, vaultA)).toEqual({ notes: 0, bytes: 0, passagesLeftOut: 0 });
            expect(await NotesVaultRepository.pageUnindexed(db, B, { take: 10 })).toEqual([]);
            expect(await NotesVaultRepository.stampIndexed(db, B, noteA.id, one.contentDigest)).toBe(false);
            expect(await NotesVaultRepository.countBatch(db, B, 'i1', { received: 1, refused: 0 })).toBe(false);
            expect(await NotesVaultRepository.finishImport(db, B, 'i1', new Date())).toBe(false);
            expect(await NotesVaultRepository.deleteNotesNotInImport(db, B, vaultA, 'other')).toBe(0);
            expect(await NotesVaultRepository.deleteAll(db, B)).toBeNull();
        });
        // RLS alone, with no tenantId in the query.
        await inB(async (db) => {
            expect(await db.knowledgeVault.count()).toBe(0);
            expect(await db.knowledgeNote.count()).toBe(0);
        });
        await expect(
            inB((db) => db.knowledgeVault.create({ data: { tenantId: TA, vaultFolders: '[]' } })),
        ).rejects.toThrow();

        await start(B, 'b1');
        await inB((db) => NotesVaultRepository.deleteAll(db, B));
        expect((await notesOf(A)).size).toBe(1);
        expect(await chunkSources(TA)).toEqual([noteA.id]);

        // Two workspaces, one vault: refused by the foreign key, with RLS out of the way.
        await expect(
            prisma.knowledgeNote.create({
                data: {
                    tenantId: TB, vaultId: vaultA, vaultNotePath: 'x', vaultNoteText: 'x', noteBytes: 1, importId: 'b1',
                    pathDigest: 'b'.repeat(64), contentDigest: 'b'.repeat(64),
                },
            }),
        ).rejects.toThrow(/KnowledgeNote_vaultId_tenantId_fkey|Foreign key/i);
    });

    it('one vault a workspace: a second start takes over the first, and the older import matches nothing', async () => {
        const first = await start(A, 'i1');
        await inA((db) => NotesVaultRepository.countBatch(db, A, 'i1', { received: 3, refused: 1 }));
        expect(await inA((db) => NotesVaultRepository.findVault(db, A))).toMatchObject({ receivedNotes: 3, refusedNotes: 1 });

        expect(await start(A, 'i2', [''])).toBe(first);
        const vault = await inA((db) => NotesVaultRepository.findVault(db, A));
        expect(vault).toMatchObject({ currentImportId: 'i2', receivedNotes: 0, refusedNotes: 0, vaultFolders: [''] });

        expect(await inA((db) => NotesVaultRepository.countBatch(db, A, 'i1', { received: 1, refused: 0 }))).toBe(false);
        expect(await inA((db) => NotesVaultRepository.finishImport(db, A, 'i1', new Date()))).toBe(false);
        const at = new Date();
        expect(await inA((db) => NotesVaultRepository.finishImport(db, A, 'i2', at))).toBe(true);
        expect(await inA((db) => NotesVaultRepository.findVault(db, A))).toMatchObject({
            currentImportId: null,
            importFinishedAt: at,
        });
    });

    it('a batch creates, changes and re-names notes, and a note keeps its row', async () => {
        const vaultId = await start(A, 'i1');
        expect(await store(A, vaultId, 'i1', [note('People/a.md', 'one'), note('People/b.md', 'two')])).toEqual({
            created: 2, changed: 0, unchanged: 0,
        });
        const before = await notesOf(A);

        await start(A, 'i2');
        expect(
            await store(A, vaultId, 'i2', [
                note('People/a.md', 'one'),
                note('People/b.md', 'two, longer'),
                note('People/c.md', 'first'),
                note('People/c.md', 'last'),
            ]),
        ).toEqual({ created: 1, changed: 1, unchanged: 1 });
        const after = await notesOf(A);
        expect(after.get('People/a.md')).toMatchObject({ id: before.get('People/a.md')!.id, importId: 'i2', vaultNoteText: 'one' });
        expect(after.get('People/b.md')).toMatchObject({
            id: before.get('People/b.md')!.id, vaultNoteText: 'two, longer', noteBytes: 11,
        });
        expect(after.get('People/c.md')?.vaultNoteText).toBe('last');
        expect(await inA((db) => NotesVaultRepository.countAndBytes(db, A, vaultId, { importId: 'i2' }))).toEqual({ notes: 3, bytes: 18, passagesLeftOut: 0 });
        expect(await inA((db) => NotesVaultRepository.countAndBytes(db, A, vaultId, { importId: 'i1' }))).toEqual({ notes: 0, bytes: 0, passagesLeftOut: 0 });
    });

    it('notes missing from the import go with their chunks; other sources and the notes that stay keep theirs', async () => {
        const vaultId = await start(A, 'i1');
        await store(A, vaultId, 'i1', [note('People/stay.md', 'stay'), note('People/go.md', 'go')]);
        const notes = await notesOf(A);
        const stay = notes.get('People/stay.md')!.id;
        await addChunk(A, 'KnowledgeNote', stay);
        await addChunk(A, 'KnowledgeNote', notes.get('People/go.md')!.id);
        await addChunk(A, 'Control', 'ctl-1');

        await start(A, 'i2');
        await store(A, vaultId, 'i2', [note('People/stay.md', 'stay')]);
        expect(await inA((db) => NotesVaultRepository.deleteNotesNotInImport(db, A, vaultId, 'i2'))).toBe(1);
        expect([...(await notesOf(A)).keys()]).toEqual(['People/stay.md']);
        expect(await chunkSources(TA)).toEqual([stay, 'ctl-1'].sort());

        // A chunk the index job wrote for a note that was deleted meanwhile.
        await addChunk(A, 'KnowledgeNote', 'gone');
        expect(await inA((db) => NotesVaultRepository.deleteOrphanChunks(db, A))).toBe(1);

        expect(await inA((db) => NotesVaultRepository.deleteAll(db, A))).toBe(1);
        expect(await inA((db) => NotesVaultRepository.findVault(db, A))).toBeNull();
        expect(await chunkSources(TA)).toEqual(['ctl-1']);
    });

    it('pages the notes the index does not cover, and a stamp holds only for the text that was indexed', async () => {
        const vaultId = await start(A, 'i1');
        const [a, b] = [note('People/a.md', 'one'), note('People/b.md', 'two')];
        await store(A, vaultId, 'i1', [a, b]);
        await inA((db) => NotesVaultRepository.finishImport(db, A, 'i1', new Date()));
        const page = await inA((db) => NotesVaultRepository.pageUnindexed(db, A, { take: 10 }));
        expect(page.map((n) => n.contentDigest).sort()).toEqual([a.contentDigest, b.contentDigest].sort());
        const next = await inA((db) => NotesVaultRepository.pageUnindexed(db, A, { afterId: page[0].id, take: 1 }));
        expect(next).toEqual([page[1]]);

        for (const n of page) {
            expect(await inA((db) => NotesVaultRepository.stampIndexed(db, A, n.id, n.contentDigest))).toBe(true);
        }
        expect(await inA((db) => NotesVaultRepository.countUnindexed(db, A))).toBe(0);

        const changed = note('People/a.md', 'one, changed');
        await store(A, vaultId, 'i1', [changed]);
        const again = await inA((db) => NotesVaultRepository.pageUnindexed(db, A, { take: 10 }));
        expect(again.map((n) => n.contentDigest)).toEqual([changed.contentDigest]);
        // The job read the older text: its stamp is refused and the note stays on the page.
        expect(await inA((db) => NotesVaultRepository.stampIndexed(db, A, again[0].id, a.contentDigest))).toBe(false);
        expect(await inA((db) => NotesVaultRepository.countUnindexed(db, A))).toBe(1);
    });

    it('the notes an open import created are left out of the page and its count; a note it changed is in both', async () => {
        const vaultId = await start(A, 'i1');
        await store(A, vaultId, 'i1', [note('People/a.md', 'one'), note('People/b.md', 'two')]);
        const read = () =>
            inA(async (db) => ({
                page: (await NotesVaultRepository.pageUnindexed(db, A, { take: 10 })).map((n) => n.contentDigest),
                unindexed: await NotesVaultRepository.countUnindexed(db, A),
                indexed: await NotesVaultRepository.countIndexed(db, A),
            }));
        expect(await read()).toEqual({ page: [], unindexed: 0, indexed: 0 });
        await inA((db) => NotesVaultRepository.finishImport(db, A, 'i1', new Date()));
        for (const n of await inA((db) => NotesVaultRepository.pageUnindexed(db, A, { take: 10 }))) {
            await inA((db) => NotesVaultRepository.stampIndexed(db, A, n.id, n.contentDigest));
        }

        await start(A, 'i2');
        const changed = note('People/a.md', 'one, changed');
        await store(A, vaultId, 'i2', [changed, note('People/new.md', 'new')]);
        expect(await read()).toEqual({ page: [changed.contentDigest], unindexed: 1, indexed: 1 });
        await inA((db) => NotesVaultRepository.finishImport(db, A, 'i2', new Date()));
        expect(await read()).toMatchObject({ unindexed: 2, indexed: 1 });
    });

    it('the database refuses a digest that is not one, an index stamp of another text, a note over the size and a negative count', async () => {
        const vaultId = await start(A, 'i1');
        const good = { pathDigest: 'a'.repeat(64), contentDigest: 'b'.repeat(64), indexedDigest: null as string | null, noteBytes: 1 };
        const insert = (over: Partial<typeof good>) =>
            prisma.knowledgeNote.create({
                data: { tenantId: TA, vaultId, vaultNotePath: 'x.md', vaultNoteText: 'x', importId: 'i1', ...good, ...over },
            });
        await expect(insert({ pathDigest: 'People/a.md' })).rejects.toThrow(/KnowledgeNote_pathDigest_check/);
        await expect(insert({ contentDigest: 'nope' })).rejects.toThrow(/KnowledgeNote_contentDigest_check/);
        await expect(insert({ indexedDigest: 'c'.repeat(64) })).rejects.toThrow(/KnowledgeNote_indexedDigest_check/);
        await expect(insert({ noteBytes: 102_401 })).rejects.toThrow(/KnowledgeNote_noteBytes_check/);
        await expect(
            prisma.knowledgeVault.update({ where: { id: vaultId }, data: { receivedNotes: -1 } }),
        ).rejects.toThrow(/KnowledgeVault_counts_check/);
        await insert({ indexedDigest: good.contentDigest, noteBytes: 102_400 });
    });
});
