/**
 * The firm's request fields, pure (Infleqt Audit 4Ug): the shapes, the view
 * of a request's values, and the check of what a write may set. No server
 * imports, so the request pages and their tests can hold it.
 */

/** The three slots: a request's `firmFieldValue1Id` .. `firmFieldValue3Id`. */
export const FIRM_FIELD_SLOTS = [1, 2, 3] as const;
export type FirmFieldSlot = (typeof FIRM_FIELD_SLOTS)[number];

/** A field's name, at most this long. */
export const FIRM_FIELD_NAME_MAX = 40;
/** A value's label, at most this long. */
export const FIRM_FIELD_VALUE_MAX = 100;
/** At most this many values, live and retired, on one field. */
export const FIRM_FIELD_VALUE_CAP = 300;

export interface FirmFieldValueDef {
    id: string;
    label: string;
    /** Retired: kept on the requests that have it, no longer offered. */
    retired: boolean;
}

export interface FirmFieldDefinition {
    slot: FirmFieldSlot;
    /** Null while the slot has never been saved. */
    fieldId: string | null;
    /** Null: the field is not in use and is shown nowhere. */
    name: string | null;
    values: FirmFieldValueDef[];
}

/** A request's value of one named field, as both sides read it. */
export interface RequestFirmField {
    slot: FirmFieldSlot;
    name: string;
    value: { id: string; label: string } | null;
}

/** What a request write may name: a value id per slot, null to clear, absent to keep. */
export type FirmFieldInput = Partial<Record<'1' | '2' | '3', string | null>>;

export type FirmValueIds = {
    firmFieldValue1Id: string | null;
    firmFieldValue2Id: string | null;
    firmFieldValue3Id: string | null;
};

export function columnOf(slot: FirmFieldSlot): keyof FirmValueIds {
    return `firmFieldValue${slot}Id` as keyof FirmValueIds;
}

/** The named fields with this request's value of each (a retired value still shows). */
export function requestFirmFields(defs: readonly FirmFieldDefinition[], row: FirmValueIds): RequestFirmField[] {
    return defs
        .filter((d): d is FirmFieldDefinition & { name: string } => !!d.name)
        .map((d) => {
            const id = row[columnOf(d.slot)];
            const v = id ? d.values.find((x) => x.id === id) : undefined;
            return { slot: d.slot, name: d.name, value: v ? { id: v.id, label: v.label } : null };
        });
}

export type FirmFieldRefusal = { slot: FirmFieldSlot; reason: 'FIRM_FIELD_NOT_IN_USE' | 'FIRM_FIELD_VALUE_UNKNOWN' };

/**
 * The column writes a request write's field input asks for, or the first
 * refusal. A value must be a LIVE value of the named field in that slot;
 * `current` lets a write repeat a value that has since been retired.
 */
export function resolveFirmFieldInput(
    defs: readonly FirmFieldDefinition[],
    input: FirmFieldInput | undefined,
    current?: Partial<FirmValueIds>,
): { data: Partial<FirmValueIds> } | { refusal: FirmFieldRefusal } {
    const data: Partial<FirmValueIds> = {};
    if (!input) return { data };
    for (const slot of FIRM_FIELD_SLOTS) {
        const key = String(slot) as '1' | '2' | '3';
        if (!(key in input)) continue;
        const id = input[key];
        const column = columnOf(slot);
        if (id === null || id === undefined || id === '') {
            data[column] = null;
            continue;
        }
        const def = defs.find((d) => d.slot === slot);
        if (!def?.name) return { refusal: { slot, reason: 'FIRM_FIELD_NOT_IN_USE' } };
        if (current?.[column] === id) {
            data[column] = id;
            continue;
        }
        if (!def.values.some((v) => v.id === id && !v.retired)) {
            return { refusal: { slot, reason: 'FIRM_FIELD_VALUE_UNKNOWN' } };
        }
        data[column] = id;
    }
    return { data };
}
