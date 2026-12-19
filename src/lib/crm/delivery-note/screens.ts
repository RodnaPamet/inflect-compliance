/**
 * What CRM's delivery-note screens share (Inflect Business P10.3b): the
 * fulfilment page, the order sheet's notes and the delivery-note templates
 * page of CRM's admin section. The API paths, the one command id an issue
 * keeps across a retry, the issue body as the API takes it, the template
 * editor's draft and its definition, and a PDF read that keeps the server's
 * refusal.
 *
 * Pure and free of server code, so a client island, the server page and a
 * unit test import the same thing. A form is checked here with the very
 * parsers the server applies (`fields.ts`), so a body the screen sends is the
 * body the server accepts, and a refusal names the member it refuses.
 */
import { apiErrorMessage } from '@/lib/api-error';
import { refusalReasonOf, type CrmSendResult } from '@/lib/crm/send';
import {
    DELIVERY_ADDRESS_MAX,
    DELIVERY_FIELD_TEXT_DEFAULT,
    oneLine,
    parseFieldValues,
    parseTemplateDefinition,
    type DeliveryFieldDefinition,
    type DeliveryFieldKind,
    type DeliveryProblem,
    type DeliveryTemplateDefinition,
} from './fields';

export { toWire, type Wire } from '@/lib/crm/accounting/screens';

export type DeliveryNoteScreenLocale = 'en' | 'bg';
export const DELIVERY_NOTE_LOCALES: readonly DeliveryNoteScreenLocale[] = ['en', 'bg'];

// ─── Fulfilment's orders ────────────────────────────────────────────────────

/** The statuses fulfilment reads: a confirmed order and on. A unit test holds them to the server's. */
export const FULFILMENT_STATUS_VALUES = ['CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED'] as const;
export type FulfilmentStatusValue = (typeof FULFILMENT_STATUS_VALUES)[number];

/** One page of fulfilment's order list: the API's default. */
export const FULFILMENT_PAGE_SIZE = 50;

/** The list query the status filter names, read the same way on the server and in the browser. */
export function fulfilmentListQuery(raw: { status?: string | null }): { status?: FulfilmentStatusValue } {
    const status = (FULFILMENT_STATUS_VALUES as readonly string[]).includes(raw.status ?? '') ? (raw.status as FulfilmentStatusValue) : undefined;
    return status ? { status } : {};
}

/** The API path of one page of fulfilment's order list. */
export function fulfilmentListPath(query: ReturnType<typeof fulfilmentListQuery>, cursor?: string | null): string {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    params.set('limit', String(FULFILMENT_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/fulfilment/orders?${params.toString()}`;
}

/** One confirmed order as fulfilment reads it: no price, no account. */
export function fulfilmentOrderPath(orderId: string): string {
    return `/crm/fulfilment/orders/${encodeURIComponent(orderId)}`;
}

/** A delivery's note as a DRAFT PDF: unnumbered, watermarked and not stored. */
export function deliveryNotePreviewPath(movementId: string): string {
    return `/crm/fulfilment/movements/${encodeURIComponent(movementId)}/delivery-note-preview`;
}

/** Issue a delivery's note. */
export function deliveryNoteIssuePath(movementId: string): string {
    return `/crm/fulfilment/movements/${encodeURIComponent(movementId)}/delivery-notes`;
}

/** A stored note's PDF, the bytes that were handed over. */
export function deliveryNoteDocumentPath(noteId: string): string {
    return `/crm/delivery-notes/${encodeURIComponent(noteId)}/document`;
}

/** The first twelve characters of a SHA-256: enough to compare by eye, never to verify. */
export function shortChecksum(hex: string): string {
    return hex.slice(0, 12);
}

/**
 * One command id per opening of the issue dialog: kept when the same note is
 * sent again after a lost answer, so the server answers with the first note
 * rather than issue a second; a new opening is a new id.
 */
export function newDeliveryNoteCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `delivery-note-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `delivery-note-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// ─── Filling a note ─────────────────────────────────────────────────────────

/** What a template offers fulfilment: its latest version and that version's definition. */
export interface DeliveryTemplateChoiceLike {
    id: string;
    latestVersion: number;
    definition: DeliveryTemplateDefinition;
}

export interface DeliveryNoteDraft {
    templateId: string | null;
    locale: DeliveryNoteScreenLocale;
    /** As typed; empty leaves the buyer's billing address. */
    deliverToAddress: string;
    /** By field key, as typed; an empty value is left out. */
    values: Record<string, string>;
}

/** A problem the form shows beside a member: its path and its reason code. */
export interface ScreenProblem {
    field: string;
    reason: string;
}

export type BuiltBody = { ok: true; body: Record<string, unknown> } | { ok: false; problem: ScreenProblem };

function problemOf(p: DeliveryProblem): ScreenProblem {
    return { field: p.field, reason: p.reason };
}

/** The draft for a delivery: the only offered template chosen, the person's language, the buyer's address left. */
export function initialDeliveryNoteDraft(templates: readonly DeliveryTemplateChoiceLike[], locale: string): DeliveryNoteDraft {
    return {
        templateId: templates.length === 1 ? templates[0].id : null,
        locale: locale === 'bg' ? 'bg' : 'en',
        deliverToAddress: '',
        values: {},
    };
}

/**
 * The preview or issue body as the API takes it, checked as the server checks
 * it: the template and the version on screen (so a version added meanwhile is
 * refused, never printed unseen), the language, an address only when typed,
 * and the template's field values. With a command id it is the issue body.
 */
export function deliveryNoteBody(
    draft: DeliveryNoteDraft,
    templates: readonly DeliveryTemplateChoiceLike[],
    commandId?: string,
): BuiltBody {
    const template = templates.find((tpl) => tpl.id === draft.templateId);
    if (!template) return { ok: false, problem: { field: 'templateId', reason: 'CRM_DELIVERY_TEMPLATE_REQUIRED' } };
    const address = oneLine(draft.deliverToAddress);
    if (address.length > DELIVERY_ADDRESS_MAX) return { ok: false, problem: { field: 'deliverToAddress', reason: 'CRM_DELIVERY_NOTE_ADDRESS' } };
    const typed: Record<string, string> = {};
    for (const [key, value] of Object.entries(draft.values)) {
        if (value.trim() !== '' && template.definition.fields.some((f) => f.key === key)) typed[key] = value;
    }
    const values = parseFieldValues(template.definition.fields, typed);
    if (!values.ok) return { ok: false, problem: problemOf(values.problem) };
    return {
        ok: true,
        body: {
            templateId: template.id,
            templateVersion: template.latestVersion,
            locale: draft.locale,
            ...(address ? { deliverToAddress: address } : {}),
            fieldValues: values.value,
            ...(commandId ? { commandId } : {}),
        },
    };
}

/** A field's label in the language the note is printed in. */
export function fieldLabel(field: Pick<DeliveryFieldDefinition, 'labelEn' | 'labelBg'>, locale: string): string {
    return locale === 'bg' ? field.labelBg : field.labelEn;
}

// ─── Editing a template ─────────────────────────────────────────────────────

export interface ChoiceDraft {
    value: string;
    labelEn: string;
    labelBg: string;
}

export interface FieldDraft {
    /** Left empty, it is made from the English label when saved. */
    key: string;
    kind: DeliveryFieldKind;
    required: boolean;
    labelEn: string;
    labelBg: string;
    /** TEXT only, as typed. */
    maxLength: string;
    /** CHOICE only. */
    choices: ChoiceDraft[];
}

export interface DefinitionDraft {
    fields: FieldDraft[];
    closingLineEn: string;
    closingLineBg: string;
    showWarehouse: boolean;
    showLot: boolean;
}

export function newFieldDraft(): FieldDraft {
    return { key: '', kind: 'TEXT', required: false, labelEn: '', labelBg: '', maxLength: String(DELIVERY_FIELD_TEXT_DEFAULT), choices: [] };
}

export function newChoiceDraft(): ChoiceDraft {
    return { value: '', labelEn: '', labelBg: '' };
}

/** A new template: no custom fields, no closing lines, warehouse and lot shown. */
export function emptyDefinitionDraft(): DefinitionDraft {
    return { fields: [], closingLineEn: '', closingLineBg: '', showWarehouse: true, showLot: true };
}

/** A version's definition as a draft to change: the next version starts from the latest. */
export function draftOfDefinition(def: DeliveryTemplateDefinition): DefinitionDraft {
    return {
        fields: def.fields.map((f) => ({
            key: f.key,
            kind: f.kind,
            required: f.required,
            labelEn: f.labelEn,
            labelBg: f.labelBg,
            maxLength: String(f.maxLength ?? DELIVERY_FIELD_TEXT_DEFAULT),
            choices: (f.choices ?? []).map((c) => ({ ...c })),
        })),
        closingLineEn: def.closingLineEn ?? '',
        closingLineBg: def.closingLineBg ?? '',
        showWarehouse: def.showWarehouse,
        showLot: def.showLot,
    };
}

/**
 * A key made from a label: lowercase Latin letters, digits and `_`, starting
 * with a letter, at most 40. A label with no Latin letter (a Bulgarian one,
 * say) gives `fallback`, so a key is never empty and never guessed from
 * another alphabet.
 */
export function keyOfLabel(label: string, fallback: string, max = 40): string {
    const slug = label
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^[^a-z]+/, '')
        .replace(/_+$/, '')
        .slice(0, max)
        .replace(/_+$/, '');
    return slug || fallback;
}

function choiceValueOf(c: ChoiceDraft, index: number): string {
    const typed = c.value.trim();
    if (typed) return typed;
    return keyOfLabel(c.labelEn, `option_${index + 1}`);
}

/**
 * The definition a draft describes, checked by the server's own parser: a
 * blank key or choice value is made from its English label, numbers are read
 * from their text, and only the members a field's kind takes are sent.
 */
export function definitionOfDraft(draft: DefinitionDraft): { ok: true; value: DeliveryTemplateDefinition } | { ok: false; problem: ScreenProblem } {
    const fields = draft.fields.map((f, i) => {
        const out: Record<string, unknown> = {
            key: f.key.trim() || keyOfLabel(f.labelEn, `field_${i + 1}`),
            kind: f.kind,
            required: f.required,
            labelEn: f.labelEn,
            labelBg: f.labelBg,
        };
        if (f.kind === 'TEXT') {
            const n = f.maxLength.trim() === '' ? DELIVERY_FIELD_TEXT_DEFAULT : Number(f.maxLength.trim());
            out.maxLength = Number.isFinite(n) ? n : f.maxLength;
        }
        if (f.kind === 'CHOICE') out.choices = f.choices.map((c, ci) => ({ value: choiceValueOf(c, ci), labelEn: c.labelEn, labelBg: c.labelBg }));
        return out;
    });
    const parsed = parseTemplateDefinition({
        fields,
        closingLineEn: draft.closingLineEn.trim() || null,
        closingLineBg: draft.closingLineBg.trim() || null,
        showWarehouse: draft.showWarehouse,
        showLot: draft.showLot,
    });
    return parsed.ok ? parsed : { ok: false, problem: problemOf(parsed.problem) };
}

/** The field a problem names (`fields.2.labelBg` → 2), or null when it names the whole template. */
export function problemFieldIndex(problem: ScreenProblem): number | null {
    const m = /^fields\.(\d+)(\.|$)/.exec(problem.field);
    return m ? Number(m[1]) : null;
}

/** The value key a field-value problem names (`fieldValues.received_by` → `received_by`). */
export function problemValueKey(problem: ScreenProblem): string | null {
    const m = /^fieldValues\.([a-z][a-z0-9_]*)$/.exec(problem.field);
    return m ? m[1] : null;
}

// ─── Template routes ────────────────────────────────────────────────────────

/** A template's name, at most this long (the usecase's `CRM_DELIVERY_TEMPLATE_LABEL_MAX`; a unit test holds them equal). */
export const DELIVERY_TEMPLATE_LABEL_MAX = 80;

export const DELIVERY_TEMPLATES_PATH = '/admin/crm/delivery-note-templates';

/** One template, or the versions added to it. */
export function deliveryTemplatePath(templateId: string, part?: 'versions'): string {
    return `${DELIVERY_TEMPLATES_PATH}/${encodeURIComponent(templateId)}${part ? `/${part}` : ''}`;
}

/** A template version laid out over a made-up delivery, as a watermarked sample PDF. */
export function deliveryTemplatePreviewPath(templateId: string, locale: DeliveryNoteScreenLocale, version?: number): string {
    const params = new URLSearchParams({ locale });
    if (version !== undefined) params.set('version', String(version));
    return `${deliveryTemplatePath(templateId)}/preview?${params.toString()}`;
}

/** A new template as the API takes it. */
export function createTemplateBody(label: string, definition: DeliveryTemplateDefinition): Record<string, unknown> {
    return { templateLabel: label.trim(), definition };
}

/** A new version, naming the template version on screen. */
export function templateVersionBody(expectedVersion: number, definition: DeliveryTemplateDefinition): Record<string, unknown> {
    return { expectedVersion, definition };
}

/** A rename or a retirement, naming the template version on screen. */
export function templateChangeBody(expectedVersion: number, change: { templateLabel?: string; retired?: true }): Record<string, unknown> {
    return {
        expectedVersion,
        ...(change.templateLabel !== undefined ? { templateLabel: change.templateLabel.trim() } : {}),
        ...(change.retired ? { retired: true } : {}),
    };
}

// ─── A PDF answer ───────────────────────────────────────────────────────────

/**
 * Ask the API for a PDF (a draft note's preview). The bytes come back as a
 * Blob the screen opens through an object URL it revokes; a refusal comes back
 * with the server's own sentence and reason, as `crmSend` gives it, never as
 * a throw. An answer that is not a PDF is a failure.
 */
export async function fetchDeliveryNotePdf(url: string, body: unknown, fallback: string): Promise<CrmSendResult<Blob>> {
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            const parsed = await res.json().catch(() => null);
            const reason = refusalReasonOf(parsed);
            return { ok: false, message: apiErrorMessage(parsed, fallback), status: res.status, reason, details: null };
        }
        if (!(res.headers.get('Content-Type') ?? '').startsWith('application/pdf')) {
            return { ok: false, message: fallback, status: res.status, reason: null, details: null };
        }
        return { ok: true, body: await res.blob() };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null, details: null };
    }
}
