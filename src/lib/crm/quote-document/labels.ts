/**
 * The words a quote document prints, in English and Bulgarian (Inflect
 * Business P06.3a). They belong to the template (`crm-quote/1`): a change
 * that alters what a stored offer says is a new template version, never an
 * edit here, because a stored document is re-rendered by nobody and its
 * file's hash is what a customer was given.
 */
import type { QuoteDocumentLocale } from './format';

export interface QuoteDocumentLabels {
    title: string;
    draftTitle: string;
    draftBanner: string;
    draftWatermark: string;
    reference: (ref: string, revision: number) => string;
    issueDate: string;
    validUntil: string;
    seller: string;
    buyer: string;
    companyNumber: string;
    vatNumber: string;
    email: string;
    phone: string;
    contactPerson: string;
    billingAddress: string;
    columns: {
        position: string;
        description: string;
        quantity: string;
        unit: string;
        unitPrice: string;
        discount: string;
        vat: string;
        net: string;
        gross: string;
    };
    vatBucket: (rate: string, net: string, tax: string) => string;
    netTotal: string;
    vatTotal: string;
    grossTotal: string;
    priceBasisNet: string;
    priceBasisGross: string;
    validity: (day: string) => string;
    rounding: (rule: string) => string;
    notAnInvoice: string;
    digest: (hash: string) => string;
    page: (page: number, total: number) => string;
}

export const QUOTE_DOCUMENT_LABELS: Record<QuoteDocumentLocale, QuoteDocumentLabels> = {
    en: {
        title: 'OFFER',
        draftTitle: 'DRAFT OFFER',
        draftBanner: 'DRAFT — not approved, not an offer.',
        draftWatermark: 'DRAFT',
        reference: (ref, revision) => `${ref}, revision ${revision}`,
        issueDate: 'Issue date',
        validUntil: 'Valid until',
        seller: 'Seller',
        buyer: 'Buyer',
        companyNumber: 'Company no.',
        vatNumber: 'VAT no.',
        email: 'Email',
        phone: 'Phone',
        contactPerson: 'Contact person',
        billingAddress: 'Billing address',
        columns: {
            position: '#',
            description: 'Description',
            quantity: 'Qty',
            unit: 'Unit',
            unitPrice: 'Unit price',
            discount: 'Discount',
            vat: 'VAT',
            net: 'Net',
            gross: 'Gross',
        },
        vatBucket: (rate, net, tax) => `VAT ${rate} on ${net}: ${tax}`,
        netTotal: 'Total excluding VAT',
        vatTotal: 'VAT',
        grossTotal: 'Total including VAT',
        priceBasisNet: 'Unit prices are stated excluding VAT.',
        priceBasisGross: 'Unit prices are stated including VAT.',
        validity: (day) => `This offer stands until ${day} inclusive.`,
        rounding: (rule) => `Each line is rounded once to the currency's smallest unit, half up (${rule}).`,
        notAnInvoice: 'This document is not an invoice.',
        digest: (hash) => `Content digest ${hash}`,
        page: (page, total) => `Page ${page} of ${total}`,
    },
    bg: {
        title: 'ОФЕРТА',
        draftTitle: 'ЧЕРНОВА НА ОФЕРТА',
        draftBanner: 'ЧЕРНОВА — неодобрена, не е оферта.',
        draftWatermark: 'ЧЕРНОВА',
        reference: (ref, revision) => `${ref}, ревизия ${revision}`,
        issueDate: 'Дата на издаване',
        validUntil: 'Валидна до',
        seller: 'Продавач',
        buyer: 'Купувач',
        companyNumber: 'ЕИК / рег. №',
        vatNumber: 'ДДС №',
        email: 'Имейл',
        phone: 'Телефон',
        contactPerson: 'Лице за контакт',
        billingAddress: 'Адрес за фактуриране',
        columns: {
            position: '№',
            description: 'Описание',
            quantity: 'Кол.',
            unit: 'Мярка',
            unitPrice: 'Ед. цена',
            discount: 'Отстъпка',
            vat: 'ДДС',
            net: 'Без ДДС',
            gross: 'С ДДС',
        },
        vatBucket: (rate, net, tax) => `ДДС ${rate} върху ${net}: ${tax}`,
        netTotal: 'Общо без ДДС',
        vatTotal: 'ДДС',
        grossTotal: 'Общо с ДДС',
        priceBasisNet: 'Единичните цени са без ДДС.',
        priceBasisGross: 'Единичните цени са с включен ДДС.',
        validity: (day) => `Офертата е валидна до ${day} включително.`,
        rounding: (rule) => `Всеки ред се закръглява веднъж до най-малката единица на валутата, половината нагоре (${rule}).`,
        notAnInvoice: 'Този документ не е фактура.',
        digest: (hash) => `Контролна сума ${hash}`,
        page: (page, total) => `Страница ${page} от ${total}`,
    },
};
