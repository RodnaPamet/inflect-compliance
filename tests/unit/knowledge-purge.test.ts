/**
 * What a hard delete takes from the knowledge store (vector store Phase 2.2).
 * The SQL each purge path sends, and the paths that must send none — every
 * other soft-delete model, and a row with no tenant. The behaviour against the
 * real tables is tests/integration/knowledge-index-policy-source.test.ts.
 */
import { SOFT_DELETE_MODELS } from '@/lib/soft-delete';
import { deleteKnowledgeOfMissingNotes, deleteKnowledgeOfPurgedRow, purgeTakesKnowledge } from '@/app-layer/services/knowledge-purge';
import { KNOWLEDGE_SOURCE_MODELS } from '@/app-layer/services/knowledge-sources';

function recorder() {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    return {
        calls,
        db: {
            $executeRawUnsafe: jest.fn(async (sql: string, ...values: unknown[]) => {
                calls.push({ sql, values });
                return 3;
            }),
        },
    };
}

describe('deleteKnowledgeOfPurgedRow', () => {
    it('a purged policy takes its versions’ chunks, in its own tenant, by bound parameters', async () => {
        const { db, calls } = recorder();
        await expect(deleteKnowledgeOfPurgedRow(db, 'Policy', 'tenant-1', 'pol-1')).resolves.toBe(3);
        expect(calls).toHaveLength(1);
        const [{ sql, values }] = calls;
        expect(values).toEqual(['tenant-1', 'pol-1']);
        expect(sql).toMatch(/^DELETE FROM "KnowledgeChunk" WHERE "tenantId" = \$1 AND "sourceModel" = 'PolicyVersion'/);
        expect(sql).toMatch(/SELECT "id" FROM "PolicyVersion" WHERE "tenantId" = \$1 AND "policyId" = \$2/);
        expect(sql).not.toContain('pol-1');
        expect(sql).not.toContain('KnowledgeChunkEmbedding');
    });

    it('a purged policy version takes its own chunks', async () => {
        const { db, calls } = recorder();
        await deleteKnowledgeOfPurgedRow(db, 'PolicyVersion', 'tenant-1', 'pv-1');
        expect(calls[0].sql).toMatch(/"sourceModel" = 'PolicyVersion' AND "sourceId" = \$2$/);
        expect(calls[0].values).toEqual(['tenant-1', 'pv-1']);
    });

    it('a purged evidence file takes its own parsed chunks (document parsing Phase 2.4)', async () => {
        const { db, calls } = recorder();
        await deleteKnowledgeOfPurgedRow(db, 'FileRecord', 'tenant-1', 'f-1');
        expect(calls[0].sql).toMatch(/"sourceModel" = 'FileRecord' AND "sourceId" = \$2$/);
        expect(calls[0].values).toEqual(['tenant-1', 'f-1']);
    });

    it.each(['Control', 'QuestionnaireAnswerLibrary', 'KnowledgeNote'])('a purged %s row takes its own chunks (vector store Phase 2.5)', async (model) => {
        const { db, calls } = recorder();
        await deleteKnowledgeOfPurgedRow(db, model, 'tenant-1', 'row-1');
        expect(calls).toHaveLength(1);
        expect(calls[0].sql.endsWith(`"sourceModel" = '${model}' AND "sourceId" = $2`)).toBe(true);
        expect(calls[0].values).toEqual(['tenant-1', 'row-1']);
    });

    it('the chunks of missing notes go in one statement, in one tenant, and only a note’s', async () => {
        const { db, calls } = recorder();
        await expect(deleteKnowledgeOfMissingNotes(db, 'tenant-1')).resolves.toBe(3);
        expect(calls).toHaveLength(1);
        expect(calls[0].values).toEqual(['tenant-1']);
        expect(calls[0].sql).toContain(`c."tenantId" = $1 AND c."sourceModel" = 'KnowledgeNote'`);
        expect(calls[0].sql).toContain('n."tenantId" = $1 AND n."id" = c."sourceId"');
    });

    it('every other soft-delete model, and a row with no tenant, sends no statement', async () => {
        const { db, calls } = recorder();
        for (const model of SOFT_DELETE_MODELS) {
            if (model === 'Policy' || (KNOWLEDGE_SOURCE_MODELS as readonly string[]).includes(model)) continue;
            await expect(deleteKnowledgeOfPurgedRow(db, model, 'tenant-1', 'x')).resolves.toBe(0);
        }
        await expect(deleteKnowledgeOfPurgedRow(db, 'Policy', null, 'x')).resolves.toBe(0);
        expect(calls).toEqual([]);
    });

    it('every knowledge source model is something a purge knows how to remove', () => {
        for (const model of KNOWLEDGE_SOURCE_MODELS) expect(purgeTakesKnowledge(model)).toBe(true);
    });
});
