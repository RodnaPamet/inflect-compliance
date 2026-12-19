/**
^ * What a write to PM work items and projects comes to as change notices (Islestone module
 * A2; Islestone's collector resolved these by SQL itself, F2c moved the SQL
 * to the table's repository): each written item's project and version, read
 * in the writing transaction before the commit, one statement per resolver.
 */
import type { ChangeNotice, WorkItemPart } from '@/lib/pm/live/notice-schema';
import { rowNotices, type RowIntent, type RowResolver } from '@/lib/pm/live/collector';

type Raw = { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };

const resolver =
    (op: 'upsert' | 'delete'): RowResolver =>
    async (db, tenantId, ids) => {
        const rows = (await (db as unknown as Raw).$queryRaw`
            SELECT "id", "projectId", "version" FROM pm."WorkItem"
             WHERE "tenantId" = ${tenantId} AND "id" = ANY(${[...ids]}::text[])`) as Array<{ id: string; projectId: string; version: number }>;
        return rows.map((r): ChangeNotice => ({ kind: 'workItem', op, id: r.id, projectId: r.projectId, version: r.version }));
    };

const UPSERT = resolver('upsert');
const DELETE = resolver('delete');

/** `workItem` notices for items written (or soft-deleted, with `delete`). */
export function itemNotices(op: 'upsert' | 'delete', ids: readonly string[]): RowIntent[] {
    return rowNotices(op === 'upsert' ? UPSERT : DELETE, ids);
}

const movedResolvers = new Map<string, RowResolver>();

/** `workItem` notices for items moved out of `fromProjectId`, naming it so the source's views drop them. */
export function movedNotices(fromProjectId: string, ids: readonly string[]): RowIntent[] {
    let resolve = movedResolvers.get(fromProjectId);
    if (!resolve) {
        resolve = async (db, tenantId, keys) => {
            const rows = (await (db as unknown as Raw).$queryRaw`
                SELECT "id", "projectId", "version" FROM pm."WorkItem"
                 WHERE "tenantId" = ${tenantId} AND "id" = ANY(${[...keys]}::text[])`) as Array<{ id: string; projectId: string; version: number }>;
            return rows.map((r): ChangeNotice => ({ kind: 'workItem', op: 'upsert', id: r.id, projectId: r.projectId, fromProjectId, version: r.version }));
        };
        // One resolver per source project for the process's life; moves come from a bounded set of projects.
        movedResolvers.set(fromProjectId, resolve);
    }
    return rowNotices(resolve, ids);
}

const partResolvers = new Map<WorkItemPart, RowResolver>();

/** `workItemPart` notices of one part over several items (a label's delete: `labels`). */
export function itemPartNotices(part: WorkItemPart, ids: readonly string[]): RowIntent[] {
    let resolve = partResolvers.get(part);
    if (!resolve) {
        resolve = async (db, tenantId, keys) => {
            const rows = (await (db as unknown as Raw).$queryRaw`
                SELECT "id", "projectId" FROM pm."WorkItem"
                 WHERE "tenantId" = ${tenantId} AND "id" = ANY(${[...keys]}::text[])`) as Array<{ id: string; projectId: string }>;
            return rows.map((r): ChangeNotice => ({ kind: 'workItemPart', id: r.id, projectId: r.projectId, part }));
        };
        partResolvers.set(part, resolve);
    }
    return rowNotices(resolve, ids);
}

/** `project` notices for projects written: a deleted project's is `delete`. */
const PROJECTS: RowResolver = async (db, tenantId, ids) => {
    const rows = (await (db as unknown as Raw).$queryRaw`
        SELECT "id", "version", "deletedAt" FROM pm."Project"
         WHERE "tenantId" = ${tenantId} AND "id" = ANY(${[...ids]}::text[])`) as Array<{ id: string; version: number; deletedAt: Date | null }>;
    return rows.map((r): ChangeNotice => ({ kind: 'project', op: r.deletedAt ? 'delete' : 'upsert', id: r.id, version: r.version }));
};

export function projectNotices(ids: readonly string[]): RowIntent[] {
    return rowNotices(PROJECTS, ids);
}
