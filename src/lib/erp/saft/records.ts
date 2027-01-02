/**
 * The records of a SAF-T file as the export hands them to the writers
 * (Inflect Business P19). Pure types: every code is already НАП's, every
 * amount is in cents of the book's currency, every day is `YYYY-MM-DD`.
 */
import type { SaftAddress } from './profile-rules';
import type { SaftInvoiceType, SaftPaymentWay } from './codes';
import type { SaftAccountType } from './mappings';

/**
 * An amount as its own document stated it, where that is not the book's
 * currency. `rate` is the ledger's: euro for one unit of the currency.
 */
export interface SaftStated {
    readonly currency: string;
    readonly amountMinor: number;
    readonly rate: string;
}

/** A company or a person as the master lists and the assets name it. */
export interface SaftStructure {
    readonly registrationNumber: string;
    readonly name: string;
    /** НАП wants a foreign name in Latin letters, under another element. */
    readonly latin: boolean;
    readonly address: SaftAddress;
    readonly vatNumber: string | null;
    readonly related: boolean;
}

export interface SaftAccountRecord {
    readonly accountId: string;
    readonly name: string;
    readonly ownCode: string;
    readonly accountType: SaftAccountType;
    readonly openingMinor: bigint;
    readonly closingMinor: bigint;
}

/** A customer or a supplier on one account. */
export interface SaftPartyRecord {
    readonly id: string;
    readonly structure: SaftStructure;
    readonly accountId: string;
    readonly openingMinor: bigint;
    readonly closingMinor: bigint;
}

export interface SaftProductRecord {
    readonly code: string;
    readonly service: boolean;
    readonly name: string;
    readonly commodityCode: string;
    readonly unit: string;
}

export interface SaftTransactionLine {
    readonly recordId: string;
    readonly accountId: string;
    readonly ownCode: string;
    readonly documentRef: string | null;
    readonly customerId: string;
    readonly supplierId: string;
    readonly text: string;
    readonly side: 'DEBIT' | 'CREDIT';
    readonly amountMinor: number;
    readonly stated?: SaftStated | null;
}

export interface SaftTransaction {
    readonly id: string;
    readonly documentDay: string;
    readonly text: string;
    readonly enteredDay: string;
    readonly postedDay: string;
    readonly customerId: string;
    readonly supplierId: string;
    readonly lines: readonly SaftTransactionLine[];
}

export interface SaftInvoiceLine {
    readonly accountId: string;
    /** `0` for a supply not kept as an item. */
    readonly productCode: string;
    readonly service: boolean | null;
    readonly text: string;
    readonly unit: string;
    /** Without tax. Negative only where a document itself mixes signs. */
    readonly netMinor: number;
    readonly taxCode: string;
    readonly vatMinor: number;
    readonly netStated?: SaftStated | null;
    /** Only the document's own VAT has a statement: tax the company charges itself is in the book's currency. */
    readonly vatStated?: SaftStated | null;
}

export interface SaftInvoice {
    readonly register: 'SALES' | 'PURCHASES';
    readonly number: string;
    /** A self-assessment protocol names the supplier in the sales section. */
    readonly partySide: 'CUSTOMER' | 'SUPPLIER';
    readonly partyId: string;
    readonly partyName: string;
    readonly address: SaftAddress;
    readonly accountId: string;
    readonly day: string;
    readonly type: SaftInvoiceType;
    readonly transactionId: string;
    readonly taxPointDay: string;
    readonly corrects: { readonly number: string; readonly text: string } | null;
    readonly lines: readonly SaftInvoiceLine[];
}

export interface SaftPaymentLine {
    readonly documentRef: string | null;
    readonly accountId: string;
    readonly customerId: string;
    readonly supplierId: string;
    readonly incoming: boolean;
    readonly amountMinor: number;
    readonly stated?: SaftStated | null;
}

export interface SaftPayment {
    readonly number: string;
    readonly day: string;
    readonly way: SaftPaymentWay;
    readonly text: string;
    readonly lines: readonly SaftPaymentLine[];
}

// ─── The annual file ───────────────────────────────────────────────────

export interface SaftAssetValuation {
    readonly costBeginMinor: number;
    readonly costEndMinor: number;
    readonly lifeMonths: number;
    readonly additionMinor: number;
    readonly disposalMinor: number;
    readonly bookBeginMinor: number;
    readonly chargedMinor: number;
    readonly impairedMinor: number;
    readonly accumulatedMinor: number;
    readonly bookEndMinor: number;
}

export interface SaftAssetTaxValuation {
    readonly valuationClass: string;
    readonly category: string;
    readonly depreciableMinor: number;
    readonly accruedBeginMinor: number;
    /** The tax value the year opened with: nothing for an asset bought in it. */
    readonly openValueMinor: number;
    /** Hundredths of a per cent a year. */
    readonly annualRateBp: number;
    /** `1` to `12`, or `0` for none. */
    readonly monthWrittenOff: number;
    /** The same, or 0 while tax goes on writing it off. */
    readonly taxMonthWrittenOff: number;
    readonly monthsCharged: number;
    readonly chargedMinor: number;
    readonly accumulatedMinor: number;
    readonly endValueMinor: number;
}

export interface SaftAsset {
    readonly id: string;
    readonly accountId: string;
    readonly text: string;
    readonly supplierName: string;
    readonly supplierId: string;
    readonly supplierAddress: SaftAddress;
    readonly acquiredDay: string;
    readonly startedDay: string | null;
    /** Null for one not depreciated: not in use yet, or with no plan. */
    readonly plans: { readonly book: SaftAssetValuation; readonly tax: SaftAssetTaxValuation } | null;
    readonly notDepreciated: { readonly costBeginMinor: number; readonly costEndMinor: number; readonly revaluedMinor: number; readonly valueBeginMinor: number; readonly valueEndMinor: number } | null;
}

export interface SaftAssetMovement {
    readonly id: string;
    readonly assetId: string;
    readonly type: string;
    readonly text: string;
    readonly day: string;
    readonly transactionId: string;
    readonly costMinor: number;
    readonly bookMinor: number;
    readonly amountMinor: number;
}

// ─── The file on demand ────────────────────────────────────────────────

/** Quantities are in millionths of the unit. */
export interface SaftStockPosition {
    readonly warehouseId: string;
    readonly productCode: string;
    /** A code of НАП's kinds of stock. */
    readonly stockKind: string;
    readonly commodityCode: string;
    readonly ownerId: string;
    readonly unit: string;
    readonly unitPriceBeginMinor: number;
    readonly unitPriceEndMinor: number;
    readonly openingMicro: bigint;
    readonly openingMinor: bigint;
    readonly closingMicro: bigint;
    readonly closingMinor: bigint;
}

export interface SaftStockMovementLine {
    readonly accountId: string;
    readonly transactionId: string;
    readonly customerId: string;
    readonly supplierId: string;
    readonly productCode: string;
    /** Positive in, negative out. */
    readonly quantityMicro: bigint;
    readonly unit: string;
    readonly bookMinor: bigint;
}

export interface SaftStockMovement {
    readonly reference: string;
    readonly day: string;
    /** The day it was booked on, where that is another. */
    readonly postedDay?: string;
    /** A code of НАП's stock movements. */
    readonly type: string;
    readonly documentType: string;
    readonly documentNumber: string;
    readonly lines: readonly SaftStockMovementLine[];
}
