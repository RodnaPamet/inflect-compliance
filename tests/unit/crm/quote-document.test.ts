/**
 * A CRM quote revision's PDF (Inflect Business P06.3a): the words and figures
 * it prints in each language, that a never-approved revision renders as a
 * draft, that an unknown template is refused, and that the same revision
 * renders the same bytes (the property a stored offer's hash rests on).
 */
import { priceQuote } from '@/lib/crm/quote-pricing';
import { CRM_QUOTE_TEMPLATE_VERSION, revisionContentHash, type QuoteContentInput } from '@/lib/crm/quote-content';
import {
    formatDay,
    formatDocumentAmount,
    formatPercent,
    formatUnitPrice,
    NBSP,
} from '@/lib/crm/quote-document/format';
import { buildQuoteDocumentModel, renderQuoteDocument, type QuoteDocumentInput } from '@/lib/crm/quote-document/render';
import { readPdf } from '../../helpers/read-pdf';

function content(overrides: Partial<QuoteContentInput> = {}): QuoteContentInput {
    const priced = priceQuote(
        [
            { quantity: '1', unitPrice: '3000', discountBp: 0, taxRateBp: 2000, listUnitPrice: '3000' },
            { quantity: '2', unitPrice: '500.00', discountBp: 0, taxRateBp: 2000, listUnitPrice: null },
        ],
        'EUR',
        'NET',
    );
    if (!priced.ok) throw new Error(priced.reason);
    const q = priced.quote;
    return {
        tenantId: 'tenant-1',
        quoteId: 'quote-1',
        quoteNumber: 7,
        revisionNumber: 2,
        currency: 'EUR',
        priceBasis: 'NET',
        roundingRule: q.roundingRule,
        templateVersion: CRM_QUOTE_TEMPLATE_VERSION,
        validUntil: '2027-01-31',
        buyer: {
            accountId: 'acc-1',
            name: 'Пример Трейд ООД',
            identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '123456789', verified: true }],
            contactPersonId: null,
            contactName: 'Мария Иванова',
            billingAddress: 'ул. Витоша 1, София',
        },
        seller: {
            legalName: 'Синтетичен Продавач ЕООД',
            address: 'бул. Тест 10, Пловдив',
            companyNumber: '987654321',
            vatNumber: 'BG987654321',
            contactEmail: null,
            contactPhone: null,
        },
        lines: [
            { position: 1, productId: 'prod-1', lineLabel: 'Годишен абонамент', unitLabel: 'бр.', quantity: '1', unitPrice: '3000', listUnitPrice: '3000', discountBp: 0, taxRateBp: 2000, netMinor: q.lines[0].netMinor, taxMinor: q.lines[0].taxMinor, grossMinor: q.lines[0].grossMinor },
            { position: 2, productId: null, lineLabel: 'Onboarding workshop', unitLabel: 'day', quantity: '2', unitPrice: '500.00', listUnitPrice: null, discountBp: 0, taxRateBp: 2000, netMinor: q.lines[1].netMinor, taxMinor: q.lines[1].taxMinor, grossMinor: q.lines[1].grossMinor },
        ],
        netMinor: q.netMinor,
        taxMinor: q.taxMinor,
        grossMinor: q.grossMinor,
        maxDiscountBp: q.maxDiscountBp,
        taxBreakdown: q.taxBreakdown,
        ...overrides,
    };
}

function input(overrides: Partial<QuoteDocumentInput> = {}): QuoteDocumentInput {
    const c = content();
    return {
        content: c,
        contentHash: revisionContentHash(c),
        issuedAt: new Date('2026-12-14T09:30:00.000Z'),
        locale: 'en',
        draft: false,
        ...overrides,
    };
}

/** The PDF's text with every run of whitespace (no-break space included) as one space. */
async function textOf(bytes: Buffer): Promise<string> {
    const parsed = await readPdf(bytes, { max: 10 });
    return parsed.text.replace(/[\s\u00A0]+/g, ' ');
}

describe('quote document formats', () => {
    it('writes money digit by digit in each locale', () => {
        expect(formatDocumentAmount(480000, 'EUR', 'en')).toBe('4,800.00 EUR');
        expect(formatDocumentAmount(480000, 'EUR', 'bg')).toBe(`4${NBSP}800,00 EUR`);
        expect(formatDocumentAmount(5, 'EUR', 'en')).toBe('0.05 EUR');
        expect(formatDocumentAmount(123456789, 'JPY', 'en')).toBe('123,456,789 JPY');
        expect(formatDocumentAmount(-150, 'EUR', 'bg')).toBe('-1,50 EUR');
    });

    it('pads a unit price to the currency, never shortening it', () => {
        expect(formatUnitPrice('3000', 'EUR', 'en')).toBe('3,000.00');
        expect(formatUnitPrice('0.125', 'EUR', 'bg')).toBe('0,125');
    });

    it('writes percentages and days', () => {
        expect(formatPercent(2000, 'en')).toBe('20%');
        expect(formatPercent(1250, 'bg')).toBe('12,5%');
        expect(formatPercent(725, 'en')).toBe('7.25%');
        expect(formatDay('2027-01-31', 'en')).toBe('31 January 2027');
        expect(formatDay('2027-01-31', 'bg')).toBe('31.01.2027 г.');
    });
});

describe('quote document model', () => {
    it('prints the offer as offered, with the €4,800 gross total', () => {
        const m = buildQuoteDocumentModel(input());
        expect(m.title).toBe('OFFER');
        expect(m.draftBanner).toBeNull();
        expect(m.reference).toBe('Q-0007, revision 2');
        expect(m.issueDate).toBe('Issue date: 14 December 2026');
        expect(m.validUntil).toBe('Valid until: 31 January 2027');
        expect(m.totals).toEqual([
            { label: 'Total excluding VAT', amount: '4,000.00 EUR', strong: false },
            { label: 'VAT', amount: '800.00 EUR', strong: false },
            { label: 'Total including VAT', amount: '4,800.00 EUR', strong: true },
        ]);
        expect(m.taxBuckets).toEqual(['VAT 20% on 4,000.00 EUR: 800.00 EUR']);
        expect(m.buyer.details).toContain('Company no. (BG): 123456789');
        expect(m.notAnInvoice).toBe('This document is not an invoice.');
        expect(m.digest).toBe(`Content digest ${input().contentHash}`);
    });

    it('prints Bulgarian with its own separators and words', () => {
        const m = buildQuoteDocumentModel(input({ locale: 'bg' }));
        expect(m.title).toBe('ОФЕРТА');
        expect(m.reference).toBe('Q-0007, ревизия 2');
        expect(m.totals[2]).toEqual({ label: 'Общо с ДДС', amount: `4${NBSP}800,00 EUR`, strong: true });
        expect(m.validUntil).toBe('Валидна до: 31.01.2027 г.');
        expect(m.notAnInvoice).toBe('Този документ не е фактура.');
        expect(m.rows[0]).toMatchObject({ description: 'Годишен абонамент', unitPrice: `3${NBSP}000,00`, vat: '20%' });
    });

    it('titles a never-approved revision a draft', () => {
        const m = buildQuoteDocumentModel(input({ draft: true, locale: 'bg' }));
        expect(m.title).toBe('ЧЕРНОВА НА ОФЕРТА');
        expect(m.draftBanner).toBe('ЧЕРНОВА — неодобрена, не е оферта.');
        expect(m.watermark).toBe('ЧЕРНОВА');
    });

    it('refuses a template this build does not know', () => {
        expect(() => buildQuoteDocumentModel(input({ content: content({ templateVersion: 'crm-quote/2' }) })))
            .toThrow(expect.objectContaining({ details: expect.objectContaining({ reason: 'CRM_QUOTE_TEMPLATE_UNKNOWN' }) }));
    });
});

describe('quote document PDF', () => {
    it('renders the same bytes for the same revision', async () => {
        const a = await renderQuoteDocument(input());
        const b = await renderQuoteDocument(input());
        expect(a.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        expect(Buffer.compare(a, b)).toBe(0);
        const other = await renderQuoteDocument(input({ locale: 'bg' }));
        expect(Buffer.compare(a, other)).not.toBe(0);
    });

    it('names its seller and nothing of ours, in the file as on the page (#6859)', async () => {
        const bytes = await renderQuoteDocument(input());
        const { info, text } = await readPdf(bytes);
        expect(info).toMatchObject({ Author: input().content.seller.legalName });
        expect(info).not.toHaveProperty('Creator');
        expect(`${JSON.stringify(info)} ${text} ${bytes.toString('latin1')}`).not.toMatch(/inflect|islestone/i);
    });

    it('carries the totals, the digest and the not-an-invoice line in English', async () => {
        const text = await textOf(await renderQuoteDocument(input()));
        expect(text).toContain('4,800.00 EUR');
        expect(text).toContain('Q-0007, revision 2');
        expect(text).toContain(input().contentHash);
        expect(text).toContain('This document is not an invoice.');
        expect(text).toContain('Page 1 of 1');
        expect(text).not.toContain('DRAFT');
    });

    it('carries Cyrillic text in Bulgarian', async () => {
        const text = await textOf(await renderQuoteDocument(input({ locale: 'bg' })));
        expect(text).toContain('ОФЕРТА');
        expect(text).toContain('Пример Трейд ООД');
        expect(text).toContain('4 800,00 EUR');
        expect(text).toContain('Този документ не е фактура.');
    });

    it('marks a draft on the page', async () => {
        const text = await textOf(await renderQuoteDocument(input({ draft: true })));
        expect(text).toContain('DRAFT — not approved, not an offer.');
    });

    it('runs onto further pages and numbers them', async () => {
        const many = Array.from({ length: 60 }, (_, i) => ({
            quantity: '1', unitPrice: '10', discountBp: 0, taxRateBp: 2000, listUnitPrice: null,
        }));
        const priced = priceQuote(many, 'EUR', 'NET');
        if (!priced.ok) throw new Error(priced.reason);
        const q = priced.quote;
        const c = content({
            lines: q.lines.map((l, i) => ({
                position: i + 1, productId: null, lineLabel: `Line ${i + 1}`, unitLabel: 'pc',
                quantity: l.quantity, unitPrice: l.unitPrice, listUnitPrice: null, discountBp: 0, taxRateBp: 2000,
                netMinor: l.netMinor, taxMinor: l.taxMinor, grossMinor: l.grossMinor,
            })),
            netMinor: q.netMinor, taxMinor: q.taxMinor, grossMinor: q.grossMinor, taxBreakdown: q.taxBreakdown,
        });
        const text = await textOf(await renderQuoteDocument(input({ content: c, contentHash: revisionContentHash(c) })));
        expect(text).toMatch(/Page 2 of [23]\b/);
        expect(text).not.toContain('Page 4 of');
        expect(text).toContain('Line 60');
        expect(text).toContain('720.00 EUR');
    });
});
