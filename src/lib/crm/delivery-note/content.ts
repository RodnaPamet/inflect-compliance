/**
 * What a delivery note says (Inflect Business P10.3), layout
 * `crm-delivery-note/1`: the shape its digest is made over and its PDF is
 * rendered from, and nothing else.
 *
 * The note is built from rows that do not move: the order's number and the
 * references frozen on it, the delivery as the stock provider reported it
 * (its date, its reference, every line with its warehouse and lot), the
 * seller and buyer as the accepted revision names them, the address typed
 * (or the buyer's billing address), and the template version with the
 * values a person filled into its controlled fields. It carries no price:
 * a warehouse prints it, and a delivery note says what left, not what it
 * cost.
 *
 * The delivery date is the movement's own day, kept apart from the order's
 * and the confirmation's dates and from any payment.
 *
 * Pure and client-safe.
 */
import { localDateOf } from '@/lib/tasks/deadline';
import { DELIVERY_NOTE_LAYOUT, type DeliveryFieldDefinition } from './fields';

/**
 * The zone a delivery note's day is read in (P10.H, the НАП check): the day
 * the goods left, in Bulgaria. A delivery at 01:30 in Sofia is 23:30 the day
 * before in UTC, and the note names the day the customer and the revenue
 * agency would.
 */
export const DELIVERY_NOTE_TIME_ZONE = 'Europe/Sofia';

/** The calendar day a delivery happened on in Bulgaria, `YYYY-MM-DD` (never its UTC day). */
export function deliveryDayOf(occurredAt: Date): string {
    return localDateOf(occurredAt, DELIVERY_NOTE_TIME_ZONE);
}

export type DeliveryNoteLocale = 'en' | 'bg';

export interface DeliveryNoteLine {
    /** 1.., the movement line's own position. */
    position: number;
    /** The order line's label, as the revision priced it. */
    description: string;
    /** Decimal text, as the provider reported it. */
    quantity: string;
    /** The order line's unit label. */
    unit: string;
    warehouseCode: string;
    lotCode: string | null;
}

export interface DeliveryNoteParty {
    name: string;
    details: Array<{ kind: 'COMPANY_NUMBER' | 'VAT_NUMBER' | 'ADDRESS'; value: string }>;
}

export interface DeliveryNoteTemplateContent {
    templateLabel: string;
    versionNumber: number;
    definitionHash: string;
    fields: DeliveryFieldDefinition[];
    closingLineEn: string | null;
    closingLineBg: string | null;
    showWarehouse: boolean;
    showLot: boolean;
}

export interface DeliveryNoteContent {
    layout: typeof DELIVERY_NOTE_LAYOUT;
    locale: DeliveryNoteLocale;
    /** Null on a preview: a draft is never numbered. */
    noteNumber: number | null;
    orderNumber: number;
    customerReference: string | null;
    shopReference: string | null;
    /** The provider's own delivery reference, when it gave one. */
    deliveryReference: string | null;
    /** The delivery's calendar day in Bulgaria (`deliveryDayOf`), `YYYY-MM-DD`. */
    deliveredOn: string;
    seller: DeliveryNoteParty;
    buyer: DeliveryNoteParty;
    deliverToAddress: string;
    lines: DeliveryNoteLine[];
    template: DeliveryNoteTemplateContent;
    /** The filled values by field key; an empty optional field is absent. */
    values: Record<string, string>;
}

/** `5` → `DN-0005`. */
export function deliveryNoteRef(noteNumber: number): string {
    return `DN-${String(noteNumber).padStart(4, '0')}`;
}

/** `5` → `SO-0005`, as the order list prints it. */
export function orderRefOf(orderNumber: number): string {
    return `SO-${String(orderNumber).padStart(4, '0')}`;
}

/**
 * The content as canonical JSON text: fixed key order, lines by position,
 * values in the template's field order. Its SHA-256 is the note's content
 * hash, which the PDF prints on every page.
 */
export function canonicalDeliveryNoteContent(c: DeliveryNoteContent): string {
    const party = (p: DeliveryNoteParty) => ({ name: p.name, details: p.details.map((d) => ({ kind: d.kind, value: d.value })) });
    return JSON.stringify({
        layout: c.layout,
        locale: c.locale,
        noteNumber: c.noteNumber,
        orderNumber: c.orderNumber,
        customerReference: c.customerReference,
        shopReference: c.shopReference,
        deliveryReference: c.deliveryReference,
        deliveredOn: c.deliveredOn,
        seller: party(c.seller),
        buyer: party(c.buyer),
        deliverToAddress: c.deliverToAddress,
        lines: [...c.lines].sort((a, b) => a.position - b.position).map((l) => ({
            position: l.position,
            description: l.description,
            quantity: l.quantity,
            unit: l.unit,
            warehouseCode: l.warehouseCode,
            lotCode: l.lotCode,
        })),
        template: {
            templateLabel: c.template.templateLabel,
            versionNumber: c.template.versionNumber,
            definitionHash: c.template.definitionHash,
        },
        values: c.template.fields.filter((f) => c.values[f.key] !== undefined).map((f) => [f.key, c.values[f.key]]),
    });
}
