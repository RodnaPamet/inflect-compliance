/**
 * The cancellation protocol of a voided invoice or note as a PDF (ЗДДС
 * чл. 116 ал. 4): the ground, the cancelled document's number and day, the
 * number and day of the one issued in its place, and room for both sides to
 * sign. One text, printed once for each side.
 */
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import { CONTENT_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { priceSale } from '../pricing';
import type { ERP_VOID_CODES, SalesContent } from '../sales';
import { printedAmount, printedDay, type DocumentLocale } from './format';
import { renderTwoPartyPdf, type PrintedParty, type TwoPartyDocument } from './two-party-pdf';

type VoidCode = (typeof ERP_VOID_CODES)[number];

interface Words {
    readonly title: string;
    readonly act: string;
    readonly issued: string;
    readonly supplier: string;
    readonly buyer: string;
    readonly company: string;
    readonly companyAbroad: string;
    readonly vat: string;
    readonly address: string;
    readonly columns: { readonly what: string; readonly document: string; readonly day: string; readonly net: string; readonly tax: string; readonly total: string };
    readonly cancelled: string;
    readonly replacement: string;
    readonly kinds: Readonly<Record<SalesContent['kind'], string>>;
    readonly ground: string;
    readonly grounds: Readonly<Record<VoidCode, string>>;
    readonly none: string;
    readonly copies: string;
    readonly signSupplier: string;
    readonly signBuyer: string;
    readonly digest: string;
    readonly page: (p: number, n: number) => string;
}

const LINE = '______________________________';
const WORDS: Readonly<Record<DocumentLocale, Words>> = {
    bg: {
        title: 'ПРОТОКОЛ ЗА АНУЛИРАНЕ', act: 'по чл. 116, ал. 4 от ЗДДС', issued: 'Дата на съставяне',
        supplier: 'ДОСТАВЧИК', buyer: 'ПОЛУЧАТЕЛ', company: 'ЕИК', companyAbroad: 'Регистрационен №', vat: 'ДДС №', address: 'Адрес',
        columns: { what: '', document: 'Документ', day: 'Дата', net: 'Данъчна основа', tax: 'ДДС', total: 'Обща сума' },
        cancelled: 'Анулиран', replacement: 'Издаден вместо него',
        kinds: { INVOICE: 'Фактура', DEBIT_NOTE: 'Дебитно известие', CREDIT_NOTE: 'Кредитно известие' },
        ground: 'Основание за анулирането',
        grounds: { ISSUED_IN_ERROR: 'документът е издаден погрешно', DUPLICATE: 'документът е издаден два пъти', NOT_DELIVERED: 'доставката не е осъществена' },
        none: 'Вместо анулирания документ не е издаден нов.',
        copies: 'Протоколът се съставя за всяка от страните и се съхранява от двете.',
        signSupplier: 'За доставчика (име и подпис)', signBuyer: 'За получателя (име и подпис)',
        digest: 'Контролна сума на анулирания документ', page: (p, n) => `стр. ${p} от ${n}`,
    },
    en: {
        title: 'CANCELLATION PROTOCOL', act: 'under Art. 116(4) of the Bulgarian VAT Act', issued: 'Drawn up on',
        supplier: 'SUPPLIER', buyer: 'CUSTOMER', company: 'Company No.', companyAbroad: 'Company No.', vat: 'VAT No.', address: 'Address',
        columns: { what: '', document: 'Document', day: 'Date', net: 'Taxable amount', tax: 'VAT', total: 'Total' },
        cancelled: 'Cancelled', replacement: 'Issued in its place',
        kinds: { INVOICE: 'Invoice', DEBIT_NOTE: 'Debit note', CREDIT_NOTE: 'Credit note' },
        ground: 'Ground for the cancellation',
        grounds: { ISSUED_IN_ERROR: 'the document was issued by mistake', DUPLICATE: 'the document was issued twice', NOT_DELIVERED: 'the supply did not take place' },
        none: 'No new document was issued in place of the cancelled one.',
        copies: 'The protocol is drawn up for each side, and both keep it.',
        signSupplier: 'For the supplier (name and signature)', signBuyer: 'For the customer (name and signature)',
        digest: 'Checksum of the cancelled document', page: (p, n) => `page ${p} of ${n}`,
    },
};

export interface CancellationPdfInput {
    readonly cancelled: SalesContent;
    readonly replacement: SalesContent | null;
    readonly voidCode: string;
    readonly protocolDay: string;
    /** The cancelled document's own hash. */
    readonly contentHash: string;
    readonly rehearsal: boolean;
    readonly locale: DocumentLocale;
}

/** The words and figures of the PDF. Pure. */
export function cancellationPdfModel(input: CancellationPdfInput): TwoPartyDocument {
    const { cancelled: c, replacement, locale } = input;
    const w = WORDS[locale];
    const kept = (v: string | null): v is string => v !== null;
    const party = (heading: string, name: string, details: readonly (string | null)[]): PrintedParty => ({ heading, name, details: details.filter(kept) });
    const row = (what: string, d: SalesContent) => {
        const sums = priceSale(d.lines);
        const amount = (minor: number) => printedAmount(minor, d.currency, locale);
        return {
            what, document: `${w.kinds[d.kind]} № ${d.documentNumber ?? '-'}`, day: printedDay(d.issueDay, locale),
            net: amount(sums.netMinor), tax: amount(sums.vatMinor), total: amount(sums.grossMinor),
        };
    };
    return {
        title: w.title, number: `${w.kinds[c.kind]} № ${c.documentNumber ?? '-'}`,
        facts: [w.act, `${w.issued}: ${printedDay(input.protocolDay, locale)}`],
        stamp: null, testMark: input.rehearsal ? REHEARSAL_MARK : null,
        supplier: party(w.supplier, c.seller.entityLabel, [
            `${w.company}: ${c.seller.taxpayerId}`, c.seller.vatNumber ? `${w.vat}: ${c.seller.vatNumber}` : null, c.seller.address ? `${w.address}: ${c.seller.address}` : null,
        ]),
        buyer: party(w.buyer, c.buyer.legalName, [
            c.buyer.companyNumber ? `${c.buyer.countryCode === 'BG' ? w.company : w.companyAbroad}: ${c.buyer.companyNumber}` : null,
            c.buyer.vatNumber ? `${w.vat}: ${c.buyer.vatNumber}` : null, c.buyer.address ? `${w.address}: ${c.buyer.address}` : null,
        ]),
        columns: [
            { key: 'what', header: w.columns.what, width: 80 }, { key: 'document', header: w.columns.document, width: CONTENT_WIDTH - 375 },
            { key: 'day', header: w.columns.day, width: 65 }, { key: 'net', header: w.columns.net, width: 80, align: 'right' },
            { key: 'tax', header: w.columns.tax, width: 70, align: 'right' }, { key: 'total', header: w.columns.total, width: 80, align: 'right' },
        ],
        rows: [row(w.cancelled, c), ...(replacement ? [row(w.replacement, replacement)] : [])],
        rates: [], totals: [],
        notes: [
            `${w.ground}: ${w.grounds[input.voidCode as VoidCode] ?? input.voidCode}`,
            ...(replacement ? [] : [w.none]),
            w.copies, ' ', `${w.signSupplier}: ${LINE}`, ' ', `${w.signBuyer}: ${LINE}`,
        ],
        digest: `${w.digest}: ${input.contentHash}`, pageOf: w.page,
    };
}

export function renderCancellationPdf(input: CancellationPdfInput): Promise<Buffer> {
    return renderTwoPartyPdf(cancellationPdfModel(input), new Date(`${input.protocolDay}T00:00:00.000Z`));
}
