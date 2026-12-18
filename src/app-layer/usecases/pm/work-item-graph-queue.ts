/**
 * PM writes that take a workspace's work-item graph lock wait their turn in
 * this process, per workspace, before they open a transaction (Islestone's
 * owner decision 254; Islestone module A2).
 *
 * The graph lock (`lockWorkItemGraph`) is taken FIRST in every transaction
 * that writes `parentId` or a relation. The database runs those one at a time
 * per workspace; here they wait without a connection,
 * `WORK_ITEM_GRAPH_WRITES_PER_WORKSPACE` at a time. Nesting follows the locks'
 * order: the graph queue first, then a project's sequence queue. A write
 * already in its workspace's turn that reaches the queue again runs at once,
 * and `lockWorkItemGraph` refuses to run outside its workspace's turn, so a
 * new graph write cannot forget the queue.
 *
 * Copied from Islestone (`src/app-layer/usecases/work-item-graph-queue.ts`),
 * same licensor.
 */
import { keyedWriteQueue } from './write-queue';

/** Graph writes of one workspace that run at once in a process (Islestone's decision 254). */
export const WORK_ITEM_GRAPH_WRITES_PER_WORKSPACE = 1;

const queue = keyedWriteQueue({ concurrency: WORK_ITEM_GRAPH_WRITES_PER_WORKSPACE });

/** Run `fn` at its turn among the workspace's graph writes in this process. */
export async function inWorkItemGraphQueue<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    return queue.run(tenantId, fn);
}

/** Whether the current async context runs in the workspace's graph turn. */
export function holdsWorkItemGraphTurn(tenantId: string): boolean {
    return queue.holds(tenantId);
}

/** How many workspaces have a graph write running or waiting (for tests). */
export function queuedGraphWorkspaceCount(): number {
    return queue.size();
}
