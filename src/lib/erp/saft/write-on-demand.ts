/**
 * The stock sections of the SAF-T file on demand (Inflect Business P19).
 * Pure. What it writes comes from the registered stock source
 * (`usecases/erp/saft/stock-source.ts`).
 */
import type { SaftStockMovement, SaftStockPosition } from './records';
import { SAFT_WIDTHS } from './write-shared';
import { quantityText, type SaftXmlWriter } from './xml-writer';

const { t35, t70, t256 } = SAFT_WIDTHS;

export function writeMovementTypes(w: SaftXmlWriter, types: ReadonlyArray<{ readonly code: string; readonly name: string }>): void {
    w.open('MovementTypeTable');
    for (const t of types) w.group('MovementTypeTableEntry', () => { w.raw('MovementType', t.code).text('Description', t.name, t256); });
    w.close('MovementTypeTable');
}

export function writeStockPosition(w: SaftXmlWriter, p: SaftStockPosition): void {
    w.group('PhysicalStockEntry', () => {
        w.text('WarehouseID', p.warehouseId, t35).text('ProductCode', p.productCode, t70).raw('ProductType', p.stockKind).raw('StockAccountCommodityCode', p.commodityCode).raw('OwnerID', p.ownerId);
        w.raw('UOMPhysicalStock', p.unit).raw('UOMToUOMBaseConversionFactor', '1').money('UnitPriceBegin', p.unitPriceBeginMinor).money('UnitPriceEnd', p.unitPriceEndMinor);
        w.raw('OpeningStockQuantity', quantityText(p.openingMicro)).money('OpeningStockValue', p.openingMinor).raw('ClosingStockQuantity', quantityText(p.closingMicro)).money('ClosingStockValue', p.closingMinor);
    });
}

export interface SaftStockTotals {
    readonly lines: number;
    readonly receivedMicro: bigint;
    /** Negative or zero, as НАП's own description of the lines has it. */
    readonly issuedMicro: bigint;
}

export function stockTotals(movements: readonly SaftStockMovement[]): SaftStockTotals {
    let [lines, receivedMicro, issuedMicro] = [0, BigInt(0), BigInt(0)];
    for (const { quantityMicro } of movements.flatMap((m) => m.lines)) {
        lines += 1;
        if (quantityMicro > BigInt(0)) receivedMicro += quantityMicro;
        else issuedMicro += quantityMicro;
    }
    return { lines, receivedMicro, issuedMicro };
}

export function openStockMovements(w: SaftXmlWriter, t: SaftStockTotals): void {
    w.open('MovementOfGoods').raw('NumberOfMovementLines', t.lines).raw('TotalQuantityReceived', quantityText(t.receivedMicro)).raw('TotalQuantityIssued', quantityText(t.issuedMicro));
}

export function writeStockMovement(w: SaftXmlWriter, m: SaftStockMovement, typeName: string): void {
    w.group('StockMovement', () => {
        w.text('MovementReference', m.reference, t35).raw('MovementDate', m.day);
        if (m.postedDay !== undefined) w.raw('MovementPostingDate', m.postedDay);
        w.raw('MovementType', m.type).raw('SourceID', 'Inflect').text('SystemID', m.reference, t35);
        w.group('DocumentReference', () => { w.text('DocumentType', m.documentType, t35).text('DocumentNumber', m.documentNumber, t35); });
        m.lines.forEach((line, i) => w.group('StockMovementLine', () => {
            w.raw('LineNumber', i + 1).raw('AccountID', line.accountId).text('TransactionID', line.transactionId, t70).raw('CustomerID', line.customerId).raw('SupplierID', line.supplierId);
            w.text('ProductCode', line.productCode, t70).raw('Quantity', quantityText(line.quantityMicro)).raw('UnitOfMeasure', line.unit).raw('UOMToUOMPhysicalStockConversionFactor', '1').money('BookValue', line.bookMinor);
            w.text('MovementSubType', typeName, t35);
        }));
    });
}
