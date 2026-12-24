/**
 * Rows written past every usecase and trigger, for a suite about READING a
 * state that takes twenty steps to reach (Inflect Business P27). Each column
 * the caller leaves out gets a filler of its type; foreign keys and triggers
 * are off for the write, CHECKs are not.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

interface Column { column_name: string; data_type: string; udt_name: string }

const DAY = new Date('2026-06-01T00:00:00.000Z');
function filler(c: Column, id: string): unknown {
    if (c.data_type === 'ARRAY') return [];
    if (c.data_type === 'integer') return 1;
    if (c.data_type === 'numeric') return '1';
    if (c.data_type === 'boolean') return false;
    if (c.data_type === 'jsonb') return '{}';
    if (c.data_type === 'date' || c.data_type.startsWith('timestamp')) return DAY;
    return `${c.column_name.slice(0, 12)}-${id.slice(0, 8)}`;
}

/** Writes the rows in one transaction, in order, and answers their ids. */
export async function rawRows(prisma: PrismaClient, rows: ReadonlyArray<readonly [table: string, data: Record<string, unknown>]>): Promise<string[]> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        const ids: string[] = [];
        for (const [table, data] of rows) {
            const id = typeof data.id === 'string' ? data.id : randomUUID();
            const columns = await tx.$queryRaw<(Column & { is_nullable: string; column_default: string | null })[]>`
                SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table}`;
            const written = columns.filter((c) => c.column_name in data || c.column_name === 'id' || (c.is_nullable === 'NO' && c.column_default === null));
            const cast = (c: Column) => (c.data_type === 'USER-DEFINED' ? `::"${c.udt_name}"` : c.data_type === 'jsonb' ? '::jsonb' : '');
            await tx.$executeRawUnsafe(
                `INSERT INTO "${table}" (${written.map((c) => `"${c.column_name}"`).join(', ')}) VALUES (${written.map((c, i) => `$${i + 1}${cast(c)}`).join(', ')})`,
                ...written.map((c) => (c.column_name === 'id' ? id : c.column_name in data ? data[c.column_name] : filler(c, id))),
            );
            ids.push(id);
        }
        return ids;
    });
}

/** One such row for the length of `work`, then taken away again whatever `work` did. */
export async function duringRawRow<R>(prisma: PrismaClient, table: string, data: Record<string, unknown>, work: () => Promise<R>): Promise<R> {
    const [id] = await rawRows(prisma, [[table, data]]);
    try {
        return await work();
    } finally {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "id" = $1`, id);
        });
    }
}
