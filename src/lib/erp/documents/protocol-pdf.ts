/**
 * A self-charge protocol (ЗДДС чл. 117) as a PDF, in Bulgarian or English,
 * from its frozen content: its number and day, the book that charges itself
 * the tax, what was bought and from whom, the tax point, the base in euro,
 * the rate, the ground and the tax.
 */
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import { CONTENT_WIDTH } from '@/lib/pdf/pdfKitFactory';
import type { ErpProtocolContent, ErpProtocolGround } from '../protocols';
import { printedAmount, printedDay, printedDecimal, printedPercent, type DocumentLocale } from './format';
import { renderTwoPartyPdf, type TwoPartyDocument } from './two-party-pdf';

const WORDS = {
    bg: {
        title: 'ПРОТОКОЛ', act: 'по чл. 117, ал. 1 от ЗДДС', issued: 'Дата на издаване', taxPoint: 'Дата на данъчното събитие', bill: 'По фактура',
        buyer: 'ПОЛУЧАТЕЛ (начислява данъка)', supplier: 'ДОСТАВЧИК', company: 'ЕИК', vat: 'ДДС №', country: 'Държава',
        columns: { label: 'Стока или услуга', rate: 'ДДС', base: 'Данъчна основа', vat: 'Начислен ДДС' },
        base: 'Данъчна основа', tax: 'Начислен ДДС', ground: 'Основание за начисляване', converted: 'Преизчислено в евро',
        grounds: {
            SERVICE_FROM_EU: 'чл. 82, ал. 2, т. 3 във връзка с чл. 21, ал. 2 от ЗДДС (услуга от доставчик в ЕС)',
            SERVICE_FROM_OUTSIDE_EU: 'чл. 82, ал. 2, т. 3 във връзка с чл. 21, ал. 2 от ЗДДС (услуга от доставчик извън ЕС)',
            GOODS_FROM_EU: 'чл. 84 от ЗДДС (вътреобщностно придобиване)',
        },
        void: 'АНУЛИРАН', digest: 'Контролна сума', page: (p: number, n: number) => `стр. ${p} от ${n}`,
    },
    en: {
        title: 'PROTOCOL', act: 'under Art. 117(1) of the Bulgarian VAT Act', issued: 'Issue date', taxPoint: 'Tax point', bill: 'About invoice',
        buyer: 'CUSTOMER (charges the tax)', supplier: 'SUPPLIER', company: 'Company No.', vat: 'VAT No.', country: 'Country',
        columns: { label: 'Goods or services', rate: 'VAT', base: 'Taxable amount', vat: 'VAT charged' },
        base: 'Taxable amount', tax: 'VAT charged', ground: 'Ground for charging the tax', converted: 'Converted to euro',
        grounds: {
            SERVICE_FROM_EU: 'Art. 82(2)(3) with Art. 21(2) of the VAT Act (service from a supplier in the EU)',
            SERVICE_FROM_OUTSIDE_EU: 'Art. 82(2)(3) with Art. 21(2) of the VAT Act (service from a supplier outside the EU)',
            GOODS_FROM_EU: 'Art. 84 of the VAT Act (intra-Community acquisition)',
        },
        void: 'CANCELLED', digest: 'Checksum', page: (p: number, n: number) => `page ${p} of ${n}`,
    },
} as const satisfies Record<DocumentLocale, { grounds: Record<ErpProtocolGround, string> } & Record<string, unknown>>;

export interface ProtocolPdfInput {
    readonly content: ErpProtocolContent;
    readonly contentHash: string;
    readonly issuedAt: Date;
    readonly voided: boolean;
    /** Made in a rehearsal workspace: marked at both ends of every page. */
    readonly rehearsal: boolean;
    readonly locale: DocumentLocale;
}

/** The words and figures of the PDF. Pure. */
export function protocolPdfModel(input: ProtocolPdfInput): TwoPartyDocument {
    const { content: c, locale } = input;
    const w = WORDS[locale];
    const amount = (minor: number) => printedAmount(minor, c.currency, locale);
    const kept = (v: string | null): v is string => v !== null;
    const { bill } = c;
    return {
        title: w.title, number: `№ ${c.documentNumber}`,
        facts: [w.act, `${w.issued}: ${printedDay(c.protocolDay, locale)}`, `${w.taxPoint}: ${printedDay(c.taxPointDay, locale)}`, `${w.bill}: ${bill.number}, ${printedDay(bill.day, locale)}`],
        stamp: input.voided ? w.void : null, testMark: input.rehearsal ? REHEARSAL_MARK : null,
        supplier: { heading: w.supplier, name: c.supplier.legalName, details: [c.supplier.vatNumber ? `${w.vat}: ${c.supplier.vatNumber}` : null, `${w.country}: ${c.supplier.countryCode}`].filter(kept) },
        buyer: { heading: w.buyer, name: c.book.entityLabel, details: [`${w.company}: ${c.book.taxpayerId}`, c.book.vatNumber ? `${w.vat}: ${c.book.vatNumber}` : null].filter(kept) },
        columns: [
            { key: 'label', header: w.columns.label, width: CONTENT_WIDTH - 240 }, { key: 'rate', header: w.columns.rate, width: 50, align: 'right' },
            { key: 'base', header: w.columns.base, width: 95, align: 'right' }, { key: 'vat', header: w.columns.vat, width: 95, align: 'right' },
        ],
        rows: [{ label: c.supplyLabel, rate: printedPercent(c.chargedRateBp, locale), base: amount(c.baseMinor), vat: amount(c.vatMinor) }],
        rates: [],
        totals: [{ label: w.base, amount: amount(c.baseMinor), strong: false }, { label: w.tax, amount: amount(c.vatMinor), strong: true }],
        notes: [
            `${w.ground}: ${w.grounds[c.groundCode]}`,
            ...(bill.eurRate && bill.eurRateDay
                ? [`${w.converted}: ${printedAmount(bill.netMinor, bill.currency, locale)}, 1 EUR = ${printedDecimal(bill.eurRate, locale)} ${bill.currency} (${printedDay(bill.eurRateDay, locale)})`]
                : []),
        ],
        digest: `${w.digest}: ${input.contentHash}`, pageOf: w.page,
    };
}

export function renderProtocolPdf(input: ProtocolPdfInput): Promise<Buffer> {
    return renderTwoPartyPdf(protocolPdfModel(input), input.issuedAt);
}
