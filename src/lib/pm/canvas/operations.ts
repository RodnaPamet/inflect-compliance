/**
 * The canvas operation set (Islestone module A29a, A34d; Islestone's
 * `src/lib/canvas/operations.ts`, sub-phases 4.2b and 4.6a, same licensor; its ADR
 * 0005 §6.6, owner decisions 361, 397 and 401): the changes the collaboration server's
 * private port applies to a canvas as the acting person. Add shapes (and the
 * bindings that join them), set a shape's props, remove shapes or bindings. A
 * version's restore (A30) and an approved agent's proposal will arrive through
 * it; an agent never connects to a canvas or writes one any other way.
 *
 * `applyCanvasOperations` checks the whole set before it writes anything: every
 * record it would leave behind parses through the canvas schema, an added id is
 * new and of the canvas's kind, a changed or removed id exists, a shape's parent
 * and a binding's ends are on the canvas (an arrow and a shape, or a conductor and
 * a symbol), and the caps hold (decision 389). Then it writes them in
 * ONE Yjs transaction with the caller's origin, so live editors see one change
 * and the next store keeps it. Removing a shape removes what it holds (a
 * frame's children) and every binding touching them, as tldraw's own delete
 * does. Pure apart from the document it is given.
 */
import { z } from 'zod';
import type * as Y from 'yjs';

import { CONDUCTOR_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, TERMINAL_BINDING_TYPE } from '@/lib/pm/electrical/spec';

import { canvasOverCap, rawCanvasCounts, type CanvasOverCap } from './projection';
import {
    bindingId,
    CANVAS_META_MAP,
    CANVAS_META_REVISION,
    CANVAS_RECORDS_MAP,
    CANVAS_SCHEMA_REVISION,
    kindAdmits,
    IMAGE_SHAPE_TYPE,
    parseCanvasRecord,
    shapeId,
    type CanvasKind,
    type CanvasRecord,
} from './schema';

/** At most this many records an operation set adds, changes or removes. */
export const CANVAS_OPERATION_MAX_RECORDS = 500;

const recordValue = z.record(z.string().max(64), z.unknown());
export const CanvasOperationSchema = z.discriminatedUnion('op', [
    z.object({ op: z.literal('add'), records: z.array(recordValue).min(1).max(CANVAS_OPERATION_MAX_RECORDS) }).strict(),
    z.object({ op: z.literal('setProps'), id: shapeId, props: recordValue }).strict(),
    z.object({ op: z.literal('remove'), ids: z.array(z.union([shapeId, bindingId])).min(1).max(CANVAS_OPERATION_MAX_RECORDS) }).strict(),
]);
export type CanvasOperation = z.infer<typeof CanvasOperationSchema>;
export const CanvasOperationsSchema = z.array(CanvasOperationSchema).min(1).max(100);

export type CanvasOperationRefusal =
    | { reason: 'INVALID_RECORD'; id: string | null }
    | { reason: 'KIND'; id: string }
    | { reason: 'EXISTS'; id: string }
    | { reason: 'NOT_FOUND'; id: string }
    | { reason: 'NOT_ON_CANVAS'; id: string }
    | { reason: 'NOT_A_SHAPE'; id: string }
    | { reason: 'NO_PAGE' }
    | ({ reason: 'OVER_CAP' } & CanvasOverCap);

export type CanvasOperationResult = { ok: true; changed: number } | ({ ok: false } & CanvasOperationRefusal);

/**
 * Check `operations` against the canvas `doc` holds and, when every one
 * holds, apply them in one transaction with `origin`. Never throws for a
 * refusal; a refused set changes nothing.
 */
export function applyCanvasOperations(doc: Y.Doc, operations: readonly CanvasOperation[], origin: unknown, kind: CanvasKind = 'whiteboard'): CanvasOperationResult {
    const map = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    // The staged canvas: id → the value it will hold (`undefined`: removed).
    const staged = new Map<string, unknown>();
    const current = (id: string): unknown => (staged.has(id) ? staged.get(id) : map.get(id));
    const allIds = (): string[] => [...new Set([...map.keys(), ...staged.keys()])].filter((id) => current(id) !== undefined);

    for (const operation of operations) {
        if (operation.op === 'add') {
            for (const value of operation.records) {
                const parsed = parseCanvasRecord(value);
                const id = typeof value.id === 'string' ? value.id : null;
                if (!parsed.ok || (parsed.record.typeName !== 'shape' && parsed.record.typeName !== 'binding')) {
                    return { ok: false, reason: 'INVALID_RECORD', id };
                }
                if (!kindAdmits(kind, parsed.record)) return { ok: false, reason: 'KIND', id: parsed.record.id };
                if (current(parsed.record.id) !== undefined) return { ok: false, reason: 'EXISTS', id: parsed.record.id };
                staged.set(parsed.record.id, parsed.record);
            }
        } else if (operation.op === 'setProps') {
            const before = current(operation.id);
            if (before === undefined) return { ok: false, reason: 'NOT_FOUND', id: operation.id };
            const parsedBefore = parseCanvasRecord(before);
            if (!parsedBefore.ok || parsedBefore.record.typeName !== 'shape') return { ok: false, reason: 'NOT_A_SHAPE', id: operation.id };
            const next = { ...parsedBefore.record, props: { ...parsedBefore.record.props, ...operation.props } };
            const parsed = parseCanvasRecord(next);
            if (!parsed.ok) return { ok: false, reason: 'INVALID_RECORD', id: operation.id };
            staged.set(operation.id, parsed.record);
        } else {
            for (const id of operation.ids) {
                if (current(id) === undefined) return { ok: false, reason: 'NOT_FOUND', id };
                staged.set(id, undefined);
            }
            // What a removed shape holds goes with it, and every binding touching it.
            let changed = true;
            while (changed) {
                changed = false;
                for (const id of allIds()) {
                    const value = current(id) as Partial<CanvasRecord> & { parentId?: string; fromId?: string; toId?: string };
                    const gone = (ref: string | undefined) => ref !== undefined && staged.has(ref) && staged.get(ref) === undefined;
                    if (gone(value.parentId) || gone(value.fromId) || gone(value.toId)) {
                        staged.set(id, undefined);
                        changed = true;
                    }
                }
            }
        }
    }

    // Every staged record's references are on the canvas as it will be.
    const pageIds = allIds().filter((id) => (current(id) as { typeName?: string }).typeName === 'page');
    if (pageIds.length === 0) return { ok: false, reason: 'NO_PAGE' };
    for (const [id, value] of staged) {
        if (value === undefined) continue;
        const record = value as CanvasRecord;
        if (record.typeName === 'shape') {
            const parent = current(record.parentId) as { typeName?: string } | undefined;
            if (!parent || (parent.typeName !== 'page' && parent.typeName !== 'shape')) return { ok: false, reason: 'NOT_ON_CANVAS', id };
            // An image draws a file the canvas already holds: no operation adds an asset (A32h).
            if (record.type === IMAGE_SHAPE_TYPE && current(record.props.assetId) === undefined) return { ok: false, reason: 'NOT_ON_CANVAS', id };
        } else if (record.typeName === 'binding') {
            const from = current(record.fromId) as { typeName?: string; type?: string } | undefined;
            const to = current(record.toId) as { typeName?: string; type?: string } | undefined;
            const pair = record.type === TERMINAL_BINDING_TYPE ? from?.type === CONDUCTOR_SHAPE_TYPE && to?.type === ELECTRICAL_SHAPE_TYPE : from?.type === 'arrow';
            if (from?.typeName !== 'shape' || to?.typeName !== 'shape' || !pair) return { ok: false, reason: 'NOT_ON_CANVAS', id };
        }
    }
    const over = canvasOverCap(rawCanvasCounts(allIds().map(current)));
    if (over) return { ok: false, reason: 'OVER_CAP', ...over };

    doc.transact(() => {
        for (const [id, value] of staged) {
            if (value === undefined) map.delete(id);
            else map.set(id, value);
        }
        const meta = doc.getMap<unknown>(CANVAS_META_MAP);
        if (meta.get(CANVAS_META_REVISION) === undefined) meta.set(CANVAS_META_REVISION, CANVAS_SCHEMA_REVISION);
    }, origin);
    return { ok: true, changed: staged.size };
}
