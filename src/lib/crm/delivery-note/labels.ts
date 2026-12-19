/**
 * The words a delivery note prints, in English and Bulgarian (Inflect
 * Business P10.3). They belong to the layout (`crm-delivery-note/1`): a
 * change that alters what a stored note says is a new layout, never an edit
 * here, because a stored note is re-rendered by nobody and its file's hash is
 * what the warehouse handed over. A template adds only its own field labels
 * and closing line.
 */
import type { DeliveryNoteLocale } from './content';

export interface DeliveryNoteLabels {
    title: string;
    draftTitle: string;
    draftBanner: string;
    draftWatermark: string;
    unnumbered: string;
    deliveryDate: string;
    order: string;
    customerReference: string;
    shopReference: string;
    deliveryReference: string;
    seller: string;
    buyer: string;
    deliverTo: string;
    companyNumber: string;
    vatNumber: string;
    columns: {
        position: string;
        description: string;
        quantity: string;
        unit: string;
        warehouse: string;
        lot: string;
    };
    details: string;
    handedOverBy: string;
    receivedBy: string;
    signatureHint: string;
    notAnInvoice: string;
    template: (label: string, version: number) => string;
    digest: (hash: string) => string;
    page: (page: number, total: number) => string;
}

export const DELIVERY_NOTE_LABELS: Record<DeliveryNoteLocale, DeliveryNoteLabels> = {
    en: {
        title: 'DELIVERY NOTE',
        draftTitle: 'DRAFT DELIVERY NOTE',
        draftBanner: 'DRAFT — a preview, not issued and not numbered.',
        draftWatermark: 'DRAFT',
        unnumbered: 'Not numbered',
        deliveryDate: 'Delivery date',
        order: 'Order',
        customerReference: 'Customer reference',
        shopReference: 'Shop',
        deliveryReference: 'Warehouse reference',
        seller: 'Supplier',
        buyer: 'Customer',
        deliverTo: 'Delivered to',
        companyNumber: 'Company no.',
        vatNumber: 'VAT no.',
        columns: {
            position: '#',
            description: 'Description',
            quantity: 'Qty',
            unit: 'Unit',
            warehouse: 'Warehouse',
            lot: 'Lot',
        },
        details: 'Details',
        handedOverBy: 'Handed over by',
        receivedBy: 'Received by',
        signatureHint: 'Name, signature, date',
        notAnInvoice: 'This document is not an invoice.',
        template: (label, version) => `Template ${label}, version ${version}`,
        digest: (hash) => `Content digest ${hash}`,
        page: (page, total) => `Page ${page} of ${total}`,
    },
    bg: {
        title: 'СТОКОВА РАЗПИСКА',
        draftTitle: 'ЧЕРНОВА НА СТОКОВА РАЗПИСКА',
        draftBanner: 'ЧЕРНОВА — преглед, не е издадена и няма номер.',
        draftWatermark: 'ЧЕРНОВА',
        unnumbered: 'Без номер',
        deliveryDate: 'Дата на доставка',
        order: 'Поръчка',
        customerReference: 'Референция на клиента',
        shopReference: 'Обект',
        deliveryReference: 'Референция на склада',
        seller: 'Доставчик',
        buyer: 'Получател',
        deliverTo: 'Адрес на доставка',
        companyNumber: 'ЕИК / рег. №',
        vatNumber: 'ДДС №',
        columns: {
            position: '№',
            description: 'Описание',
            quantity: 'Кол.',
            unit: 'Мярка',
            warehouse: 'Склад',
            lot: 'Партида',
        },
        details: 'Допълнително',
        handedOverBy: 'Предал',
        receivedBy: 'Приел',
        signatureHint: 'Име, подпис, дата',
        notAnInvoice: 'Този документ не е фактура.',
        template: (label, version) => `Шаблон ${label}, версия ${version}`,
        digest: (hash) => `Контролна сума ${hash}`,
        page: (page, total) => `Страница ${page} от ${total}`,
    },
};
