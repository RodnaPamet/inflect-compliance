/**
 * CRM's delivery notes (Inflect Business P10.3): a template's controlled
 * fields and the values filled into them, the note's canonical content, and
 * its PDF. The document prints no price, a preview is a numbered nothing (a
 * DRAFT), and the same note renders the same bytes, which is what the stored
 * file's SHA-256 rests on.
 */
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { createHash } from 'node:crypto';
import {
    canonicalDefinition,
    canonicalFieldValues,
    DELIVERY_FIELDS_MAX,
    DELIVERY_NOTE_LAYOUT,
    fieldsFromStored,
    fieldValuesFromStored,
    parseFieldValues,
    parseTemplateDefinition,
    storedFields,
    type DeliveryTemplateDefinition,
} from '@/lib/crm/delivery-note/fields';
import { canonicalDeliveryNoteContent, deliveryDayOf, deliveryNoteRef, type DeliveryNoteContent } from '@/lib/crm/delivery-note/content';
import { buildDeliveryNoteDocumentModel, renderDeliveryNoteDocument, type DeliveryNoteDocumentInput } from '@/lib/crm/delivery-note/render';
import { sampleDeliveryNoteContent } from '@/lib/crm/delivery-note/sample';
import { formatDay } from '@/lib/crm/quote-document/format';
import { deliveryNoteSelect, toDeliveryNoteView, type DeliveryNoteRow } from '@/app-layer/usecases/crm/delivery-note-views';

const DEFINITION = {
    fields: [
        { key: 'carrier', kind: 'TEXT', required: true, labelEn: 'Carrier', labelBg: 'Превозвач', maxLength: 40 },
        { key: 'pallets', kind: 'NUMBER', required: false, labelEn: 'Pallets', labelBg: 'Палети' },
        { key: 'unloaded_on', kind: 'DATE', required: false, labelEn: 'Unloaded on', labelBg: 'Разтоварено на' },
        {
            key: 'condition',
            kind: 'CHOICE',
            required: true,
            labelEn: 'Condition',
            labelBg: 'Състояние',
            choices: [
                { value: 'intact', labelEn: 'Intact', labelBg: 'Без забележки' },
                { value: 'damaged', labelEn: 'Damaged', labelBg: 'С повреда' },
            ],
        },
    ],
    closingLineEn: 'Goods received in the quantities shown.',
    closingLineBg: 'Стоката е получена в посочените количества.',
    showWarehouse: true,
    showLot: false,
};

function definition(): DeliveryTemplateDefinition {
    const parsed = parseTemplateDefinition(DEFINITION);
    if (!parsed.ok) throw new Error(parsed.problem.message);
    return parsed.value;
}

function problemOf(input: unknown): { reason: string; field: string } {
    const parsed = parseTemplateDefinition(input);
    if (parsed.ok) throw new Error('expected a refusal');
    return { reason: parsed.problem.reason, field: parsed.problem.field };
}

function content(overrides: Partial<DeliveryNoteContent> = {}): DeliveryNoteContent {
    const def = definition();
    return {
        layout: DELIVERY_NOTE_LAYOUT,
        locale: 'en',
        noteNumber: 5,
        orderNumber: 12,
        customerReference: 'PO-77',
        shopReference: 'Shop 3',
        deliveryReference: 'WH-DEL-0042',
        deliveredOn: '2026-12-18',
        seller: { name: 'Synthetic Supplier Ltd', details: [{ kind: 'COMPANY_NUMBER', value: '987654321' }] },
        buyer: { name: 'Пример Трейд ООД', details: [{ kind: 'VAT_NUMBER', value: 'BG123456789' }] },
        deliverToAddress: 'ул. Витоша 1, София',
        lines: [
            { position: 2, description: 'Office chair', quantity: '6', unit: 'pcs', warehouseCode: 'SOF-1', lotCode: 'L-7' },
            { position: 1, description: 'Desk', quantity: '4', unit: 'pcs', warehouseCode: 'SOF-1', lotCode: null },
        ],
        template: {
            templateLabel: 'Standard',
            versionNumber: 2,
            definitionHash: 'd'.repeat(64),
            ...def,
        },
        values: { carrier: 'Speedy', pallets: '2', condition: 'intact' },
        ...overrides,
    };
}

function input(overrides: Partial<DeliveryNoteDocumentInput> = {}): DeliveryNoteDocumentInput {
    const c = overrides.content ?? content();
    return {
        content: c,
        contentHash: createHash('sha256').update(canonicalDeliveryNoteContent(c)).digest('hex'),
        issuedAt: new Date('2026-12-18T10:00:00.000Z'),
        draft: false,
        ...overrides,
    };
}

async function textOf(bytes: Buffer): Promise<string> {
    // A plain Uint8Array copy: pdf-parse reads a pooled Buffer from the pool's start.
    const parsed = await pdfParse(new Uint8Array(bytes) as unknown as Buffer, { max: 10 });
    return parsed.text.replace(/[\s\u00A0]+/g, ' ');
}

describe('a delivery-note template definition', () => {
    it('reads each kind of field, defaulting a text field’s length', () => {
        const def = definition();
        expect(def.fields.map((f) => [f.key, f.kind, f.required])).toEqual([
            ['carrier', 'TEXT', true],
            ['pallets', 'NUMBER', false],
            ['unloaded_on', 'DATE', false],
            ['condition', 'CHOICE', true],
        ]);
        expect(def.fields[0].maxLength).toBe(40);
        expect(def.fields[3].choices!.map((c) => c.value)).toEqual(['intact', 'damaged']);
        const noLength = parseTemplateDefinition({ ...DEFINITION, fields: [{ key: 'note', kind: 'TEXT', required: false, labelEn: 'Note', labelBg: 'Бележка' }] });
        expect(noLength.ok && noLength.value.fields[0].maxLength).toBe(100);
    });

    it('names the member it refuses', () => {
        const field = DEFINITION.fields[0];
        expect(problemOf({ ...DEFINITION, fields: [{ ...field, key: 'Carrier' }] })).toEqual({ reason: 'CRM_DELIVERY_TEMPLATE_FIELD_KEY', field: 'fields.0.key' });
        expect(problemOf({ ...DEFINITION, fields: [field, { ...field }] })).toEqual({ reason: 'CRM_DELIVERY_TEMPLATE_FIELD_KEY', field: 'fields.1.key' });
        expect(problemOf({ ...DEFINITION, fields: [{ ...field, kind: 'SIGNATURE' }] }).reason).toBe('CRM_DELIVERY_TEMPLATE_FIELD_KIND');
        expect(problemOf({ ...DEFINITION, fields: [{ ...field, labelBg: '' }] }).field).toBe('fields.0.labelBg');
        expect(problemOf({ ...DEFINITION, fields: [{ ...DEFINITION.fields[1], maxLength: 10 }] }).field).toBe('fields.0.maxLength');
        expect(problemOf({ ...DEFINITION, fields: [{ ...DEFINITION.fields[3], choices: [] }] }).reason).toBe('CRM_DELIVERY_TEMPLATE_FIELD_CHOICES');
        expect(problemOf({ ...DEFINITION, fields: [{ ...field, choices: DEFINITION.fields[3].choices }] }).field).toBe('fields.0.choices');
        const many = Array.from({ length: DELIVERY_FIELDS_MAX + 1 }, (_, i) => ({ ...field, key: `f${i}` }));
        expect(problemOf({ ...DEFINITION, fields: many }).reason).toBe('CRM_DELIVERY_TEMPLATE_FIELDS');
        const { showLot: _dropped, ...noLot } = DEFINITION;
        expect(problemOf(noLot).field).toBe('showLot');
        expect(problemOf({ ...DEFINITION, closingLineEn: 'x'.repeat(301) }).field).toBe('closingLineEn');
    });

    it('hashes the same definition the same way whatever order its members came in', () => {
        const reordered = parseTemplateDefinition({
            showLot: false,
            showWarehouse: true,
            closingLineBg: DEFINITION.closingLineBg,
            closingLineEn: DEFINITION.closingLineEn,
            fields: DEFINITION.fields.map((f) => Object.fromEntries(Object.entries(f).reverse())),
        });
        expect(reordered.ok && canonicalDefinition(reordered.value)).toBe(canonicalDefinition(definition()));
        expect(fieldsFromStored(storedFields(definition()))).toEqual(definition().fields);
    });
});

describe('the values filled into a template', () => {
    const fields = definition().fields;

    it('keeps what was filled and leaves an empty optional field out', () => {
        const parsed = parseFieldValues(fields, { carrier: '  Speedy\n Express ', pallets: 2, unloaded_on: '', condition: 'damaged' });
        expect(parsed).toEqual({ ok: true, value: { carrier: 'Speedy Express', pallets: '2', condition: 'damaged' } });
        if (!parsed.ok) return;
        const stored = canonicalFieldValues(fields, parsed.value);
        expect(fieldValuesFromStored(stored)).toEqual(parsed.value);
    });

    it('refuses an unknown field, a missing required one and a value of the wrong kind', () => {
        const refusal = (values: unknown) => {
            const parsed = parseFieldValues(fields, values);
            return parsed.ok ? null : [parsed.problem.reason, parsed.problem.field];
        };
        const base = { carrier: 'Speedy', condition: 'intact' };
        expect(refusal({ ...base, driver: 'Ivan' })).toEqual(['CRM_DELIVERY_FIELD_UNKNOWN', 'fieldValues.driver']);
        expect(refusal({ condition: 'intact' })).toEqual(['CRM_DELIVERY_FIELD_REQUIRED', 'fieldValues.carrier']);
        expect(refusal({ ...base, carrier: 'x'.repeat(41) })).toEqual(['CRM_DELIVERY_FIELD_INVALID', 'fieldValues.carrier']);
        expect(refusal({ ...base, pallets: 'two' })).toEqual(['CRM_DELIVERY_FIELD_INVALID', 'fieldValues.pallets']);
        expect(refusal({ ...base, unloaded_on: '2027-02-30' })).toEqual(['CRM_DELIVERY_FIELD_INVALID', 'fieldValues.unloaded_on']);
        expect(refusal({ ...base, condition: 'lost' })).toEqual(['CRM_DELIVERY_FIELD_INVALID', 'fieldValues.condition']);
        expect(refusal({ ...base, carrier: 7 })).toEqual(['CRM_DELIVERY_FIELD_INVALID', 'fieldValues.carrier']);
        expect(refusal(['Speedy'])).toEqual(['CRM_DELIVERY_FIELD_VALUES', 'fieldValues']);
    });
});

describe('a delivery note’s content', () => {
    it('dates a delivery by its day in Bulgaria, summer and winter, never by its UTC day (НАП)', () => {
        // 01:30 in Sofia, in winter (UTC+2) and in summer (UTC+3), is the day before in UTC.
        expect(deliveryDayOf(new Date('2026-11-04T23:30:00Z'))).toBe('2026-11-05');
        expect(deliveryDayOf(new Date('2026-07-14T22:30:00Z'))).toBe('2026-07-15');
        // A delivery in the day is the same day either way.
        expect(deliveryDayOf(new Date('2026-11-04T10:00:00Z'))).toBe('2026-11-04');
        expect(deliveryDayOf(new Date('2026-11-04T21:59:59Z'))).toBe('2026-11-04');
    });

    it('hashes the same whatever order its lines came in', () => {
        const a = content();
        const b = content({ lines: [...a.lines].reverse() });
        expect(canonicalDeliveryNoteContent(b)).toBe(canonicalDeliveryNoteContent(a));
        expect(canonicalDeliveryNoteContent(content({ deliveredOn: '2026-12-19' }))).not.toBe(canonicalDeliveryNoteContent(a));
        expect(deliveryNoteRef(5)).toBe('DN-0005');
    });
});

describe('the delivery note document', () => {
    it('prints what was delivered, where and by which template, and no price', () => {
        const model = buildDeliveryNoteDocumentModel(input());
        expect(model.title).toBe('DELIVERY NOTE');
        expect(model.draftBanner).toBeNull();
        expect(model.reference).toBe('DN-0005');
        expect(model.deliveryDate).toBe(`Delivery date: ${formatDay('2026-12-18', 'en')}`);
        expect(model.orderLines).toEqual(['Order: SO-0012', 'Customer reference: PO-77', 'Shop: Shop 3', 'Warehouse reference: WH-DEL-0042']);
        expect(model.deliverTo.address).toBe('ул. Витоша 1, София');
        expect(model.rows.map((r) => [r.position, r.description, r.warehouse, r.lot])).toEqual([
            ['1', 'Desk', 'SOF-1', undefined],
            ['2', 'Office chair', 'SOF-1', undefined],
        ]);
        expect(model.columns.map((c) => c.key)).toEqual(expect.arrayContaining(['quantity', 'unit', 'warehouse']));
        expect(model.columns.map((c) => c.key)).not.toContain('lot');
        expect(model.details).toEqual(['Carrier: Speedy', 'Pallets: 2', 'Condition: Intact']);
        expect(model.closingLine).toBe('Goods received in the quantities shown.');
        expect(model.template).toBe('Template Standard, version 2');
        const words = JSON.stringify(model).toLowerCase();
        for (const priceWord of ['price', 'total', 'eur', 'discount', 'vat %']) expect(words).not.toContain(priceWord);
    });

    it('titles a preview a draft, unnumbered', () => {
        const draft = buildDeliveryNoteDocumentModel(input({ content: content({ noteNumber: null }) }));
        expect(draft.title).toBe('DRAFT DELIVERY NOTE');
        expect(draft.reference).toBe('Not numbered');
        expect(draft.watermark).toBe('DRAFT');
        expect(buildDeliveryNoteDocumentModel(input({ draft: true })).draftBanner).toBe('DRAFT — a preview, not issued and not numbered.');
    });

    it('prints the template’s Bulgarian labels and choice words in Bulgarian', () => {
        const model = buildDeliveryNoteDocumentModel(input({ content: content({ locale: 'bg' }) }));
        expect(model.title).toBe('СТОКОВА РАЗПИСКА');
        expect(model.details).toContain('Състояние: Без забележки');
        expect(model.closingLine).toBe('Стоката е получена в посочените количества.');
    });

    it('refuses a layout this build does not know', () => {
        const c = { ...content(), layout: 'crm-delivery-note/9' } as unknown as DeliveryNoteContent;
        expect(() => buildDeliveryNoteDocumentModel(input({ content: c }))).toThrow(
            expect.objectContaining({ details: expect.objectContaining({ reason: 'CRM_DELIVERY_NOTE_LAYOUT_UNKNOWN' }) }),
        );
    });

    it('renders the same bytes for the same note, and other bytes for another', async () => {
        const a = await renderDeliveryNoteDocument(input());
        const b = await renderDeliveryNoteDocument(input());
        expect(a.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        expect(Buffer.compare(a, b)).toBe(0);
        const other = await renderDeliveryNoteDocument(input({ content: content({ deliveredOn: '2026-12-19' }) }));
        expect(Buffer.compare(a, other)).not.toBe(0);
    });

    it('carries the digest, the signature boxes and the not-an-invoice line, with Cyrillic', async () => {
        const i = input();
        const text = await textOf(await renderDeliveryNoteDocument(i));
        expect(text).toContain('DN-0005');
        expect(text).toContain(i.contentHash);
        expect(text).toContain('Handed over by');
        expect(text).toContain('Received by');
        expect(text).toContain('This document is not an invoice.');
        expect(text).toContain('Пример Трейд ООД');
        expect(text).not.toContain('DRAFT');
    });

    it('lays a template out over a made-up delivery for its preview', async () => {
        const sample = sampleDeliveryNoteContent(content().template, 'bg', '2026-12-18', null);
        expect(sample.noteNumber).toBeNull();
        expect(Object.keys(sample.values)).toEqual(expect.arrayContaining(['carrier', 'condition']));
        const text = await textOf(await renderDeliveryNoteDocument({ ...input({ content: sample }), draft: true }));
        expect(text).toContain('ЧЕРНОВА');
    });
});

describe('a stored delivery note in a list', () => {
    const row: DeliveryNoteRow = {
        id: 'note-1',
        noteNumber: 7,
        orderId: 'order-1',
        movementId: 'movement-1',
        templateId: 'template-1',
        templateVersionId: 'version-2',
        locale: 'BG',
        deliveredAt: new Date('2026-12-18T09:30:00Z'),
        contentHash: 'a'.repeat(64),
        sha256: 'b'.repeat(64),
        sizeBytes: 2048,
        issuedByUserId: 'user-1',
        issuedAt: new Date('2026-12-18T10:00:00Z'),
        template: { templateLabel: 'Standard' },
        templateVersion: { versionNumber: 2 },
    };

    it('names the note by its reference, the template by its name and version, and the language in lower case', () => {
        expect(toDeliveryNoteView(row)).toEqual({
            id: 'note-1',
            noteNumber: 7,
            noteReference: 'DN-0007',
            orderId: 'order-1',
            movementId: 'movement-1',
            templateId: 'template-1',
            templateLabel: 'Standard',
            templateVersionId: 'version-2',
            templateVersionNumber: 2,
            locale: 'bg',
            deliveredAt: row.deliveredAt,
            contentHash: row.contentHash,
            sha256: row.sha256,
            sizeBytes: 2048,
            issuedByUserId: 'user-1',
            issuedAt: row.issuedAt,
        });
    });

    it('never selects the address or the field values: they are on the document', () => {
        expect(Object.keys(deliveryNoteSelect)).not.toContain('deliverToAddress');
        expect(Object.keys(deliveryNoteSelect)).not.toContain('deliveryFieldValues');
    });
});
