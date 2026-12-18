/**
 * A delivery-note template's definition and the values a note fills into it
 * (Inflect Business P10.3).
 *
 * A template version is a closed definition: at most ten CONTROLLED custom
 * fields, each a key, a kind (text, number, date or one of a list), whether
 * it is required, a label in English and in Bulgarian and its bounds; a
 * closing line in each language; and whether each line shows its warehouse
 * and lot. A note fills only those fields, each checked against its kind, so
 * nothing on a note is free beyond what a sales manager allowed.
 *
 * Pure and client-safe: the screens check a form with the same rules the
 * server applies. Problems are returned, not thrown; the usecases turn them
 * into 400s.
 */

export const DELIVERY_NOTE_LAYOUT = 'crm-delivery-note/1';
export const DELIVERY_FIELD_KINDS = ['TEXT', 'NUMBER', 'DATE', 'CHOICE'] as const;
export type DeliveryFieldKind = (typeof DELIVERY_FIELD_KINDS)[number];

export const DELIVERY_FIELDS_MAX = 10;
export const DELIVERY_FIELD_LABEL_MAX = 60;
export const DELIVERY_FIELD_TEXT_MAX = 200;
export const DELIVERY_FIELD_TEXT_DEFAULT = 100;
export const DELIVERY_FIELD_CHOICES_MAX = 20;
export const DELIVERY_CLOSING_LINE_MAX = 300;
export const DELIVERY_ADDRESS_MAX = 300;

const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const CHOICE_VALUE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** Up to twelve whole digits and six decimals, optionally negative. */
const NUMBER_TEXT = /^-?\d{1,12}(\.\d{1,6})?$/;
const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface DeliveryFieldChoice {
    value: string;
    labelEn: string;
    labelBg: string;
}

export interface DeliveryFieldDefinition {
    key: string;
    kind: DeliveryFieldKind;
    required: boolean;
    labelEn: string;
    labelBg: string;
    /** TEXT only: the longest value accepted (1..200). */
    maxLength?: number;
    /** CHOICE only: the values offered, in order (1..20). */
    choices?: DeliveryFieldChoice[];
}

export interface DeliveryTemplateDefinition {
    fields: DeliveryFieldDefinition[];
    closingLineEn: string | null;
    closingLineBg: string | null;
    showWarehouse: boolean;
    showLot: boolean;
}

export interface DeliveryProblem {
    reason: string;
    /** The input's path, e.g. `fields.2.labelBg` or `values.received_by`. */
    field: string;
    message: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: DeliveryProblem };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = <T>(reason: string, field: string, message: string): Parsed<T> => ({ ok: false, problem: { reason, field, message } });

/** One line of text: control characters folded to spaces, runs of space collapsed, trimmed. */
export function oneLine(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function label(value: unknown, field: string): Parsed<string> {
    const text = oneLine(value);
    if (text.length < 1 || text.length > DELIVERY_FIELD_LABEL_MAX) {
        return fail('CRM_DELIVERY_TEMPLATE_LABEL', field, `A label is 1 to ${DELIVERY_FIELD_LABEL_MAX} characters.`);
    }
    return ok(text);
}

function closingLine(value: unknown, field: string): Parsed<string | null> {
    if (value === null || value === undefined) return ok(null);
    const text = oneLine(value);
    if (text === '') return ok(null);
    if (text.length > DELIVERY_CLOSING_LINE_MAX) {
        return fail('CRM_DELIVERY_TEMPLATE_CLOSING_LINE', field, `A closing line is at most ${DELIVERY_CLOSING_LINE_MAX} characters.`);
    }
    return ok(text);
}

function parseField(input: unknown, index: number, seen: Set<string>): Parsed<DeliveryFieldDefinition> {
    const at = `fields.${index}`;
    if (!isPlainObject(input)) return fail('CRM_DELIVERY_TEMPLATE_FIELD', at, 'A field is an object.');
    const key = typeof input.key === 'string' ? input.key : '';
    if (!FIELD_KEY.test(key)) {
        return fail('CRM_DELIVERY_TEMPLATE_FIELD_KEY', `${at}.key`, 'A field key is a lowercase letter, then up to 39 lowercase letters, digits or _.');
    }
    if (seen.has(key)) return fail('CRM_DELIVERY_TEMPLATE_FIELD_KEY', `${at}.key`, 'Each field has its own key.');
    seen.add(key);
    const kind = input.kind;
    if (typeof kind !== 'string' || !(DELIVERY_FIELD_KINDS as readonly string[]).includes(kind)) {
        return fail('CRM_DELIVERY_TEMPLATE_FIELD_KIND', `${at}.kind`, 'A field is text, a number, a date or a choice.');
    }
    if (typeof input.required !== 'boolean') {
        return fail('CRM_DELIVERY_TEMPLATE_FIELD', `${at}.required`, 'Say whether the field is required.');
    }
    const en = label(input.labelEn, `${at}.labelEn`);
    if (!en.ok) return en;
    const bg = label(input.labelBg, `${at}.labelBg`);
    if (!bg.ok) return bg;
    const field: DeliveryFieldDefinition = { key, kind: kind as DeliveryFieldKind, required: input.required, labelEn: en.value, labelBg: bg.value };

    if (kind === 'TEXT') {
        const max = input.maxLength ?? DELIVERY_FIELD_TEXT_DEFAULT;
        if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > DELIVERY_FIELD_TEXT_MAX) {
            return fail('CRM_DELIVERY_TEMPLATE_FIELD', `${at}.maxLength`, `A text field takes 1 to ${DELIVERY_FIELD_TEXT_MAX} characters.`);
        }
        field.maxLength = max;
    } else if (input.maxLength !== undefined) {
        return fail('CRM_DELIVERY_TEMPLATE_FIELD', `${at}.maxLength`, 'Only a text field has a length.');
    }

    if (kind === 'CHOICE') {
        const choices = input.choices;
        if (!Array.isArray(choices) || choices.length < 1 || choices.length > DELIVERY_FIELD_CHOICES_MAX) {
            return fail('CRM_DELIVERY_TEMPLATE_FIELD_CHOICES', `${at}.choices`, `A choice field offers 1 to ${DELIVERY_FIELD_CHOICES_MAX} values.`);
        }
        const values = new Set<string>();
        const parsed: DeliveryFieldChoice[] = [];
        for (let i = 0; i < choices.length; i++) {
            const c = choices[i];
            const cat = `${at}.choices.${i}`;
            if (!isPlainObject(c) || typeof c.value !== 'string' || !CHOICE_VALUE.test(c.value)) {
                return fail('CRM_DELIVERY_TEMPLATE_FIELD_CHOICES', `${cat}.value`, 'A choice value is up to 40 lowercase letters, digits, _ or -.');
            }
            if (values.has(c.value)) return fail('CRM_DELIVERY_TEMPLATE_FIELD_CHOICES', `${cat}.value`, 'Each choice has its own value.');
            values.add(c.value);
            const cen = label(c.labelEn, `${cat}.labelEn`);
            if (!cen.ok) return cen;
            const cbg = label(c.labelBg, `${cat}.labelBg`);
            if (!cbg.ok) return cbg;
            parsed.push({ value: c.value, labelEn: cen.value, labelBg: cbg.value });
        }
        field.choices = parsed;
    } else if (input.choices !== undefined) {
        return fail('CRM_DELIVERY_TEMPLATE_FIELD_CHOICES', `${at}.choices`, 'Only a choice field offers values.');
    }
    return ok(field);
}

/** Check a template definition as a sales manager sent it. */
export function parseTemplateDefinition(input: unknown): Parsed<DeliveryTemplateDefinition> {
    if (!isPlainObject(input)) return fail('CRM_DELIVERY_TEMPLATE_DEFINITION', 'definition', 'A template definition is an object.');
    const fields = input.fields ?? [];
    if (!Array.isArray(fields) || fields.length > DELIVERY_FIELDS_MAX) {
        return fail('CRM_DELIVERY_TEMPLATE_FIELDS', 'fields', `A template has at most ${DELIVERY_FIELDS_MAX} custom fields.`);
    }
    const seen = new Set<string>();
    const parsedFields: DeliveryFieldDefinition[] = [];
    for (let i = 0; i < fields.length; i++) {
        const field = parseField(fields[i], i, seen);
        if (!field.ok) return field;
        parsedFields.push(field.value);
    }
    const en = closingLine(input.closingLineEn, 'closingLineEn');
    if (!en.ok) return en;
    const bg = closingLine(input.closingLineBg, 'closingLineBg');
    if (!bg.ok) return bg;
    for (const flag of ['showWarehouse', 'showLot'] as const) {
        if (typeof input[flag] !== 'boolean') return fail('CRM_DELIVERY_TEMPLATE_DEFINITION', flag, 'Say whether lines show their warehouse and lot.');
    }
    return ok({
        fields: parsedFields,
        closingLineEn: en.value,
        closingLineBg: bg.value,
        showWarehouse: input.showWarehouse as boolean,
        showLot: input.showLot as boolean,
    });
}

/** The definition as canonical JSON: fixed key order, so its hash is stable. */
export function canonicalDefinition(def: DeliveryTemplateDefinition): string {
    return JSON.stringify({
        layout: DELIVERY_NOTE_LAYOUT,
        fields: def.fields.map(canonicalField),
        closingLineEn: def.closingLineEn,
        closingLineBg: def.closingLineBg,
        showWarehouse: def.showWarehouse,
        showLot: def.showLot,
    });
}

function canonicalField(f: DeliveryFieldDefinition): Record<string, unknown> {
    const out: Record<string, unknown> = { key: f.key, kind: f.kind, required: f.required, labelEn: f.labelEn, labelBg: f.labelBg };
    if (f.kind === 'TEXT') out.maxLength = f.maxLength ?? DELIVERY_FIELD_TEXT_DEFAULT;
    if (f.kind === 'CHOICE') out.choices = (f.choices ?? []).map((c) => ({ value: c.value, labelEn: c.labelEn, labelBg: c.labelBg }));
    return out;
}

/** The fields as stored on a version: canonical objects in print order. */
export function storedFields(def: DeliveryTemplateDefinition): Array<Record<string, unknown>> {
    return def.fields.map(canonicalField);
}

/** Read a version's stored fields back; a stored row is trusted to be canonical but is checked all the same. */
export function fieldsFromStored(json: unknown): DeliveryFieldDefinition[] {
    const parsed = parseTemplateDefinition({ fields: json, closingLineEn: null, closingLineBg: null, showWarehouse: false, showLot: false });
    if (!parsed.ok) throw new Error(`Stored delivery-note fields do not read: ${parsed.problem.reason}`);
    return parsed.value.fields;
}

function isRealDay(text: string): boolean {
    const m = DAY_TEXT.exec(text);
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y < 1900 || y > 2999 || mo < 1 || mo > 12 || d < 1) return false;
    const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return d <= days;
}

/**
 * Check the values a person filled in. `input` maps a field key to its value:
 * text as typed, a number as decimal text (or a number), a date as
 * `YYYY-MM-DD`, a choice as its value. A key the template does not define is
 * refused, never ignored; an empty optional field is left out.
 */
export function parseFieldValues(fields: readonly DeliveryFieldDefinition[], input: unknown): Parsed<Record<string, string>> {
    const raw = input ?? {};
    if (!isPlainObject(raw)) return fail('CRM_DELIVERY_FIELD_VALUES', 'fieldValues', 'The field values are an object.');
    const byKey = new Map(fields.map((f) => [f.key, f]));
    for (const key of Object.keys(raw)) {
        if (!byKey.has(key)) return fail('CRM_DELIVERY_FIELD_UNKNOWN', `fieldValues.${key}`, 'The template has no such field.');
    }
    const values: Record<string, string> = {};
    for (const f of fields) {
        const at = `fieldValues.${f.key}`;
        const given = raw[f.key];
        let text: string;
        if (given === null || given === undefined) text = '';
        else if (typeof given === 'number' && f.kind === 'NUMBER' && Number.isFinite(given)) text = String(given);
        else if (typeof given === 'string') text = oneLine(given);
        else return fail('CRM_DELIVERY_FIELD_INVALID', at, 'This value is not of the field’s kind.');
        if (text === '') {
            if (f.required) return fail('CRM_DELIVERY_FIELD_REQUIRED', at, 'This field is required.');
            continue;
        }
        switch (f.kind) {
            case 'TEXT':
                if (text.length > (f.maxLength ?? DELIVERY_FIELD_TEXT_DEFAULT)) {
                    return fail('CRM_DELIVERY_FIELD_INVALID', at, 'This value is longer than the field allows.');
                }
                break;
            case 'NUMBER':
                if (!NUMBER_TEXT.test(text)) return fail('CRM_DELIVERY_FIELD_INVALID', at, 'This field takes a number.');
                break;
            case 'DATE':
                if (!isRealDay(text)) return fail('CRM_DELIVERY_FIELD_INVALID', at, 'This field takes a date as YYYY-MM-DD.');
                break;
            case 'CHOICE':
                if (!(f.choices ?? []).some((c) => c.value === text)) {
                    return fail('CRM_DELIVERY_FIELD_INVALID', at, 'This field takes one of its listed values.');
                }
                break;
        }
        values[f.key] = text;
    }
    return ok(values);
}

/** The filled values as canonical JSON text, in the template's field order. */
export function canonicalFieldValues(fields: readonly DeliveryFieldDefinition[], values: Record<string, string>): string {
    return JSON.stringify(fields.filter((f) => values[f.key] !== undefined).map((f) => [f.key, values[f.key]]));
}

/** Read stored values back into a map. */
export function fieldValuesFromStored(text: string): Record<string, string> {
    const parsed: unknown = JSON.parse(text);
    const out: Record<string, string> = {};
    if (!Array.isArray(parsed)) return out;
    for (const pair of parsed) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') out[pair[0]] = pair[1];
    }
    return out;
}
