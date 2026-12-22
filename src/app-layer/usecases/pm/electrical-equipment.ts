/**
 * The workspace's equipment library (Islestone module A34b; Islestone's
 * `src/app-layer/usecases/electrical-equipment.ts`, sub-phase 4.6b, same
 * licensor; its owner decision 413; its `docs/electrical.md`, "The equipment
 * library"; its 4.6 map, "Rules no decision names (4.6b, as built)"). The only
 * module that writes `ElectricalEquipment`.
 *
 *   - **Read** (`pm_pages.view`): the entries without their values (the Settings
 *     page, the inspector's picker), and one entry with its values (picking,
 *     "Update from library", the editor).
 *   - **Add, change, delete** (`pm_admin.manage`, as the Electrical design
 *     setting; owner decision 565): an entry's kind is fixed; its names are
 *     trimmed, sanitised plain text, 1 to 120 characters, unique in their
 *     kind without regard to case (decision 568: 409 `EQUIPMENT_EXISTS`, or
 *     `EQUIPMENT_EXISTS_IGNORING_CASE` when only the case differs); its values
 *     are the kind's, each within the spec's bounds (`equipmentValuesSchema`),
 *     a text value sanitised; its remark (decision 567) sanitised plain text
 *     of at most `EQUIPMENT_REMARK_MAX` characters, encrypted by the
 *     manifest. A change names the version read (428 without `If-Match`, 409
 *     `VERSION_CONFLICT` with the current entry). At most
 *     `EQUIPMENT_LIBRARY_MAX` entries (409 `EQUIPMENT_LIBRARY_FULL`). Audited
 *     `ELECTRICAL_EQUIPMENT_CREATED`, `_UPDATED` (the names of the fields that
 *     changed), `_DELETED`, with the entry's id and kind only: never its
 *     names, a value or its remark.
 *   - **Import** (`pm_admin.manage`): a CSV of one kind typed by the person
 *     (`parseEquipmentCsv`, the browser's preview read again here), all or
 *     nothing: any refusal is a 400 `EQUIPMENT_CSV_INVALID` naming each line
 *     and column; a row naming an entry already in the library, without
 *     regard to case, replaces that entry in place (the file's spelling, its
 *     values, and its remark when the file has the column); the others are
 *     added; one `ELECTRICAL_EQUIPMENT_IMPORTED` with the kind and counts.
 *
 * Nothing here touches a drawing: picking copies an entry's values onto the
 * shape in the person's own session (decision 413), so a change or a delete
 * here changes no canvas until a person chooses "Update from library".
 * Every write takes the library's advisory lock first, so the cap and the
 * names' uniqueness hold.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageEquipmentLibrary, assertCanReadEquipmentLibrary } from '@/app-layer/policies/pm/electrical';
import { ElectricalEquipmentRepository, type EquipmentRow, type EquipmentSummaryRow, type EquipmentWrite } from '@/app-layer/repositories/pm/ElectricalEquipmentRepository';
import type { RequestContext } from '@/app-layer/types';
import { preconditionRequired } from './work-item-shared';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import {
    EQUIPMENT_LIBRARY_MAX,
    EQUIPMENT_REMARK_MAX,
    equipmentFields,
    equipmentNameKey,
    equipmentValuesSchema,
    parseEquipmentCsv,
    type EquipmentEntry,
    type EquipmentImportInput,
    type EquipmentInput,
    type EquipmentSummary,
    type EquipmentUpdateInput,
    type EquipmentValues,
} from '@/lib/pm/electrical/equipment';
import { ELECTRICAL_FIELDS, isEquipmentKind, type ElectricalFieldName, type ElectricalFieldSpec, type EquipmentKind } from '@/lib/pm/electrical/spec';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

/** At most this many refusals of an import are answered (the first ones, by line). */
const IMPORT_PROBLEMS_SHOWN = 50;

function kindOf(row: { kind: string }): EquipmentKind {
    // The CHECK holds the column to the spec's kinds; a kind this build does not know reads as nothing.
    if (!isEquipmentKind(row.kind)) throw notFound('That equipment is not in the library.', { reason: 'EQUIPMENT_NOT_FOUND' });
    return row.kind;
}

function toSummary(row: EquipmentSummaryRow): EquipmentSummary {
    return { id: row.id, kind: row.kind as EquipmentKind, manufacturer: row.manufacturer, model: row.model, version: row.version, updatedAt: row.updatedAt.toISOString() };
}

/** A stored entry's values as the kind admits them now (a value the spec no longer admits is left out). */
function storedValues(kind: EquipmentKind, json: unknown): EquipmentValues {
    if (!json || typeof json !== 'object' || Array.isArray(json)) return {};
    const out: EquipmentValues = {};
    const schema = equipmentValuesSchema(kind);
    for (const name of equipmentFields(kind)) {
        const v = (json as Record<string, unknown>)[name];
        if (v !== undefined && schema.safeParse({ [name]: v }).success) out[name] = v as number | string;
    }
    return out;
}

function toEntry(row: EquipmentRow): EquipmentEntry {
    const kind = kindOf(row);
    return { ...toSummary(row), kind, values: storedValues(kind, row.valuesJson), remark: row.remark ?? null };
}

const notFoundEquipment = () => notFound('That equipment is not in the library.', { reason: 'EQUIPMENT_NOT_FOUND' });

/** An entry's names, values and remark, checked against its kind and sanitised; a refusal names the field. */
function checkedWrite(kind: EquipmentKind, input: { manufacturer: string; model: string; values: unknown; remark?: string | null }): EquipmentWrite {
    const manufacturer = sanitizePlainText(input.manufacturer).trim();
    const model = sanitizePlainText(input.model).trim();
    for (const [field, value] of [['manufacturer', manufacturer], ['model', model]] as const) {
        if (value.length < 1 || value.length > 120) throw badRequest('A manufacturer and a model are each 1 to 120 characters.', { reason: 'EQUIPMENT_NAME', field });
    }
    const parsed = equipmentValuesSchema(kind).safeParse(input.values);
    if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0];
        throw badRequest('A value is not one this kind of equipment takes, or is outside its bounds.', { reason: 'EQUIPMENT_VALUE', field: typeof field === 'string' ? field : undefined });
    }
    const values: EquipmentValues = {};
    for (const [name, value] of Object.entries(parsed.data) as Array<[ElectricalFieldName, number | string | undefined]>) {
        if (value === undefined) continue;
        const spec = ELECTRICAL_FIELDS[name] as ElectricalFieldSpec;
        if (spec.kind === 'text') {
            const clean = sanitizePlainText(value as string).trim();
            if (clean !== '') values[name] = clean;
        } else values[name] = value;
    }
    let remark: string | null | undefined;
    if (input.remark !== undefined) {
        const clean = input.remark === null ? '' : sanitizePlainText(input.remark).trim();
        if (clean.length > EQUIPMENT_REMARK_MAX) throw badRequest(`A remark is at most ${EQUIPMENT_REMARK_MAX} characters.`, { reason: 'EQUIPMENT_REMARK', field: 'remark' });
        remark = clean === '' ? null : clean;
    }
    return { manufacturer, model, values, remark };
}

const nameTaken = () => new ConflictError('The library already holds that manufacturer and model.', { reason: 'EQUIPMENT_EXISTS' });

/** Names are unique per kind without regard to case (decision 568): an exact match is `EQUIPMENT_EXISTS`, one that differs only by case `EQUIPMENT_EXISTS_IGNORING_CASE`, naming the entry it meets. */
async function assertNameFree(db: PrismaTx, ctx: RequestContext, kind: EquipmentKind, write: EquipmentWrite, exceptId?: string): Promise<void> {
    const key = equipmentNameKey(write.manufacturer, write.model);
    const taken = (await ElectricalEquipmentRepository.namesOfKind(db, ctx, kind)).find((e) => e.id !== exceptId && equipmentNameKey(e.manufacturer, e.model) === key);
    if (!taken) return;
    if (taken.manufacturer === write.manufacturer && taken.model === write.model) throw nameTaken();
    throw new ConflictError('The library already holds that manufacturer and model, spelled with other capitals.', {
        reason: 'EQUIPMENT_EXISTS_IGNORING_CASE',
        existing: { id: taken.id, manufacturer: taken.manufacturer, model: taken.model },
    });
}

/** The unique index on the folded names refused a write the check above let through (a name Postgres folds unlike JavaScript): the same 409. */
async function refusingDuplicate<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await write();
    } catch (err) {
        if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002') throw nameTaken();
        throw err;
    }
}

/** The fields an update changed: the names and each value that is not the same. */
function changedFields(before: EquipmentEntry, after: EquipmentWrite): string[] {
    const changed: string[] = [];
    if (before.manufacturer !== after.manufacturer) changed.push('manufacturer');
    if (before.model !== after.model) changed.push('model');
    for (const name of equipmentFields(before.kind)) if (before.values[name] !== after.values[name]) changed.push(name);
    if (after.remark !== undefined && before.remark !== after.remark) changed.push('remark');
    return changed;
}

// ─── Reads ────────────────────────────────────────────────────────────────

/** The library's entries without their values, of the given kinds (every kind when none), by kind, manufacturer and model. */
export async function listEquipment(ctx: RequestContext, kinds?: readonly EquipmentKind[]): Promise<{ entries: EquipmentSummary[]; limit: number }> {
    await assertCanReadEquipmentLibrary(ctx);
    const rows = await runInPmReadContext(ctx, (db) => ElectricalEquipmentRepository.list(db, ctx, kinds));
    return { entries: rows.filter((r) => isEquipmentKind(r.kind)).map(toSummary), limit: EQUIPMENT_LIBRARY_MAX };
}

/** One entry with its values (404 `EQUIPMENT_NOT_FOUND` when it is not in the library). */
export async function getEquipment(ctx: RequestContext, id: string): Promise<EquipmentEntry> {
    await assertCanReadEquipmentLibrary(ctx);
    const row = await runInPmReadContext(ctx, (db) => ElectricalEquipmentRepository.get(db, ctx, id));
    if (!row) throw notFoundEquipment();
    return toEntry(row);
}

// ─── Writes ───────────────────────────────────────────────────────────────

export async function createEquipment(ctx: RequestContext, input: EquipmentInput): Promise<EquipmentEntry> {
    await assertCanManageEquipmentLibrary(ctx);
    const write = checkedWrite(input.kind, input);
    return runInPmContext(ctx, async (db) => {
        await ElectricalEquipmentRepository.lock(db, ctx);
        if ((await ElectricalEquipmentRepository.count(db, ctx)) >= EQUIPMENT_LIBRARY_MAX) {
            throw new ConflictError(`The library holds at most ${EQUIPMENT_LIBRARY_MAX} entries.`, { reason: 'EQUIPMENT_LIBRARY_FULL', limit: EQUIPMENT_LIBRARY_MAX });
        }
        await assertNameFree(db, ctx, input.kind, write);
        const row = await refusingDuplicate(() => ElectricalEquipmentRepository.create(db, ctx, input.kind, write));
        await logEvent(db, ctx, {
            action: 'ELECTRICAL_EQUIPMENT_CREATED',
            entityType: 'ElectricalEquipment',
            entityId: row.id,
            details: 'Added an entry to the equipment library',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ElectricalEquipment', operation: 'created', after: { kind: input.kind } },
        });
        return toEntry(row);
    });
}

/** Change an entry's names and values (its kind is fixed), on the version read. */
export async function updateEquipment(ctx: RequestContext, id: string, input: EquipmentUpdateInput, expectedVersion: number | undefined): Promise<EquipmentEntry> {
    await assertCanManageEquipmentLibrary(ctx);
    if (expectedVersion === undefined) throw preconditionRequired();
    return runInPmContext(ctx, async (db) => {
        await ElectricalEquipmentRepository.lock(db, ctx);
        const row = await ElectricalEquipmentRepository.get(db, ctx, id);
        if (!row) throw notFoundEquipment();
        const before = toEntry(row);
        const conflict = () => new ConflictError('This equipment changed since you read it.', { reason: 'VERSION_CONFLICT', current: before });
        if (before.version !== expectedVersion) throw conflict();
        const write = checkedWrite(before.kind, input);
        await assertNameFree(db, ctx, before.kind, write, id);
        const changed = changedFields(before, write);
        if (changed.length === 0) return before;
        if ((await refusingDuplicate(() => ElectricalEquipmentRepository.updateEntry(db, ctx, id, expectedVersion, write))) !== 1) throw conflict();
        await logEvent(db, ctx, {
            action: 'ELECTRICAL_EQUIPMENT_UPDATED',
            entityType: 'ElectricalEquipment',
            entityId: id,
            details: 'Changed an entry in the equipment library',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ElectricalEquipment', operation: 'updated', changedFields: changed },
        });
        return toEntry((await ElectricalEquipmentRepository.get(db, ctx, id))!);
    });
}

/** Delete an entry for good: every drawing keeps the values it copied (decision 413). */
export async function deleteEquipment(ctx: RequestContext, id: string): Promise<void> {
    await assertCanManageEquipmentLibrary(ctx);
    await runInPmContext(ctx, async (db) => {
        await ElectricalEquipmentRepository.lock(db, ctx);
        const row = await ElectricalEquipmentRepository.get(db, ctx, id);
        if (!row) throw notFoundEquipment();
        await ElectricalEquipmentRepository.delete(db, ctx, id);
        await logEvent(db, ctx, {
            action: 'ELECTRICAL_EQUIPMENT_DELETED',
            entityType: 'ElectricalEquipment',
            entityId: id,
            details: 'Removed an entry from the equipment library',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ElectricalEquipment', operation: 'deleted', before: { kind: row.kind } },
        });
    });
}

/**
 * Import one kind's entries from a CSV the person typed: all or nothing. A
 * row naming an entry already in the library (its manufacturer and model,
 * without regard to case: decision 568) replaces that entry in place, with
 * the file's spelling; every other row is added.
 */
export async function importEquipment(ctx: RequestContext, input: EquipmentImportInput): Promise<{ created: number; updated: number }> {
    await assertCanManageEquipmentLibrary(ctx);
    const { rows, problems } = parseEquipmentCsv(input.kind, input.csv);
    if (problems.length > 0) {
        throw badRequest('The file has lines that cannot be imported; nothing was imported.', {
            reason: 'EQUIPMENT_CSV_INVALID',
            problems: problems.slice(0, IMPORT_PROBLEMS_SHOWN),
            problemCount: problems.length,
        });
    }
    const writes = rows.map((row) => {
        try {
            return checkedWrite(input.kind, row);
        } catch (err) {
            // The parser holds the spec's bounds; the server's own check refuses what it did not (a name that is nothing once sanitised).
            const details = (err as { details?: { reason?: string; field?: string } }).details;
            throw badRequest('The file has lines that cannot be imported; nothing was imported.', {
                reason: 'EQUIPMENT_CSV_INVALID',
                problems: [{ line: row.line, column: details?.field, problem: details?.reason === 'EQUIPMENT_NAME' ? 'required' : 'range' }],
                problemCount: 1,
            });
        }
    });
    const seen = new Set<string>();
    writes.forEach((write, i) => {
        const key = equipmentNameKey(write.manufacturer, write.model);
        if (seen.has(key)) {
            throw badRequest('The file has lines that cannot be imported; nothing was imported.', {
                reason: 'EQUIPMENT_CSV_INVALID',
                problems: [{ line: rows[i]!.line, problem: 'duplicateRow' }],
                problemCount: 1,
            });
        }
        seen.add(key);
    });
    return runInPmContext(ctx, async (db) => {
        await ElectricalEquipmentRepository.lock(db, ctx);
        const existing = new Map((await ElectricalEquipmentRepository.namesOfKind(db, ctx, input.kind)).map((e) => [equipmentNameKey(e.manufacturer, e.model), e]));
        const fresh: EquipmentWrite[] = [];
        const replace: Array<{ id: string; write: EquipmentWrite }> = [];
        for (const write of writes) {
            const match = existing.get(equipmentNameKey(write.manufacturer, write.model));
            if (match) replace.push({ id: match.id, write });
            else fresh.push(write);
        }
        if ((await ElectricalEquipmentRepository.count(db, ctx)) + fresh.length > EQUIPMENT_LIBRARY_MAX) {
            throw new ConflictError(`The library holds at most ${EQUIPMENT_LIBRARY_MAX} entries.`, { reason: 'EQUIPMENT_LIBRARY_FULL', limit: EQUIPMENT_LIBRARY_MAX });
        }
        const created = await refusingDuplicate(() => ElectricalEquipmentRepository.createMany(db, ctx, input.kind, fresh));
        let updated = 0;
        for (const { id, write } of replace) {
            // A bounded drain of the file's own rows (at most EQUIPMENT_IMPORT_MAX_ROWS), each one conditional write.
            updated += await refusingDuplicate(() => ElectricalEquipmentRepository.updateEntry(db, ctx, id, null, write));
        }
        await logEvent(db, ctx, {
            action: 'ELECTRICAL_EQUIPMENT_IMPORTED',
            entityType: 'ElectricalEquipment',
            entityId: ctx.tenantId,
            details: `Imported ${created + updated} entries into the equipment library`,
            detailsJson: { category: 'custom', kind: input.kind, created, updated },
        });
        return { created, updated };
    });
}
