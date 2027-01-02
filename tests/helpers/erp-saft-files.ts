/**
 * Whole SAF-T files put together from synthetic records with the export's own
 * writers, so the writers can be checked against the published schema without
 * a database. Every company here is invented.
 */
import type { SaftAddress, SaftProfile } from '@/lib/erp/saft/profile-rules';
import type { SaftAsset, SaftAssetMovement, SaftInvoice, SaftPartyRecord, SaftPayment, SaftStockMovement, SaftStockPosition, SaftTransaction } from '@/lib/erp/saft/records';
import { closeLedger, openInvoices, openLedger, openPayments, writeAccount, writeInvoice, writeNoInvoices, writeNoParty, writeNoPayments, writeNoTransactions, writeParty, writePayment, writeTransaction } from '@/lib/erp/saft/write-monthly';
import { openAssetMovements, writeAsset, writeAssetMovement, writeNoAssetMovements } from '@/lib/erp/saft/write-annual';
import { openStockMovements, stockTotals, writeMovementTypes, writeStockMovement, writeStockPosition } from '@/lib/erp/saft/write-on-demand';
import { writeHeader, writeNoProduct, writeProduct, writeTaxTable, writeUnits, type SaftHeader, type SaftSelection } from '@/lib/erp/saft/write-shared';
import { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';

export const FILER = '999999995';
export const OWN_ID = `10${FILER}`;
export const SELLER_ID = '10999999988';
export const BUYER_ID = '10999999970';

export const address = (city = 'София'): SaftAddress => ({ street: 'ул. Първа', number: '1', detail: null, building: null, city, postalCode: '1000', region: 'BG-22', country: 'BG' });

export const saftProfile = (over: Partial<SaftProfile> = {}): SaftProfile => ({
    companyName: 'Пример Тест ЕООД', address: address(), contact: { firstName: 'Име', lastName: 'Фамилия', telephone: '+359 2 000 0000', email: 'office@example.test' },
    ibans: ['BG80BNBG96611020345678'], groupPosition: 1, parents: [], accountingBasis: 'A', ...over,
});

const header = (selection: SaftSelection): SaftHeader => ({ createdOn: '2027-02-10', registrationNumber: FILER, vatNumber: `BG${FILER}`, currency: 'EUR', profile: saftProfile(), selection });
const party = (id: string, name: string, accountId: string, closingMinor: number): SaftPartyRecord => ({
    id, accountId, openingMinor: BigInt(0), closingMinor: BigInt(closingMinor),
    structure: { registrationNumber: id.slice(2), name, latin: false, address: address(), vatNumber: `BG${id.slice(2)}`, related: false },
});

const line = (recordId: string, accountId: string, side: 'DEBIT' | 'CREDIT', amountMinor: number, customerId = '0', supplierId = '0') =>
    ({ recordId, accountId, ownCode: accountId, documentRef: null, customerId, supplierId, text: 'Операция', side, amountMinor }) as const;
const transaction = (id: string, day: string, customerId: string, supplierId: string, lines: SaftTransaction['lines']): SaftTransaction =>
    ({ id, documentDay: day, text: 'Операция', enteredDay: day, postedDay: day, customerId, supplierId, lines });

export const SALE: SaftInvoice = {
    register: 'SALES', number: '0000000001', partySide: 'CUSTOMER', partyId: BUYER_ID, partyName: 'Клиент <Тест> & Син ООД', address: address(), accountId: '411', day: '2027-01-10', type: '01', transactionId: '2',
    taxPointDay: '2027-01-10', corrects: null, lines: [{ accountId: '703', productCode: 'P-1', service: true, text: 'Услуга', unit: 'H87', netMinor: 20_000, taxCode: '100211', vatMinor: 4_000 }],
};
export const CREDIT_NOTE: SaftInvoice = {
    ...SALE, number: '0000000002', type: '03', day: '2027-01-12', taxPointDay: '2027-01-12', transactionId: '3', corrects: { number: SALE.number, text: 'Върнато плащане' },
    lines: [{ ...SALE.lines[0], netMinor: -5_000, vatMinor: -1_000 }],
};
export const PURCHASE: SaftInvoice = {
    ...SALE, register: 'PURCHASES', number: '77', partySide: 'SUPPLIER', partyId: SELLER_ID, partyName: 'Доставчик Тест ООД', accountId: '401', transactionId: '1', day: '2027-01-05', taxPointDay: '2027-01-05',
    lines: [{ accountId: '60212', productCode: '0', service: null, text: 'Наем', unit: 'H87', netMinor: 10_000, taxCode: '100331', vatMinor: 2_000 }],
};
export const PAYMENT: SaftPayment = { number: '4', day: '2027-01-20', way: 'BANK', text: 'Плащане', lines: [{ documentRef: SALE.number, accountId: '411', customerId: BUYER_ID, supplierId: '0', incoming: true, amountMinor: 18_000 }] };

const done = (w: SaftXmlWriter): SaftXmlWriter => w.close('AuditFile');
export const bytesOf = (w: SaftXmlWriter): Uint8Array => new TextEncoder().encode(w.take());

export function monthlyFile(): SaftXmlWriter {
    const w = new SaftXmlWriter().begin();
    writeHeader(w, header({ kind: 'MONTHLY', year: 2027, month: 1 }));
    w.open('MasterFilesMonthly').open('GeneralLedgerAccounts');
    const account = (code: string, name: string, accountType: 'Active' | 'Passive' | 'Bifunctional', closing: number) =>
        writeAccount(w, { accountId: code, ownCode: code, name, accountType, openingMinor: BigInt(0), closingMinor: BigInt(closing) });
    account('401', 'Доставчици', 'Bifunctional', -12_000);
    account('411', 'Клиенти', 'Bifunctional', 0);
    account('4531', 'ДДС на покупките', 'Active', 2_000);
    account('4532', 'ДДС на продажбите', 'Passive', -3_000);
    account('503', 'Банка', 'Active', 18_000);
    account('60212', 'Разходи за услуги', 'Active', 10_000);
    account('703', 'Приходи', 'Passive', -15_000);
    w.close('GeneralLedgerAccounts').open('Customers');
    writeParty(w, 'CUSTOMER', party(BUYER_ID, 'Клиент <Тест> & Син ООД', '411', 0));
    w.close('Customers').open('Suppliers');
    writeParty(w, 'SUPPLIER', party(SELLER_ID, 'Доставчик Тест ООД', '401', -12_000));
    w.close('Suppliers');
    writeTaxTable(w, ['100331', '100211']);
    writeUnits(w, [{ code: 'H87', name: 'бройка' }]);
    w.open('Products');
    writeProduct(w, { code: 'P-1', service: true, name: 'Услуга', commodityCode: '00000000', unit: 'H87' });
    writeNoProduct(w, 'H87');
    w.close('Products').close('MasterFilesMonthly');

    const entries = [
        transaction('1', '2027-01-05', '0', SELLER_ID, [line('1', '60212', 'DEBIT', 10_000, '0', SELLER_ID), line('2', '4531', 'DEBIT', 2_000, '0', SELLER_ID), line('3', '401', 'CREDIT', 12_000, '0', SELLER_ID)]),
        transaction('2', '2027-01-10', BUYER_ID, '0', [line('1', '411', 'DEBIT', 24_000, BUYER_ID), line('2', '703', 'CREDIT', 20_000, BUYER_ID), line('3', '4532', 'CREDIT', 4_000, BUYER_ID)]),
        transaction('3', '2027-01-12', BUYER_ID, '0', [line('1', '703', 'DEBIT', 5_000, BUYER_ID), line('2', '4532', 'DEBIT', 1_000, BUYER_ID), line('3', '411', 'CREDIT', 6_000, BUYER_ID)]),
        transaction('4', '2027-01-20', BUYER_ID, '0', [line('1', '503', 'DEBIT', 18_000, BUYER_ID), line('2', '411', 'CREDIT', 18_000, BUYER_ID)]),
    ];
    openLedger(w, { entries: 4, debitMinor: BigInt(60_000), creditMinor: BigInt(60_000) });
    for (const t of entries) writeTransaction(w, t, 2027, 1, 'EUR');
    closeLedger(w);

    w.open('SourceDocumentsMonthly');
    openInvoices(w, 'SalesInvoices', { entries: 2, debitMinor: BigInt(20_000), creditMinor: BigInt(5_000) });
    writeInvoice(w, SALE, 'EUR');
    writeInvoice(w, CREDIT_NOTE, 'EUR');
    w.close('SalesInvoices');
    openPayments(w, { entries: 1, debitMinor: BigInt(18_000), creditMinor: BigInt(0) });
    writePayment(w, PAYMENT, 2027, 1, 'EUR');
    w.close('Payments');
    openInvoices(w, 'PurchaseInvoices', { entries: 1, debitMinor: BigInt(10_000), creditMinor: BigInt(0) });
    writeInvoice(w, PURCHASE, 'EUR');
    w.close('PurchaseInvoices').close('SourceDocumentsMonthly');
    return done(w);
}

export function emptyMonthFile(): SaftXmlWriter {
    const w = new SaftXmlWriter().begin();
    writeHeader(w, header({ kind: 'MONTHLY', year: 2027, month: 1 }));
    w.open('MasterFilesMonthly').open('GeneralLedgerAccounts');
    writeAccount(w, { accountId: '503', ownCode: '503', name: 'Банка', accountType: 'Active', openingMinor: BigInt(100), closingMinor: BigInt(100) });
    writeAccount(w, { accountId: '101', ownCode: '101', name: 'Капитал', accountType: 'Passive', openingMinor: BigInt(-100), closingMinor: BigInt(-100) });
    w.close('GeneralLedgerAccounts').open('Customers');
    writeNoParty(w, 'CUSTOMER');
    w.close('Customers').open('Suppliers');
    writeNoParty(w, 'SUPPLIER');
    w.close('Suppliers');
    writeTaxTable(w, []);
    writeUnits(w, [{ code: 'H87', name: 'бройка' }]);
    w.open('Products');
    writeNoProduct(w, 'H87');
    w.close('Products').close('MasterFilesMonthly');
    writeNoTransactions(w, 2027, 1, 'EUR');
    w.open('SourceDocumentsMonthly');
    writeNoInvoices(w, 'SalesInvoices', 'EUR');
    writeNoPayments(w, 'EUR');
    writeNoInvoices(w, 'PurchaseInvoices', 'EUR');
    w.close('SourceDocumentsMonthly');
    return done(w);
}

const ASSET: SaftAsset = {
    id: 'A-1', accountId: '206', text: 'Автомобил', supplierName: 'Доставчик Тест ООД', supplierId: SELLER_ID, supplierAddress: address(), acquiredDay: '2026-06-15', startedDay: '2026-06-15', notDepreciated: null,
    plans: {
        book: { costBeginMinor: 0, costEndMinor: 1_200_000, lifeMonths: 48, additionMinor: 1_200_000, disposalMinor: 0, bookBeginMinor: 0, chargedMinor: 150_000, impairedMinor: 0, accumulatedMinor: 150_000, bookEndMinor: 1_050_000 },
        tax: { valuationClass: 'Материални', category: '5', depreciableMinor: 1_200_000, accruedBeginMinor: 0, openValueMinor: 0, annualRateBp: 2_500, monthWrittenOff: 0, taxMonthWrittenOff: 0, monthsCharged: 6, chargedMinor: 150_000, accumulatedMinor: 150_000, endValueMinor: 1_050_000 },
    },
};
const LAND: SaftAsset = { ...ASSET, id: 'A-2', accountId: '2011', text: 'Земя', startedDay: null, plans: null, notDepreciated: { costBeginMinor: 0, costEndMinor: 500_000, revaluedMinor: 0, valueBeginMinor: 0, valueEndMinor: 500_000 } };
const BOUGHT: SaftAssetMovement = { id: '1', assetId: 'A-1', type: '10', text: 'Придобиване', day: '2026-06-15', transactionId: '9', costMinor: 1_200_000, bookMinor: 1_200_000, amountMinor: 1_200_000 };

export function annualFile(empty = false): SaftXmlWriter {
    const w = new SaftXmlWriter().begin();
    writeHeader(w, header({ kind: 'ANNUAL', startsOn: '2026-01-01', endsOn: '2026-12-31' }));
    w.open('MasterFilesAnnual').open('Assets');
    if (!empty) for (const a of [ASSET, LAND]) writeAsset(w, a);
    w.close('Assets').close('MasterFilesAnnual').open('SourceDocumentsAnnual');
    if (empty) writeNoAssetMovements(w);
    else {
        openAssetMovements(w, 1);
        writeAssetMovement(w, BOUGHT);
        w.close('AssetTransactions');
    }
    w.close('SourceDocumentsAnnual');
    return done(w);
}

export const POSITION: SaftStockPosition = {
    warehouseId: 'W1', productCode: 'P-9', stockKind: '30', commodityCode: '84713000', ownerId: OWN_ID, unit: 'H87', unitPriceBeginMinor: 0, unitPriceEndMinor: 10_000,
    openingMicro: BigInt(0), openingMinor: BigInt(0), closingMicro: BigInt(1_500_000), closingMinor: BigInt(15_000),
};
export const moved = (reference: string, type: string, micro: number, bookMinor: number): SaftStockMovement => ({
    reference, type, day: '2027-01-05', documentType: 'Фактура', documentNumber: '77',
    lines: [{ accountId: '304', transactionId: '1', customerId: '0', supplierId: SELLER_ID, productCode: 'P-9', quantityMicro: BigInt(micro), unit: 'H87', bookMinor: BigInt(bookMinor) }],
});

export function onDemandFile(): SaftXmlWriter {
    const w = new SaftXmlWriter().begin();
    writeHeader(w, header({ kind: 'ON_DEMAND', startsOn: '2027-01-01', endsOn: '2027-01-31' }));
    w.open('MasterFilesOnDemand');
    writeMovementTypes(w, [{ code: '10', name: 'Покупка' }, { code: '30', name: 'Продажба' }]);
    writeUnits(w, [{ code: 'H87', name: 'бройка' }]);
    w.open('Products');
    writeProduct(w, { code: 'P-9', service: false, name: 'Компютър', commodityCode: '84713000', unit: 'H87' });
    w.close('Products').open('PhysicalStock');
    writeStockPosition(w, POSITION);
    w.close('PhysicalStock').close('MasterFilesOnDemand').open('SourceDocumentsOnDemand');
    const movements = [moved('M-1', '10', 2_000_000, 20_000), moved('M-2', '30', -500_000, -5_000)];
    openStockMovements(w, stockTotals(movements));
    writeStockMovement(w, movements[0], 'Покупка');
    writeStockMovement(w, movements[1], 'Продажба');
    w.close('MovementOfGoods').close('SourceDocumentsOnDemand');
    return done(w);
}
