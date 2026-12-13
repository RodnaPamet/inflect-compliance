/**
 * The ERP preview's synthetic trial balance (Inflect Business P01.3).
 *
 * Account codes follow the Bulgarian national chart of accounts; the amounts
 * are invented and balance by construction (a test holds debit = credit). No
 * entry is posted, filed or read from anywhere: P01 proves navigation and the
 * module gate, and the ledger arrives with its own phase. No payroll account
 * is shown: payroll needs its own permission (U20).
 */
export type ErpPreviewClass = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';

export interface ErpPreviewLedgerAccount {
    readonly code: string;
    readonly name: { readonly en: string; readonly bg: string };
    readonly accountClass: ErpPreviewClass;
    /** Euro cents, end-of-period balance on the debit side. */
    readonly debitCents: number;
    /** Euro cents, end-of-period balance on the credit side. */
    readonly creditCents: number;
}

export const ERP_PREVIEW_TRIAL_BALANCE: readonly ErpPreviewLedgerAccount[] = [
    { code: '101', name: { en: 'Share capital', bg: 'Основен капитал' }, accountClass: 'EQUITY', debitCents: 0, creditCents: 5_000_000 },
    { code: '117', name: { en: 'Retained earnings', bg: 'Неразпределена печалба' }, accountClass: 'EQUITY', debitCents: 0, creditCents: 1_240_000 },
    { code: '204', name: { en: 'Computer equipment', bg: 'Компютърна техника' }, accountClass: 'ASSET', debitCents: 1_860_000, creditCents: 0 },
    { code: '304', name: { en: 'Goods', bg: 'Стоки' }, accountClass: 'ASSET', debitCents: 2_215_000, creditCents: 0 },
    { code: '401', name: { en: 'Suppliers', bg: 'Доставчици' }, accountClass: 'LIABILITY', debitCents: 0, creditCents: 1_430_000 },
    { code: '411', name: { en: 'Customers', bg: 'Клиенти' }, accountClass: 'ASSET', debitCents: 3_175_000, creditCents: 0 },
    { code: '453', name: { en: 'VAT settlements', bg: 'Разчети за данък върху добавената стойност' }, accountClass: 'LIABILITY', debitCents: 0, creditCents: 612_000 },
    { code: '501', name: { en: 'Cash on hand', bg: 'Каса' }, accountClass: 'ASSET', debitCents: 198_000, creditCents: 0 },
    { code: '503', name: { en: 'Current bank account', bg: 'Разплащателна сметка' }, accountClass: 'ASSET', debitCents: 4_024_000, creditCents: 0 },
    { code: '601', name: { en: 'Materials expense', bg: 'Разходи за материали' }, accountClass: 'EXPENSE', debitCents: 986_000, creditCents: 0 },
    { code: '602', name: { en: 'External services expense', bg: 'Разходи за външни услуги' }, accountClass: 'EXPENSE', debitCents: 742_000, creditCents: 0 },
    { code: '603', name: { en: 'Depreciation expense', bg: 'Разходи за амортизации' }, accountClass: 'EXPENSE', debitCents: 310_000, creditCents: 0 },
    { code: '702', name: { en: 'Revenue from sale of goods', bg: 'Приходи от продажба на стоки' }, accountClass: 'INCOME', debitCents: 0, creditCents: 5_228_000 },
];
