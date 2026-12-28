/**
 * What a delivery note prints for the parts a note may or may not have: the
 * columns its template shows, the references its order carries, the fields as
 * filled in either language, and a note of more than one page.
 */
import { DELIVERY_NOTE_LAYOUT, type DeliveryFieldDefinition } from '@/lib/crm/delivery-note/fields';
import type { DeliveryNoteContent } from '@/lib/crm/delivery-note/content';
import { buildDeliveryNoteDocumentModel, renderDeliveryNoteDocument } from '@/lib/crm/delivery-note/render';
import { CONTENT_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { readPdf } from '../../helpers/read-pdf';

const condition: DeliveryFieldDefinition = {
    key: 'condition',
    kind: 'CHOICE',
    required: false,
    labelEn: 'Condition',
    labelBg: 'Състояние',
    choices: [{ value: 'intact', labelEn: 'Intact', labelBg: 'Без забележки' }],
};

function content(over: Partial<DeliveryNoteContent> = {}, template: Partial<DeliveryNoteContent['template']> = {}): DeliveryNoteContent {
    return {
        layout: DELIVERY_NOTE_LAYOUT,
        locale: 'en',
        noteNumber: 5,
        orderNumber: 12,
        customerReference: null,
        shopReference: null,
        deliveryReference: null,
        deliveredOn: '2026-12-18',
        seller: { name: 'Synthetic Supplier Ltd', details: [] },
        buyer: { name: 'Synthetic Buyer Ltd', details: [] },
        deliverToAddress: '1 Example Street',
        lines: [
            { position: 1, description: 'Desk', quantity: '4', unit: 'pcs', warehouseCode: 'SOF-1', lotCode: null },
            { position: 2, description: 'Chair', quantity: '6', unit: 'pcs', warehouseCode: 'SOF-2', lotCode: 'L-7' },
        ],
        template: {
            templateLabel: 'Standard',
            versionNumber: 1,
            definitionHash: 'd'.repeat(64),
            fields: [condition],
            closingLineEn: null,
            closingLineBg: null,
            showWarehouse: false,
            showLot: false,
            ...template,
        },
        values: {},
        ...over,
    };
}

const document = (c: DeliveryNoteContent) => ({
    content: c,
    contentHash: 'a'.repeat(64),
    issuedAt: new Date('2026-12-18T10:00:00.000Z'),
    draft: false,
});
const model = (c: DeliveryNoteContent) => buildDeliveryNoteDocumentModel(document(c));

describe('the lines', () => {
    it.each([
        [false, false, []],
        [true, false, ['warehouse']],
        [false, true, ['lot']],
        [true, true, ['warehouse', 'lot']],
    ])('show warehouse %s and lot %s as the template says, across the page width', (showWarehouse, showLot, extra) => {
        const m = model(content({}, { showWarehouse, showLot }));
        expect(m.columns.map((c) => c.key)).toEqual(['position', 'description', 'quantity', 'unit', ...extra]);
        expect(m.columns.reduce((sum, c) => sum + c.width, 0)).toBeCloseTo(CONTENT_WIDTH);
        expect(m.rows.map((r) => r.warehouse)).toEqual(showWarehouse ? ['SOF-1', 'SOF-2'] : [undefined, undefined]);
        // A line with no lot leaves its cell empty.
        expect(m.rows.map((r) => r.lot)).toEqual(showLot ? ['', 'L-7'] : [undefined, undefined]);
    });
});

describe('the references', () => {
    it('print only the order’s own number when the order carries no other', () => {
        expect(model(content()).orderLines).toHaveLength(1);
    });

    it('print each one the order carries', () => {
        const m = model(content({ customerReference: 'PO-77', shopReference: 'Shop 3', deliveryReference: 'WH-42' }));
        expect(m.orderLines.slice(1)).toEqual(['Customer reference: PO-77', 'Shop: Shop 3', 'Warehouse reference: WH-42']);
    });

    it('name a party’s numbers, and print its address as it is', () => {
        const details: DeliveryNoteContent['seller']['details'] = [
            { kind: 'COMPANY_NUMBER', value: '123456789' },
            { kind: 'VAT_NUMBER', value: 'BG123456789' },
            { kind: 'ADDRESS', value: '2 Example Street' },
        ];
        expect(model(content({ seller: { name: 'Synthetic Supplier Ltd', details } })).seller.details).toEqual([
            'Company no.: 123456789',
            'VAT no.: BG123456789',
            '2 Example Street',
        ]);
    });
});

describe('the template’s fields and closing line', () => {
    it('print no heading when nothing was filled, and no closing line when there is none', () => {
        expect(model(content())).toMatchObject({ detailsHeading: null, details: [], closingLine: null });
    });

    it('print a choice in the note’s language, and a value no longer offered as it was stored', () => {
        expect(model(content({ values: { condition: 'intact' } })).details).toEqual(['Condition: Intact']);
        expect(model(content({ locale: 'bg', values: { condition: 'intact' } }, { closingLineBg: 'Край.', closingLineEn: 'End.' }))).toMatchObject({
            details: ['Състояние: Без забележки'],
            closingLine: 'Край.',
        });
        expect(model(content({ values: { condition: 'wet' } })).details).toEqual(['Condition: wet']);
        const withoutChoices = { ...condition, choices: undefined };
        expect(model(content({ values: { condition: 'wet' } }, { fields: [withoutChoices] })).details).toEqual(['Condition: wet']);
    });
});

it('refuses a layout this build does not know rather than printing it in another', () => {
    const unknown = { ...content(), layout: 'crm-delivery-note/9' } as unknown as DeliveryNoteContent;
    expect(() => model(unknown)).toThrow(
        expect.objectContaining({
            details: expect.objectContaining({ reason: 'CRM_DELIVERY_NOTE_LAYOUT_UNKNOWN', layout: 'crm-delivery-note/9' }),
        }),
    );
});

it('goes on to a new page, and still ends with the signatures and that it is no invoice', async () => {
    const lines = Array.from({ length: 90 }, (_, i) => ({
        position: i + 1,
        description: `Item ${i + 1}`,
        quantity: '1',
        unit: 'pcs',
        warehouseCode: 'SOF-1',
        lotCode: null,
    }));
    const { text, pages } = await rendered(content({ lines }));
    expect(pages).toBeGreaterThan(1);
    expect(text).toContain('Item 90');
    expect(text).toContain(`Page ${pages} of ${pages}`);
    expect(text.indexOf('Received by')).toBeGreaterThan(text.indexOf('Item 90'));
    expect(text).toContain('This document is not an invoice.');
});

it('names its seller and nothing of ours, in the file as on the page (#6859)', async () => {
    const { info, text } = await readPdf(await renderDeliveryNoteDocument(document(content())));
    expect(info).toMatchObject({ Author: content().seller.name });
    expect(info).not.toHaveProperty('Creator');
    expect(`${JSON.stringify(info)} ${text}`).not.toMatch(/inflect|islestone/i);
});

it('moves what no longer fits under the lines to the next page, whole', async () => {
    // Every length of table up to two pages: whatever is pushed over, nothing is lost.
    const closingLineEn = 'Goods received in the quantities shown.';
    for (let n = 24; n <= 40; n += 1) {
        const lines = Array.from({ length: n }, (_, i) => ({
            position: i + 1,
            description: `Item ${i + 1}`,
            quantity: '1',
            unit: 'pcs',
            warehouseCode: 'SOF-1',
            lotCode: null,
        }));
        const { text } = await rendered(content({ lines, values: { condition: 'intact' } }, { closingLineEn }));
        for (const part of [`Item ${n}`, 'Condition: Intact', closingLineEn, 'Handed over by', 'Received by', 'This document is not an invoice.']) {
            expect(text).toContain(part);
        }
    }
});

async function rendered(c: DeliveryNoteContent): Promise<{ text: string; pages: number }> {
    const bytes = await renderDeliveryNoteDocument(document(c));
    const parsed = await readPdf(bytes, { max: 10 });
    const text = parsed.text.replace(/[\s\u00A0]+/g, ' ');
    return { text, pages: (text.match(/Page \d+ of \d+/g) ?? []).length };
}
