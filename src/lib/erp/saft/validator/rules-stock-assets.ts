/** Stock on demand, and the assets of the annual file. */
import { cents, quantity, ZERO } from './amounts';
import { quote } from './findings';
import type { SaftNode } from './records';
import type { RuleContext } from './rules-context';
import { outsidePeriod } from './rules-ledger';
import { unpublished } from './rules-masters';

const TAX_CLASSES = new Set(['Материални', 'Нематериални', 'Финансови']);
const TAX_AMOUNTS = ['TaxDepreciableValue', 'AccruedTaxDepreciation', 'TaxValueAsset', 'DepreciationForPeriod', 'AccumulatedDepreciation', 'TaxValueEndPeriod'];
const BOOK_AMOUNTS = ['AcquisitionAndProductionCostsBegin', 'AcquisitionAndProductionCostsEnd', 'BookValueBegin', 'DepreciationForPeriod', 'AccumulatedDepreciation', 'BookValueEnd'];

const allZero = (node: SaftNode, names: readonly string[]) => names.every((name) => cents(node.value(name)) === ZERO);

export function asset(record: SaftNode, context: RuleContext): void {
    context.count('assets');
    const id = record.value('AssetID') ?? '';
    const valuations = record.child('Valuations');
    if (context.assets.has(id) && !valuations?.all('ValuationSAP').every((plan) => allZero(plan, BOOK_AMOUNTS))) {
        context.error(record, 'ASSET_TWICE', `The asset ${quote(id)} is listed twice. Only the extra tax assets of one asset repeat its number, with zeros in the accounting plan.`);
    }
    context.assets.add(id);
    if (!valuations) return;
    if (!record.child('StartUpDate')) context.error(record, 'ASSET_START_DATE', 'An asset with depreciation plans needs a StartUpDate.');
    for (const plan of valuations.all('ValuationDAP')) {
        const name = plan.child('ValuationClass');
        if (name && !TAX_CLASSES.has(name.text) && context.first('CODE_ASSET_TAX_CLASS', name.text)) {
            context.error(name, 'CODE_ASSET_TAX_CLASS', `${quote(name.text)} is not one of ${[...TAX_CLASSES].join(', ')}.`);
        }
        const category = plan.child('CategoryTaxDepreciable');
        if (category && Number(category.text) === 0 && !allZero(plan, TAX_AMOUNTS)) {
            context.error(plan, 'ASSET_TAX_PLAN_NOT_ZERO', 'Category 0 means the asset is in the accounting plan only, so its tax plan holds zeros.');
        }
    }
}

export function assetTransaction(record: SaftNode, context: RuleContext): void {
    context.count('assetTransactions');
    const id = record.child('AssetID');
    if (id && !context.assets.has(id.text) && context.first('REFERENCE_ASSET', id.text)) {
        context.error(id, 'REFERENCE_ASSET', `The asset ${quote(id.text)} is used but not in Assets of this file.`);
    }
    const date = record.child('AssetTransactionDate');
    if (date && outsidePeriod(date, context)) context.doubt(date, 'DOUBT_ASSET_DATE', 'The asset transaction is dated outside the year of the file.');
}

export function stockEntry(record: SaftNode, context: RuleContext): void {
    if (record.value('ProductCode') === '0') unpublished(record, context);
    else context.count('stockEntries');
}

/** Incoming quantities are positive and outgoing ones negative. */
export function stockMovement(record: SaftNode, context: RuleContext): { received: bigint; issued: bigint; lines: number } {
    context.count('stockMovements');
    const type = record.child('MovementType');
    if (type && !context.movementTypes.has(type.text) && context.first('REFERENCE_MOVEMENT_TYPE', type.text)) {
        context.error(type, 'REFERENCE_MOVEMENT_TYPE', `The stock movement ${quote(type.text)} is used but not in the MovementTypeTable of this file.`);
    }
    const date = record.child('MovementDate');
    if (date && outsidePeriod(date, context)) context.doubt(date, 'DOUBT_MOVEMENT_DATE', 'The stock movement is dated outside the period of the file.');
    const lines = record.all('StockMovementLine');
    context.count('stockMovementLines', lines.length);
    let received = ZERO;
    let issued = ZERO;
    for (const line of lines) {
        const moved = quantity(line.value('Quantity'));
        if (moved > ZERO) received += moved;
        else issued += moved;
    }
    return { received, issued, lines: lines.length };
}
