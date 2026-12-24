/**
 * WHOSE DATA A READ TOOL RETURNED.
 *
 * Most read tools answer about the workspace: everybody holding the tool's key
 * reads the same rows. Two kinds do not. A module's records can be one
 * person's alone (a CRM account made private is its owner's, the workspace's
 * OWNER included), and Microsoft Work IQ answers with one member's own mail
 * and files. A model may repeat what it read, so text written after such a
 * read is shown only to the person it was read for, and the run remembers
 * nothing.
 *
 * The read funnel records it here, on the invocation and on the run, and it
 * records it BEFORE the result is released: a result nobody marked never
 * reaches a model.
 */
import type { RequestContext } from '@/app-layer/types';
import { updateRun } from '@/lib/agentic/drivers/run-settlement';
import { ConflictError } from '@/lib/errors/types';

import type { McpInvocation } from './authorize';
import { moduleOfMcpTool } from './tool-catalogue';
import type { McpReadTool } from './tools/types';

/**
 * What an invocation has read that is a person's own. One mutable object per
 * invocation, so a copy of the invocation (a sub-agent's, an offered tool's)
 * still marks the same one.
 */
export interface PersonalReads {
    /** The run the invocation was assembled for, or `null` for a direct call or an assistant turn. */
    readonly runId: string | null;
    /** Turned true by the funnel; never turned back. */
    seen: boolean;
}

/** Does every result of this tool count, whatever it returned? */
export function readsPersonalData(tool: Pick<McpReadTool, 'name' | 'personalSource'>): boolean {
    return tool.personalSource === true || moduleOfMcpTool(tool.name) !== null;
}

/**
 * Record that this invocation read a person's own data. On a run the row is
 * stamped too, because the run's readers and its later segments have no
 * invocation to ask. A run this worker no longer holds is not stamped, so the
 * call is refused instead of its result being released unrecorded.
 */
export async function recordPersonalRead(ctx: RequestContext, reads: PersonalReads | undefined): Promise<void> {
    if (!reads || reads.seen) return;
    if (reads.runId !== null && !(await updateRun(ctx, reads.runId, { readPersonalData: true }))) {
        throw new ConflictError('personal_read_not_recorded: this run is no longer held by this worker.', {
            reason: 'PERSONAL_READ_NOT_RECORDED',
        });
    }
    reads.seen = true;
}

/** Has this invocation read a person's own data so far? */
export function hasReadPersonalData(inv: Pick<McpInvocation, 'personalReads'>): boolean {
    return inv.personalReads?.seen === true;
}
