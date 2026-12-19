/**
 * The made-up delivery a template preview prints (Inflect Business P10.3).
 *
 * A sales manager sees a template laid out before any delivery uses it: the
 * workspace's own seller details where its quote settings name them, an
 * invented customer, address and two lines, and a sample value in every
 * controlled field. Nothing here is read from a customer or an order, and
 * the preview is always a draft.
 *
 * Pure and client-safe.
 */
import { DELIVERY_NOTE_LAYOUT, type DeliveryFieldDefinition } from './fields';
import type { DeliveryNoteContent, DeliveryNoteLocale, DeliveryNoteParty, DeliveryNoteTemplateContent } from './content';

const SAMPLE: Record<DeliveryNoteLocale, {
    seller: string;
    buyer: string;
    address: string;
    lines: Array<{ description: string; unit: string }>;
    text: string;
}> = {
    en: {
        seller: 'Your company',
        buyer: 'Sample Customer Ltd',
        address: '1 Sample Street, Sofia',
        lines: [{ description: 'Sample product', unit: 'pcs' }, { description: 'Second sample product', unit: 'box' }],
        text: 'Sample text',
    },
    bg: {
        seller: 'Вашата фирма',
        buyer: 'Примерен клиент ЕООД',
        address: 'ул. Примерна 1, София',
        lines: [{ description: 'Примерен продукт', unit: 'бр.' }, { description: 'Втори примерен продукт', unit: 'кутия' }],
        text: 'Примерен текст',
    },
};

/** A value of the field's kind, valid against its own bounds. */
export function sampleFieldValue(field: DeliveryFieldDefinition, locale: DeliveryNoteLocale, day: string): string {
    switch (field.kind) {
        case 'NUMBER':
            return '12';
        case 'DATE':
            return day;
        case 'CHOICE':
            return field.choices?.[0]?.value ?? '';
        default:
            return SAMPLE[locale].text.slice(0, field.maxLength ?? SAMPLE[locale].text.length);
    }
}

/**
 * The preview's content for one template version in one language. `seller`
 * is the workspace's own (from its quote settings) when it has named one.
 */
export function sampleDeliveryNoteContent(
    template: DeliveryNoteTemplateContent,
    locale: DeliveryNoteLocale,
    deliveredOn: string,
    seller: DeliveryNoteParty | null,
): DeliveryNoteContent {
    const s = SAMPLE[locale];
    const values: Record<string, string> = {};
    for (const f of template.fields) values[f.key] = sampleFieldValue(f, locale, deliveredOn);
    return {
        layout: DELIVERY_NOTE_LAYOUT,
        locale,
        noteNumber: null,
        orderNumber: 1,
        customerReference: 'PO-1001',
        shopReference: null,
        deliveryReference: 'WH-0001',
        deliveredOn,
        seller: seller ?? { name: s.seller, details: [] },
        buyer: { name: s.buyer, details: [{ kind: 'COMPANY_NUMBER', value: '000000000' }] },
        deliverToAddress: s.address,
        lines: s.lines.map((line, i) => ({
            position: i + 1,
            description: line.description,
            quantity: i === 0 ? '4' : '1.5',
            unit: line.unit,
            warehouseCode: 'MAIN',
            lotCode: i === 0 ? 'L-0001' : null,
        })),
        template,
        values,
    };
}
