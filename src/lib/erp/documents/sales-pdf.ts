/**
 * An issued invoice or note as a PDF, in Bulgarian or English, built only
 * from the document's frozen content. It says what ЗДДС чл. 114 ал. 1 lists:
 * the name of the document, its number and day, both parties with address and
 * numbers, quantity, kind and unit price, the tax point, the rate or the
 * ground for charging no tax, the tax and the total.
 *
 * The PDF is a reading of the document, not the record: the record is the
 * frozen content and its hash, which every page prints.
 */
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import type { TableColumn } from '@/lib/pdf/types';
import { CONTENT_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { groundTextOn } from '../ground-text';
import { ibanRequired, isDetailed, priceSale, saleInEuro, type ErpVatGround, type PricedSale } from '../pricing';
import type { SalesContent } from '../sales';
import { printedAmount, printedDay, printedDecimal, printedIban, printedPercent, type DocumentLocale } from './format';
import { renderTwoPartyPdf, type PrintedParty, type TwoPartyDocument } from './two-party-pdf';

const WORDS = {
    bg: {
        title: { INVOICE: 'ФАКТУРА', DEBIT_NOTE: 'ДЕБИТНО ИЗВЕСТИЕ', CREDIT_NOTE: 'КРЕДИТНО ИЗВЕСТИЕ' },
        advance: 'Авансово плащане', relates: 'Към фактура №', issued: 'Дата на издаване', taxPoint: 'Дата на данъчното събитие', paidOn: 'Дата на плащането',
        due: 'Срок за плащане', reason: 'Основание',
        reasons: { PRICE_CHANGE: 'промяна на цената', RETURN: 'връщане', DISCOUNT: 'отстъпка', CANCELLATION: 'разваляне на доставката', ERROR_CORRECTION: 'поправка на грешка' },
        supplier: 'ДОСТАВЧИК', buyer: 'ПОЛУЧАТЕЛ', company: 'ЕИК', companyAbroad: 'Регистрационен №', vat: 'ДДС №', address: 'Адрес',
        columns: { label: 'Стока или услуга', quantity: 'Количество', unit: 'Мярка', unitPrice: 'Ед. цена без ДДС', discount: 'Отстъпка', rate: 'ДДС', net: 'Стойност без ДДС' },
        rate: (rate: string, net: string, vat: string) => `Данъчна основа при ${rate}: ${net}, ДДС ${vat}`,
        untaxed: (net: string) => `Данъчна основа, за която не се начислява ДДС: ${net}`,
        net: 'Данъчна основа', tax: 'ДДС', total: 'Обща сума', noVat: 'Основание за неначисляване на ДДС', line: 'ред', pay: 'Плащане по банков път', payTo: 'Банкова сметка (IBAN)',
        inEuro: 'Преизчислено в евро', ratePublished: 'по ЕЦБ', void: 'АНУЛИРАНА', digest: 'Контролна сума', page: (p: number, n: number) => `стр. ${p} от ${n}`,
    },
    en: {
        title: { INVOICE: 'INVOICE', DEBIT_NOTE: 'DEBIT NOTE', CREDIT_NOTE: 'CREDIT NOTE' },
        advance: 'Advance payment', relates: 'Relates to invoice No.', issued: 'Issue date', taxPoint: 'Tax point', paidOn: 'Payment date',
        due: 'Payment due', reason: 'Reason',
        reasons: { PRICE_CHANGE: 'change of price', RETURN: 'return', DISCOUNT: 'discount', CANCELLATION: 'cancelled supply', ERROR_CORRECTION: 'correction of an error' },
        supplier: 'SUPPLIER', buyer: 'CUSTOMER', company: 'Company No.', companyAbroad: 'Company No.', vat: 'VAT No.', address: 'Address',
        columns: { label: 'Goods or services', quantity: 'Quantity', unit: 'Unit', unitPrice: 'Unit price excl. VAT', discount: 'Discount', rate: 'VAT', net: 'Amount excl. VAT' },
        rate: (rate: string, net: string, vat: string) => `Taxable amount at ${rate}: ${net}, VAT ${vat}`,
        untaxed: (net: string) => `Taxable amount on which no VAT is charged: ${net}`,
        net: 'Taxable amount', tax: 'VAT', total: 'Total', noVat: 'Ground for charging no VAT', line: 'line', pay: 'Payment by bank transfer', payTo: 'Bank account (IBAN)',
        inEuro: 'Converted to euro', ratePublished: 'published by the ECB', void: 'CANCELLED', digest: 'Checksum', page: (p: number, n: number) => `page ${p} of ${n}`,
    },
} as const;

export interface SalesPdfInput {
    readonly content: SalesContent;
    readonly issuedAt: Date;
    readonly contentHash: string;
    readonly voided: boolean;
    /** Made in a rehearsal workspace: marked at both ends of every page. */
    readonly rehearsal: boolean;
    readonly locale: DocumentLocale;
}

function columnsOf(input: SalesPdfInput, discounted: boolean): TableColumn[] {
    const { columns: c } = WORDS[input.locale];
    const full = isDetailed(input.content.lines);
    const narrow: TableColumn[] = [
        ...(full
            ? [
                { key: 'quantity', header: c.quantity, width: 60, align: 'right' as const },
                { key: 'unit', header: c.unit, width: 40 },
                { key: 'unitPrice', header: c.unitPrice, width: 66, align: 'right' as const },
            ]
            : []),
        ...(discounted ? [{ key: 'discount', header: c.discount, width: 48, align: 'right' as const }] : []),
        { key: 'rate', header: c.rate, width: 36, align: 'right' },
        { key: 'net', header: c.net, width: 84, align: 'right' },
    ];
    const used = narrow.reduce((sum, col) => sum + col.width, 22);
    return [{ key: 'no', header: '№', width: 22, align: 'right' }, { key: 'label', header: c.label, width: CONTENT_WIDTH - used }, ...narrow];
}

function groundNotes(input: SalesPdfInput): string[] {
    const w = WORDS[input.locale];
    const byGround = new Map<ErpVatGround, number[]>();
    input.content.lines.forEach((l, i) => {
        if (l.ground) byGround.set(l.ground, [...(byGround.get(l.ground) ?? []), i + 1]);
    });
    return [...byGround].map(([ground, rows]) => {
        const which = byGround.size > 1 || rows.length < input.content.lines.length ? ` (${w.line} ${rows.join(', ')})` : '';
        return `${w.noVat}${which}: ${groundTextOn(ground, input.content.issueDay)[input.locale]}`;
    });
}

/**
 * Where the customer owes the tax, an invoice states neither the rate nor the
 * tax (ЗДДС чл. 114 ал. 4), and a supplier who is not registered may not state
 * it (чл. 113 ал. 9). No other ground is a rate of 0% either, so none prints one.
 */
const STATES_NO_TAX: ReadonlySet<ErpVatGround> = new Set<ErpVatGround>(['SERVICE_TO_EU', 'NOT_REGISTERED']);

/** The tax base and the tax per rate, then the base on which no tax is charged. */
function baseRows(input: SalesPdfInput, money: (minor: number) => string, price: (lines: SalesContent['lines']) => PricedSale): string[] {
    const w = WORDS[input.locale];
    const untaxed = input.content.lines.filter((l) => l.ground);
    return [
        ...price(input.content.lines.filter((l) => !l.ground)).byRate.map((r) => w.rate(printedPercent(r.vatRateBp, input.locale), money(r.netMinor), money(r.vatMinor))),
        ...(untaxed.length > 0 ? [w.untaxed(money(price(untaxed).netMinor))] : []),
    ];
}

/** A document in another currency also says its tax base and its VAT in euro, per rate, and the rate with its day. */
function euroRows(input: SalesPdfInput): string[] {
    const { content: c, locale } = input;
    const { eurRate } = c;
    if (!eurRate || !c.eurRateDay) return [];
    const w = WORDS[locale];
    const euro = (minor: number) => printedAmount(minor, 'EUR', locale);
    const day = [printedDay(c.eurRateDay, locale), c.eurRateSource === 'ECB' ? w.ratePublished : null].filter(Boolean).join(', ');
    return [
        `${w.inEuro}: 1 EUR = ${printedDecimal(eurRate, locale)} ${c.currency} (${day})`,
        ...baseRows(input, euro, (lines) => saleInEuro(lines, eurRate)),
    ];
}

/** The words and figures of the PDF. Pure. */
export function salesPdfModel(input: SalesPdfInput): TwoPartyDocument {
    const { content: c, locale } = input;
    const w = WORDS[locale];
    const priced = priceSale(c.lines);
    const amount = (minor: number) => printedAmount(minor, c.currency, locale);
    const discounted = c.lines.some((l) => l.discountBp);
    const party = (heading: string, name: string, numbers: readonly (string | null)[], address: string | undefined): PrintedParty => ({
        heading, name, details: [...numbers, address ? `${w.address}: ${address}` : null].filter((v): v is string => v !== null),
    });
    const reason = c.noteReason as keyof (typeof w)['reasons'] | null;
    return {
        title: w.title[c.kind], number: `№ ${c.documentNumber ?? '-'}`,
        facts: [
            c.advance ? w.advance : null,
            c.relatesToNumber ? `${w.relates} ${c.relatesToNumber}` : null,
            reason ? `${w.reason}: ${w.reasons[reason] ?? reason}` : null,
            `${w.issued}: ${printedDay(c.issueDay, locale)}`,
            `${c.advance ? w.paidOn : w.taxPoint}: ${printedDay(c.taxPointDay, locale)}`,
            c.dueDay ? `${w.due}: ${printedDay(c.dueDay, locale)}` : null,
        ].filter((v): v is string => v !== null),
        stamp: input.voided ? w.void : null, testMark: input.rehearsal ? REHEARSAL_MARK : null,
        supplier: party(w.supplier, c.seller.entityLabel, [`${w.company}: ${c.seller.taxpayerId}`, c.seller.vatNumber ? `${w.vat}: ${c.seller.vatNumber}` : null], c.seller.address),
        buyer: party(
            w.buyer, c.buyer.legalName,
            [
                c.buyer.companyNumber ? `${c.buyer.countryCode === 'BG' ? w.company : w.companyAbroad}: ${c.buyer.companyNumber}` : null,
                c.buyer.vatNumber ? `${w.vat}: ${c.buyer.vatNumber}` : null,
            ],
            c.buyer.address,
        ),
        columns: columnsOf(input, discounted),
        rows: c.lines.map((l, i) => ({
            no: String(i + 1), label: l.label, quantity: printedDecimal(l.quantity ?? '', locale), unit: l.unit ?? '', unitPrice: printedDecimal(l.unitPrice ?? '', locale, 2),
            discount: l.discountBp ? printedPercent(l.discountBp, locale) : '', rate: l.ground ? '-' : printedPercent(l.vatRateBp, locale), net: amount(l.netMinor),
        })),
        rates: [
            ...baseRows(input, amount, priceSale),
            ...euroRows(input),
        ],
        totals: [
            { label: w.net, amount: amount(priced.netMinor), strong: false },
            ...(c.lines.every((l) => l.ground && STATES_NO_TAX.has(l.ground)) ? [] : [{ label: w.tax, amount: amount(priced.vatMinor), strong: false }]),
            { label: w.total, amount: amount(priced.grossMinor), strong: true },
        ],
        notes: [
            ...groundNotes(input),
            ...(c.paymentChannel === 'BANK_TRANSFER' ? [w.pay] : []),
            ...(c.seller.iban && (c.kind !== 'CREDIT_NOTE' || ibanRequired(c.issueDay)) ? [`${w.payTo}: ${printedIban(c.seller.iban)}`] : []),
        ],
        digest: `${w.digest}: ${input.contentHash}`, pageOf: w.page,
    };
}

export function renderSalesPdf(input: SalesPdfInput): Promise<Buffer> {
    return renderTwoPartyPdf(salesPdfModel(input), input.issuedAt);
}
