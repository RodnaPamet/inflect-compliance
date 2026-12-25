/**
 * "Create work items" from a canvas's shapes (Islestone module A30a;
 * Islestone's `usecases/canvas-work-items.ts`, sub-phase 4.2c, same licensor;
 * its owner decision 393).
 *
 * `POST /pm/pages/:pageId/canvas/work-items` takes the project, the type, the
 * fields every row shares and one row a selected shape: its id and its title. On
 * an electrical design a row may be a line of its bill of materials instead (its
 * key; A34f, Islestone's 4.6d and its owner decision 409).
 * It asks `pm_work_items.create`, `pm_pages.edit` on the canvas and
 * `pm_projects.view`, each refusal audited. Then, in the project's create queue
 * and ONE transaction, every row goes through `createWorkItemInTx`, the create
 * path's own core, so each item is numbered, placed, checked against its type's
 * field set, audited `WORK_ITEM_CREATED` (with `fromCanvasPageId`), announced and
 * put in calendars exactly as a create from the dialog is. All or nothing: a
 * refusal on any row names the row and its shape or line, and nothing is written. One
 * `WORK_ITEMS_CREATED_FROM_CANVAS` says how many and from which canvas, never a
 * title.
 *
 * The answer pairs each shape with its item. The canvas is not changed here:
 * the person's own editor turns the shapes into work item shapes, or links a
 * symbol to its item, as their edit.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanReadGoals } from '@/app-layer/policies/pm/goal';
import { assertCanEditPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { assertCanCreateWorkItem } from '@/app-layer/policies/pm/work-item';
import type { CreateCanvasWorkItemsInput } from '@/app-layer/schemas/pm/canvas.schemas';
import type { RequestContext } from '@/app-layer/types';
import { AppError, badRequest, ConflictError } from '@/lib/errors/types';
import { CANVAS_ITEM_TITLE_MAX, type CanvasCreatedItem, type CanvasItemSource } from '@/lib/pm/canvas/work-items';
import { runInPmContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { isFieldSetRefusal } from './field-set';
import { loadReadablePage } from './page';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { createWorkItemInTx } from './work-item';

/** One create's statements times the 100 rows a request may name. */
const CREATE_TIMEOUT_MS = 30_000;

/** Each title sanitised, on one line and held to its limit; a 400 names the row otherwise. */
function cleanRows(items: CreateCanvasWorkItemsInput['items']): Array<{ source: CanvasItemSource; title: string }> {
    const seen = new Set<string>();
    return items.map(({ title: raw, ...source }, row) => {
        const id = JSON.stringify(source);
        if (seen.has(id)) throw badRequest('Each shape or line may appear once.', { reason: 'SHAPE_REPEATED', row, ...source });
        seen.add(id);
        const title = sanitizePlainText(raw).replace(/\s+/g, ' ').trim();
        if (!title) throw badRequest('Every row needs a title.', { reason: 'TITLE_EMPTY', row, ...source });
        if (Array.from(title).length > CANVAS_ITEM_TITLE_MAX) {
            throw badRequest(`A title made from a shape is at most ${CANVAS_ITEM_TITLE_MAX} characters.`, { reason: 'TITLE_TOO_LONG', row, ...source });
        }
        return { source, title };
    });
}

export async function createWorkItemsFromCanvas(ctx: RequestContext, pageId: string, input: CreateCanvasWorkItemsInput): Promise<{ items: CanvasCreatedItem[] }> {
    await assertCanCreateWorkItem(ctx);
    await assertCanEditPages(ctx, pageId);
    await assertCanReadWorkConfig(ctx);
    if (input.goalId) await assertCanReadGoals(ctx, 'Goal', input.goalId);
    const { items, ...shared } = input;
    const rows = cleanRows(items);
    return inProjectSequenceQueue(ctx.tenantId, input.projectId, () =>
        runInPmContext(
            ctx,
            async (db) => {
                const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
                if (page.kind !== 'CANVAS') throw badRequest("Work items are made from a canvas's shapes.", { reason: 'NOT_A_CANVAS' });
                if (scope.kind === 'project' && scope.archived) {
                    throw new ConflictError('The project is archived. Unarchive it to change its pages.', { reason: 'PROJECT_ARCHIVED' });
                }
                const lineRow = rows.findIndex((r) => 'line' in r.source);
                if (lineRow >= 0 && page.canvasKind !== 'ELECTRICAL_DESIGN') {
                    throw badRequest('Only an electrical design has a bill of materials.', { reason: 'LINE_NOT_ELECTRICAL', row: lineRow });
                }
                const made: CanvasCreatedItem[] = [];
                for (const [row, { source, title }] of rows.entries()) {
                    try {
                        // guardrail-allow: n+1 — one create a shape, at most CANVAS_CREATE_ITEMS_MAX (100), each claiming its number in order, all in this transaction.
                        const item = await createWorkItemInTx(db, ctx, { ...shared, title }, { metadata: { fromCanvasPageId: page.id } });
                        made.push({ ...source, workItemId: item.id, key: item.key, title: item.title });
                    } catch (err) {
                        if (err instanceof AppError && isFieldSetRefusal(err)) throw badRequest(err.message, { ...(err.details as object), row, ...source });
                        throw err;
                    }
                }
                await logEvent(db, ctx, {
                    action: 'WORK_ITEMS_CREATED_FROM_CANVAS',
                    entityType: 'Page',
                    entityId: page.id,
                    details: `Created ${made.length} work items from the canvas's shapes`,
                    detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'created', summary: 'WORK_ITEMS_CREATED_FROM_CANVAS' },
                    metadata: { projectId: input.projectId, count: made.length, workItemIds: made.map((m) => m.workItemId) },
                });
                return { items: made };
            },
            { timeout: CREATE_TIMEOUT_MS },
        ),
    );
}
