/**
 * What an invoice, a note and a protocol print, in both languages: every
 * point ЗДДС чл. 114 ал. 1 lists, read from the words the PDF is drawn from.
 */
import { protocolPdfModel } from '@/lib/erp/documents/protocol-pdf';
import { renderSalesPdf, salesPdfModel, type SalesPdfInput } from '@/lib/erp/documents/sales-pdf';
import { printedAmount, printedDecimal, printedIban, printedPercent } from '@/lib/erp/documents/format';
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import { saftAddressLine } from '@/lib/erp/saft/profile-rules';
import { cancellationPdfModel, renderCancellationPdf } from '@/lib/erp/documents/cancellation-pdf';
import { cancellationProtocolEnded, protocolOptional } from '@/lib/erp/cancellation';
import { renderSalesDocument, type SalesContent } from '@/lib/erp/sales';

const NBSP = '\u00A0';
const content: SalesContent = {
    kind: 'INVOICE', advance: false, documentNumber: '0000000002', relatesToNumber: null, noteReason: null, taxPointDay: '2027-01-29', issueDay: '2027-01-31', dueDay: '2027-02-14',
    currency: 'EUR', vatRegistered: true, paymentChannel: 'BANK_TRANSFER',
    seller: { entityLabel: 'Примерна фирма ООД', taxpayerId: '200000613', vatNumber: 'BG200000613', address: 'ул. Примерна 1, 1000 София', iban: 'BG80BNBG96611020345678' },
    buyer: { customerNumber: 1, legalName: 'Клиент ООД', partyKind: 'COMPANY', countryCode: 'BG', vatNumber: 'BG987654321', companyNumber: '987654321', address: 'бул. Друг 2, 4000 Пловдив' },
    lines: [
        { label: 'Консултация', netMinor: 1234500, vatRateBp: 2000, quantity: '164.6', unit: 'час', unitPrice: '75' },
        { label: 'Наем', netMinor: 45000, vatRateBp: 0, quantity: '1', unit: 'бр.', unitPrice: '500', discountBp: 1000, ground: 'EXEMPT_45' },
    ],
};
const input = (over: Partial<SalesContent> = {}, more: Partial<SalesPdfInput> = {}): SalesPdfInput => ({
    content: { ...content, ...over }, issuedAt: new Date('2027-01-31T10:00:00Z'), contentHash: 'a'.repeat(64), voided: false, locale: 'bg', rehearsal: false, ...more,
});

it('an invoice prints everything the Act lists', () => {
    const m = salesPdfModel(input());
    expect([m.title, m.number]).toEqual(['ФАКТУРА', '№ 0000000002']);
    expect(m.facts).toEqual([`Дата на издаване: 31.01.2027${NBSP}г.`, `Дата на данъчното събитие: 29.01.2027${NBSP}г.`, `Срок за плащане: 14.02.2027${NBSP}г.`]);
    expect(m.supplier).toMatchObject({ name: 'Примерна фирма ООД', details: ['ЕИК: 200000613', 'ДДС №: BG200000613', 'Адрес: ул. Примерна 1, 1000 София'] });
    expect(m.buyer.details).toEqual(['ЕИК: 987654321', 'ДДС №: BG987654321', 'Адрес: бул. Друг 2, 4000 Пловдив']);
    expect(m.rows[0]).toMatchObject({ label: 'Консултация', quantity: '164,6', unit: 'час', unitPrice: '75,00', rate: '20%', net: `12${NBSP}345,00${NBSP}EUR` });
    expect(m.rows[1]).toMatchObject({ discount: '10%', rate: '-' });
    expect(m.totals.map((t) => t.amount)).toEqual([`12${NBSP}795,00${NBSP}EUR`, `2${NBSP}469,00${NBSP}EUR`, `15${NBSP}264,00${NBSP}EUR`]);
    expect(m.notes[0]).toBe('Основание за неначисляване на ДДС (ред 2): Освободена доставка, чл. 45 от ЗДДС');
    expect(m.notes.at(-1)).toContain('BG80');
    expect([m.stamp, m.digest]).toEqual([null, `Контролна сума: ${'a'.repeat(64)}`]);
});

it('a note names its invoice and its reason, and a voided document says so', () => {
    const m = salesPdfModel(input({ kind: 'CREDIT_NOTE', relatesToNumber: '0000000001', noteReason: 'DISCOUNT', dueDay: null }, { voided: true, locale: 'en' }));
    expect(m.title).toBe('CREDIT NOTE');
    expect(m.facts.slice(0, 2)).toEqual(['Relates to invoice No. 0000000001', 'Reason: discount']);
    expect(m.stamp).toBe('CANCELLED');
    expect(m.notes.some((n) => n.includes('IBAN'))).toBe(false);
});

it('a sale in another currency says its tax base, its VAT and its rate in euro', () => {
    const m = salesPdfModel(input({ currency: 'USD', eurRate: '1.1', eurRateDay: '2027-01-28', eurRateSource: 'ECB' }));
    expect(m.totals.at(-1)?.amount).toBe(`15${NBSP}264,00${NBSP}USD`);
    expect(m.rates.slice(2)).toEqual([
        `Преизчислено в евро: 1 EUR = 1,1 USD (28.01.2027${NBSP}г., по ЕЦБ)`,
        `Данъчна основа при 20%: 11${NBSP}222,73${NBSP}EUR, ДДС 2${NBSP}244,55${NBSP}EUR`,
        `Данъчна основа, за която не се начислява ДДС: 409,09${NBSP}EUR`,
    ]);
    expect(salesPdfModel(input()).rates).toHaveLength(2);
});

it.each([
    ['SERVICE_TO_EU', 'обратно начисляване, чл. 21, ал. 2 от ЗДДС'],
    ['NOT_REGISTERED', 'чл. 113, ал. 9 от ЗДДС'],
] as const)('a document whose tax is not the supplier\'s to state, %s, prints no rate and no tax (ЗДДС чл. 114 ал. 4, чл. 113 ал. 9)', (ground, words) => {
    const line = { label: 'Услуга', netMinor: 90000, vatRateBp: 0, quantity: '10', unit: 'час', unitPrice: '90', ground };
    const m = salesPdfModel(input({ lines: [line], currency: 'USD', eurRate: '1.1', eurRateDay: '2027-01-28' }));
    expect(m.rows[0].rate).toBe('-');
    expect(m.totals.map((t) => t.label)).toEqual(['Данъчна основа', 'Обща сума']);
    expect([...m.rates, m.rows[0].rate].join(' ')).not.toMatch(/\d%/);
    expect(m.rates.at(-1)).toBe(`Данъчна основа, за която не се начислява ДДС: 818,18${NBSP}EUR`);
    expect(m.notes[0]).toContain(words);
});

it('a service outside the EU prints no rate and says that the tax is nothing', () => {
    const line = { label: 'Услуга', netMinor: 90000, vatRateBp: 0, quantity: '10', unit: 'час', unitPrice: '90', ground: 'SERVICE_OUTSIDE_EU' as const };
    const m = salesPdfModel(input({ lines: [line] }));
    expect(m.rows[0].rate).toBe('-');
    expect(m.totals[1]).toMatchObject({ label: 'ДДС', amount: `0,00${NBSP}EUR` });
});

it.each([
    ['2027-01-05', false],
    ['2027-01-06', true],
])('a service outside the EU issued on %s says reverse charge: %s', (issueDay, says) => {
    const line = { label: 'Услуга', netMinor: 90000, vatRateBp: 0, quantity: '10', unit: 'час', unitPrice: '90', ground: 'SERVICE_OUTSIDE_EU' as const };
    const printed = input({ lines: [line], taxPointDay: '2027-01-04', issueDay });
    const texts = [salesPdfModel(printed).notes.join(' '), renderSalesDocument(printed.content, 2)];
    expect(texts.map((text) => text.includes('чл. 21, ал. 2 от ЗДДС'))).toEqual([true, true]);
    expect(texts.map((text) => text.includes('обратно начисляване'))).toEqual([says, says]);
});

it('from 1 July 2028 a credit note names the account too', () => {
    const note = { kind: 'CREDIT_NOTE', relatesToNumber: '0000000001', noteReason: 'DISCOUNT', dueDay: null } as const;
    expect(salesPdfModel(input({ ...note, issueDay: '2028-07-01' })).notes.some((n) => n.includes('IBAN'))).toBe(true);
    expect(salesPdfModel(input({ ...note, issueDay: '2028-06-30' })).notes.some((n) => n.includes('IBAN'))).toBe(false);
});

it('a document of the first layout prints without what it never stated', () => {
    const plain = content.lines.map(({ label, netMinor, vatRateBp }) => ({ label, netMinor, vatRateBp }));
    const m = salesPdfModel(input({ advance: true, lines: plain, seller: { entityLabel: 'A', taxpayerId: '1', vatNumber: null }, buyer: { ...content.buyer, countryCode: 'DE', address: undefined } }));
    expect(m.columns.map((c) => c.key)).toEqual(['no', 'label', 'rate', 'net']);
    expect(m.facts[0]).toBe('Авансово плащане');
    expect(m.buyer.details[0]).toContain('Регистрационен №');
});

it('the same document gives the same bytes', async () => {
    const [a, b] = [await renderSalesPdf(input()), await renderSalesPdf(input())];
    expect(a.equals(b)).toBe(true);
});

it('a protocol prints its ground, the bill and how the base became euro', () => {
    const m = protocolPdfModel({
        content: {
            documentNumber: '0000000002', taxPointDay: '2027-01-31', protocolDay: '2027-02-05', groundCode: 'SERVICE_FROM_OUTSIDE_EU', chargedRateBp: 2000,
            supplier: { legalName: 'Cloud Inc', countryCode: 'US', vatNumber: null }, book: content.seller,
            bill: { number: 'US-1', day: '2027-01-31', currency: 'USD', netMinor: 10834, eurRate: '1.0834', eurRateDay: '2027-01-29' },
            supplyLabel: 'Облачни услуги', baseMinor: 10000, vatMinor: 2000, currency: 'EUR',
        },
        contentHash: 'b'.repeat(64), issuedAt: new Date(), voided: false, locale: 'bg', rehearsal: true,
    });
    expect(m.title).toBe('ПРОТОКОЛ');
    expect(m.testMark).toBe(REHEARSAL_MARK);
    expect(m.facts[0]).toBe('по чл. 117, ал. 1 от ЗДДС');
    expect(m.rows[0]).toMatchObject({ label: 'Облачни услуги', rate: '20%', base: `100,00${NBSP}EUR`, vat: `20,00${NBSP}EUR` });
    expect(m.notes[0]).toContain('чл. 82, ал. 2, т. 3');
    expect(m.notes[1]).toBe(`Преизчислено в евро: 108,34${NBSP}USD, 1 EUR = 1,0834 USD (29.01.2027${NBSP}г.)`);
});

it('an invoice made in a rehearsal prints that it is not a real document, and any other does not', async () => {
    expect([salesPdfModel(input()).testMark, salesPdfModel(input({}, { rehearsal: true })).testMark]).toEqual([null, REHEARSAL_MARK]);
    const [real, marked] = await Promise.all([renderSalesPdf(input()), renderSalesPdf(input({}, { rehearsal: true }))]);
    expect(Buffer.from(marked).equals(Buffer.from(real))).toBe(false);
});

it('figures are written digit by digit', () => {
    expect([printedDecimal('1234567.5', 'en', 2), printedDecimal('-0.005', 'bg'), printedDecimal('x', 'en')]).toEqual(['1,234,567.50', '-0,005', 'x']);
    expect([printedAmount(-5, 'EUR', 'en'), printedPercent(1250, 'bg'), printedPercent(900, 'en')]).toEqual([`-0.05${NBSP}EUR`, '12,5%', '9%']);
    expect(printedIban('BG80BNBG96611020345678').split(NBSP)).toEqual(['BG80', 'BNBG', '9661', '1020', '3456', '78']);
    const place = { street: 'ул. Първа', number: '5', detail: 'ап. 2', building: null, city: 'София', postalCode: '1000', region: null };
    expect([saftAddressLine({ ...place, country: 'BG' }), saftAddressLine({ ...place, country: 'DE' })]).toEqual(['ул. Първа 5, ап. 2, 1000 София', 'ул. Първа 5, ап. 2, 1000 София, DE']);
});

it('a cancellation protocol says what чл. 116 ал. 4 asks: the ground, both documents with their days, and room for both signatures', async () => {
    const replacement: SalesContent = { ...content, documentNumber: '0000000003', issueDay: '2027-02-02' };
    const given = { cancelled: content, replacement, voidCode: 'ISSUED_IN_ERROR', protocolDay: '2027-02-03', contentHash: 'b'.repeat(64), rehearsal: false, locale: 'bg' } as const;
    const m = cancellationPdfModel(given);
    expect([m.title, m.number]).toEqual(['ПРОТОКОЛ ЗА АНУЛИРАНЕ', 'Фактура № 0000000002']);
    expect(m.facts).toEqual(['по чл. 116, ал. 4 от ЗДДС', `Дата на съставяне: 03.02.2027${NBSP}г.`]);
    expect(m.rows).toMatchObject([
        { what: 'Анулиран', document: 'Фактура № 0000000002', day: `31.01.2027${NBSP}г.` },
        { what: 'Издаден вместо него', document: 'Фактура № 0000000003', day: `02.02.2027${NBSP}г.` },
    ]);
    expect(m.notes[0]).toBe('Основание за анулирането: документът е издаден погрешно');
    expect(m.notes.filter((n) => n.includes('подпис'))).toHaveLength(2);
    expect([m.supplier.details[0], m.buyer.details[0]]).toEqual(['ЕИК: 200000613', 'ЕИК: 987654321']);
    const alone = cancellationPdfModel({ ...given, replacement: null, locale: 'en' });
    expect(alone.rows).toHaveLength(1);
    expect(alone.notes).toContain('No new document was issued in place of the cancelled one.');
    expect((await renderCancellationPdf(given)).equals(await renderCancellationPdf(given))).toBe(true);
});

it('the protocol ends on 30 June 2028, and a replacement of the same day makes it optional', () => {
    expect([cancellationProtocolEnded('2028-06-30'), cancellationProtocolEnded('2028-07-01')]).toEqual([false, true]);
    expect([protocolOptional('2027-01-31', '2027-01-31'), protocolOptional('2027-01-31', '2027-02-01'), protocolOptional('2027-01-31', null)]).toEqual([true, false, false]);
});
