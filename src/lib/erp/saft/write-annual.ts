/** The records of the annual SAF-T file: fixed assets and what happened to them (Inflect Business P19). Pure. */
import type { SaftAsset, SaftAssetMovement } from './records';
import { SAFT_WIDTHS, writeAddress } from './write-shared';
import type { SaftXmlWriter } from './xml-writer';

const { t35, t70, t256 } = SAFT_WIDTHS;

/** A rate in hundredths of a per cent, as a percentage. */
const percent = (bp: number): string => `${Math.trunc(bp / 100)}.${String(bp % 100).padStart(2, '0')}`;

/** The life is given in months, so the rate is a month's, to four decimals (Annex 2, MF.A.26). */
function monthly(lifeMonths: number): string {
    const tenThousandths = lifeMonths > 0 ? Math.round(1_000_000 / lifeMonths) : 0;
    return `${Math.trunc(tenThousandths / 10_000)}.${String(tenThousandths % 10_000).padStart(4, '0')}`;
}

export function writeAsset(w: SaftXmlWriter, a: SaftAsset): void {
    w.group('Asset', () => {
        w.text('AssetID', a.id, t35).raw('AccountID', a.accountId).text('Description', a.text, t256);
        w.group('AssetSupplier', () => {
            w.text('SupplierName', a.supplierName, t70).raw('SupplierID', a.supplierId);
            writeAddress(w, 'PostalAddress', a.supplierAddress);
        });
        w.raw('DateOfAcquisition', a.acquiredDay);
        if (a.startedDay !== null) w.raw('StartUpDate', a.startedDay);
        const { plans, notDepreciated: n } = a;
        if (n) {
            w.group('NonDepreciableAssetDetails', () => {
                w.money('NDAAcquisitionAndProductionCostsBegin', n.costBeginMinor).money('NDAAcquisitionAndProductionCostsEnd', n.costEndMinor).money('NDAInvestmentSupport', 0);
                w.money('NDABookValueBegin', n.valueBeginMinor).money('RevaluationForPeriod', n.revaluedMinor).money('NDABookValueEnd', n.valueEndMinor);
            });
        }
        if (plans) w.group('Valuations', () => {
            const { book: b, tax: t } = plans;
            w.group('ValuationSAP', () => {
                w.raw('ValuationClass', t.valuationClass).money('AcquisitionAndProductionCostsBegin', b.costBeginMinor).money('AcquisitionAndProductionCostsEnd', b.costEndMinor).money('InvestmentSupport', 0);
                w.raw('AssetLifeMonth', b.lifeMonths).money('AssetAddition', b.additionMinor).money('Transfers', 0).money('AssetDisposal', b.disposalMinor).money('BookValueBegin', b.bookBeginMinor);
                w.raw('DepreciationMethod', 'Линеен').raw('DepreciationPercentage', monthly(b.lifeMonths)).money('DepreciationForPeriod', b.chargedMinor).money('AppreciationForPeriod', 0);
                w.group('ExtraordinaryDepreciationsForPeriod', () => {
                    w.group('ExtraordinaryDepreciationForPeriod', () => { w.raw('ExtraordinaryDepreciationMethod', '0').money('ExtraordinaryDepreciationAmountForPeriod', b.impairedMinor); });
                });
                w.money('AccumulatedDepreciation', b.accumulatedMinor).money('BookValueEnd', b.bookEndMinor);
            });
            w.group('ValuationDAP', () => {
                w.raw('ValuationClass', t.valuationClass).raw('CategoryTaxDepreciable', t.category).money('TaxDepreciableValue', t.depreciableMinor).money('AccruedTaxDepreciation', t.accruedBeginMinor);
                w.money('TaxValueAsset', t.openValueMinor).raw('AnnualTaxDepreciationRate', percent(t.annualRateBp));
                w.raw('MonthChangeAssetValue', '0').raw('MonthSuspensionResumptionAccrual', '0').raw('MonthWriteOffAccounting', t.monthWrittenOff).raw('MonthWriteOffTax', t.taxMonthWrittenOff);
                w.raw('NumberMonthsDepreciationDuring', t.monthsCharged).money('DepreciationForPeriod', t.chargedMinor).money('AccumulatedDepreciation', t.accumulatedMinor).money('TaxValueEndPeriod', t.endValueMinor);
            });
        });
    });
}

export function openAssetMovements(w: SaftXmlWriter, count: number): void {
    w.open('AssetTransactions').raw('NumberOfAssetTransactions', count);
}

export function writeAssetMovement(w: SaftXmlWriter, m: SaftAssetMovement): void {
    w.group('AssetTransaction', () => {
        w.text('AssetTransactionID', m.id, t70).text('AssetID', m.assetId, t35).raw('AssetTransactionType', m.type).text('Description', m.text, t256).raw('AssetTransactionDate', m.day).text('TransactionID', m.transactionId, t70);
        w.group('AssetTransactionValuations', () => {
            w.group('AssetTransactionValuation', () => {
                w.money('AcquisitionAndProductionCostsOnTransaction', m.costMinor).money('BookValueOnTransaction', m.bookMinor).money('AssetTransactionAmount', m.amountMinor);
            });
        });
    });
}

/** Not published by НАП, so shaped like the records it did publish. The list of assets itself may be empty. */
export function writeNoAssetMovements(w: SaftXmlWriter): void {
    openAssetMovements(w, 0);
    w.group('AssetTransaction', () => {
        w.raw('AssetTransactionID', '0').raw('AssetID', '0').raw('AssetTransactionType', '10').raw('AssetTransactionDate', '1900-01-01').raw('TransactionID', '0');
        w.group('AssetTransactionValuations', () => {
            w.group('AssetTransactionValuation', () => { w.money('BookValueOnTransaction', 0).money('AssetTransactionAmount', 0); });
        });
    });
    w.close('AssetTransactions');
}
