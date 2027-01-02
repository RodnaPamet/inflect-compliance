/**
 * What a row of each record of ERP's owner export holds (#6956), contract
 * `inflect-erp-export/2`: the columns, as the select the export reads with. What belongs to a
 * record stands inside it: a journal has its lines, an asset its schedules.
 * `tests/guards/erp-export-covers-the-schema.test.ts` walks these against the schema: a model
 * or a column that is in none of them has to be in `./left-out.ts` with its reason.
 *
 * A row keeps ERP's own names and ids, so what one row says of another can be followed in the
 * files. `src/lib/modules/export-rows.ts` says how the values are written.
 *
 * A change of a row's shape is a new contract, never an edit of this one.
 */
import type { Prisma } from '@prisma/client';

import { rowWriter } from '@/lib/modules/export-rows';

// ─── parties-and-items: whom the workspace deals with, and in what ───

export const CUSTOMER = {
    id: true, customerNumber: true, legalName: true, partyKind: true, countryCode: true, currency: true, status: true, source: true,
    createdByUserId: true, createdAt: true, updatedAt: true,
    taxRegistrations: {
        select: {
            id: true, customerId: true, supplierId: true, registrationKind: true, countryCode: true, registrationNumber: true, validFrom: true,
            validTo: true, createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpCustomerSelect;

export const SUPPLIER = {
    id: true, supplierNumber: true, legalName: true, partyKind: true, countryCode: true, currency: true, paymentTermsDays: true, vendorId: true,
    status: true, source: true, createdByUserId: true, createdAt: true, updatedAt: true,
    taxRegistrations: {
        select: {
            id: true, customerId: true, supplierId: true, registrationKind: true, countryCode: true, registrationNumber: true, validFrom: true,
            validTo: true, createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    itemTerms: {
        select: {
            id: true, supplierId: true, itemId: true, supplierSku: true, purchaseUnitId: true, minQuantity: true, leadTimeDays: true, unitPrice: true,
            currency: true, active: true, createdByUserId: true, createdAt: true, updatedAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpSupplierSelect;

export const VAT_NUMBER_CHECK = {
    id: true, bookId: true, partyKind: true, partyId: true, registrationId: true, viesCountryCode: true, checkedNumber: true, requesterCountryCode: true,
    requesterNumber: true, checkSource: true, outcome: true, serviceCode: true, consultationNumber: true, answeredOn: true, viesAnswerText: true,
    answerHash: true, nameDiffers: true, requestedByUserId: true, requestedAt: true, settledAt: true,
} satisfies Prisma.ErpVatNumberCheckSelect;

export const UNIT = {
    id: true, unitCode: true, unitLabel: true, quantityDecimals: true, active: true, createdByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpUnitSelect;

export const ITEM = {
    id: true, sku: true, itemLabel: true, itemKind: true, unitId: true, listPrice: true, currency: true, vatRateBp: true, status: true, source: true,
    createdByUserId: true, createdAt: true, updatedAt: true,
    stockRule: {
        select: {
            id: true, itemId: true, tracking: true, expiryTracked: true, createdByUserId: true, createdAt: true, updatedAt: true,
        },
    },
    conversions: {
        select: {
            id: true, itemId: true, unitId: true, numerator: true, denominator: true, active: true, retiredAt: true, retiredByUserId: true,
            createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    barcodes: {
        select: {
            id: true, barcode: true, itemId: true, unitId: true, active: true, retiredAt: true, retiredByUserId: true, createdByUserId: true,
            createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpItemSelect;

export const CRM_LINK = {
    id: true, crmEntity: true, crmRecordId: true, customerId: true, itemId: true, state: true, replacesMappingId: true, createdByUserId: true,
    createdAt: true, endedAt: true, endedByUserId: true,
} satisfies Prisma.ErpCrmMappingSelect;

// ─── books: the books and what was posted in them ───

export const BOOK = {
    id: true, code: true, entityLabel: true, taxpayerId: true, vatNumber: true, baseCurrency: true, timeZone: true, status: true,
    createdByUserId: true, createdAt: true, updatedAt: true,
    periods: {
        select: {
            id: true, bookId: true, periodCode: true, startsOn: true, endsOn: true, currency: true, status: true, createdByUserId: true,
            closedAt: true, closedByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    policies: {
        select: {
            id: true, bookId: true, revision: true, effectiveFrom: true, vatStatus: true, conversionRule: true, documentSeriesJson: true,
            timeZone: true, contentHash: true, status: true, draftedByUserId: true, decidedByUserId: true, decidedAt: true, rejectionCode: true,
            createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    issuerRoutes: {
        select: {
            id: true, bookId: true, revision: true, issuer: true, effectiveFrom: true, createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpBookSelect;

export const ACCOUNT = {
    id: true, bookId: true, code: true, label: true, nature: true, kind: true, parentId: true, currency: true, controlKind: true, restricted: true,
    requiredDimensions: true, statementLine: true, effectiveFrom: true, effectiveTo: true, createdByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpAccountSelect;

export const DIMENSION_VALUE = {
    id: true, bookId: true, dimension: true, code: true, label: true, active: true, createdByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpDimensionValueSelect;

export const JOURNAL = {
    id: true, bookId: true, periodId: true, number: true, kind: true, status: true, entryDate: true, documentDate: true, currency: true, memo: true,
    restricted: true, totalMinor: true, lineCount: true, reversesJournalId: true, correctsJournalId: true, controlTotalsJson: true,
    draftedByUserId: true, postedByUserId: true, approvedByUserId: true, approvedAlone: true, discardedByUserId: true, postedAt: true,
    discardedAt: true, createdAt: true,
    lines: {
        select: {
            id: true, bookId: true, journalId: true, lineNo: true, accountId: true, debitMinor: true, creditMinor: true, amountMinor: true,
            lineCurrency: true, rate: true, costCenterId: true, projectId: true, departmentId: true, counterpartyKind: true, customerId: true,
            supplierId: true, documentRef: true, memo: true, createdAt: true,
        },
        orderBy: { lineNo: 'asc' },
    },
    source: {
        select: {
            id: true, bookId: true, eventId: true, sourceSystem: true, documentType: true, sourceId: true, revision: true, effectType: true,
            subledger: true, alsoKeeps: true, payloadHash: true, journalId: true, createdByUserId: true, createdAt: true,
        },
    },
} satisfies Prisma.ErpJournalSelect;

export const OPEN_ITEM = {
    id: true, bookId: true, journalId: true, lineId: true, accountId: true, counterpartyKind: true, customerId: true, supplierId: true,
    documentRef: true, signedMinor: true, currency: true, entryDate: true, createdAt: true,
} satisfies Prisma.ErpOpenItemSelect;

export const ALLOCATION = {
    id: true, bookId: true, debitItemId: true, creditItemId: true, accountId: true, amountMinor: true, currency: true, allocationDay: true,
    allocationSource: true, createdByUserId: true, reversedAt: true, reversedByUserId: true, reversalCode: true, createdAt: true,
} satisfies Prisma.ErpAllocationSelect;

export const OPEN_ITEM_DISPUTE = {
    id: true, bookId: true, openItemId: true, amountMinor: true, disputeCode: true, disputeStatus: true, raisedByUserId: true, raisedAt: true,
    resolutionCode: true, resolvedByUserId: true, resolvedAt: true,
} satisfies Prisma.ErpOpenItemDisputeSelect;

export const DUE_REMINDER = {
    id: true, bookId: true, openItemId: true, reminderStage: true, dueDay: true, outstandingMinor: true, currency: true, customerId: true,
    channel: true, deliveryStatus: true, deliveryRef: true, deliveredAt: true, withdrawnReason: true, withdrawnAt: true, asOfDay: true,
    reviewedByUserId: true, reviewHash: true, lateInterestMinor: true, collectionCostMinor: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpDueReminderSelect;

/** The central bank's rate of a half-year as a person read it. The ones Inflect carries are the same for everybody. */
export const LATE_INTEREST_RATE = {
    id: true, fromDay: true, revision: true, mainRate: true, rateSource: true, recordedByUserId: true, createdAt: true,
} satisfies Prisma.ErpLateInterestRateSelect;

// ─── sales ───

export const OUTLET = {
    id: true, outletRef: true, outletLabel: true, shopId: true, alternativeRegimeFrom: true, alternativeRegimeTo: true, status: true,
    createdByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpOutletSelect;

export const SALES_ORDER = {
    id: true, orderNumber: true, customerId: true, warehouseId: true, customerOrderRef: true, outletId: true, outletRef: true, outletShopId: true,
    orderedDay: true, currency: true, status: true, revision: true, lineCount: true, netMinor: true, revisedByUserId: true, confirmedByUserId: true,
    confirmedAt: true, confirmRule: true, cancelCode: true, cancelledByUserId: true, cancelledAt: true, closeCode: true, orderClosingNote: true,
    closedByUserId: true, closedAt: true, createdByUserId: true, createdAt: true,
    lines: {
        select: {
            id: true, orderId: true, revision: true, lineNo: true, itemId: true, itemSku: true, unitCode: true, quantityText: true,
            baseQuantity: true, unitPrice: true, netMinor: true, vatRateBp: true, dispatchedQuantity: true, deliveredQuantity: true,
            returnedQuantity: true, undeliveredQuantity: true,
        },
        orderBy: { lineNo: 'asc' },
    },
    outcomes: {
        select: {
            id: true, movementId: true, orderId: true, outletId: true, outcome: true, outcomeDay: true, recordedByUserId: true, recordedAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpSalesOrderSelect;

export const ROUTED_SOURCE = {
    id: true, bookId: true, routeId: true, issuer: true, sourceKind: true, sourceRef: true, sourceRevision: true, sourceHash: true,
    contractVersion: true, eventId: true, documentDay: true, currency: true, grossMinor: true, status: true, holdCode: true,
    externalDocumentRef: true, firstApprovedByUserId: true, firstApprovedAt: true, reviewCode: true, reviewedByUserId: true, reviewedAt: true,
    boundByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpRoutedSourceSelect;

export const SALES_DOCUMENT = {
    id: true, bookId: true, kind: true, status: true, advance: true, routedSourceId: true, relatesToDocumentId: true, noteReason: true,
    seriesPrefix: true, number: true, documentNumber: true, taxPointDay: true, issueDay: true, dueDay: true, currency: true, customerId: true,
    sellerJson: true, buyerJson: true, linesJson: true, netMinor: true, vatMinor: true, grossMinor: true, vatRegistered: true, paymentChannel: true,
    eurRate: true, eurRateDay: true, eurRateSource: true, fiscalTreatment: true, outletRef: true, holdCode: true, contentHash: true, artifactRevision: true, artifactSha256: true, voidCode: true,
    voidedByUserId: true, voidedAt: true, cancelProtocolDay: true, replacedByDocumentId: true, journalId: true, createdByUserId: true, issuedAt: true, createdAt: true,
} satisfies Prisma.ErpSalesDocumentSelect;

// ─── purchasing ───

export const PURCHASE_ORDER = {
    id: true, orderNumber: true, supplierId: true, warehouseId: true, currency: true, expectedDay: true, status: true, revision: true,
    revisedByUserId: true, lineCount: true, netMinor: true, contentHash: true, approvalTaskId: true, submittedByUserId: true, submittedAt: true,
    approvedByUserId: true, approvedAt: true, decisionCode: true, returnedByUserId: true, returnedAt: true, cancelCode: true, closeCode: true,
    endedByUserId: true, endedAt: true, createdByUserId: true, createdAt: true,
    lines: {
        select: {
            id: true, orderId: true, revision: true, lineNo: true, itemId: true, supplierSku: true, unitCode: true, quantityText: true,
            baseQuantity: true, unitPrice: true, netMinor: true, vatRateBp: true, receivedQuantity: true, returnedQuantity: true,
        },
        orderBy: { lineNo: 'asc' },
    },
} satisfies Prisma.ErpPurchaseOrderSelect;

export const SUPPLIER_BILL = {
    id: true, bookId: true, supplierId: true, fileSha256: true, mimeType: true, sizeBytes: true, ocrProvider: true, readingJson: true,
    captureFlags: true, status: true, duplicateOfBillId: true, billNumber: true, documentDay: true, dueDay: true, currency: true, linesJson: true,
    netMinor: true, vatMinor: true, grossMinor: true, payeeIbanTail: true, expenseAccountCode: true, reviewFlags: true, correctedFields: true,
    rejectCode: true, eurRate: true, eurRateDay: true, eurRateSource: true, decidedByUserId: true, decidedAt: true, journalId: true, uploadedByUserId: true,
    createdAt: true,
} satisfies Prisma.ErpSupplierBillSelect;

export const BILL_MATCH = {
    id: true, billId: true, purchaseOrderId: true, revision: true, live: true, state: true, flags: true, currency: true, billNetMinor: true,
    matchedNetMinor: true, lineCount: true, quantityToleranceBp: true, priceToleranceBp: true, amountToleranceMinor: true, policyVersion: true,
    reviewTaskId: true, proposedByUserId: true, reviewedByUserId: true, reviewedAt: true, reviewCode: true, createdAt: true,
    lines: {
        select: {
            id: true, matchId: true, lineNo: true, purchaseOrderLineId: true, unitCode: true, billedQuantityText: true, billedQuantity: true,
            billedNetMinor: true, expectedNetMinor: true, orderedQuantity: true, receivedQuantity: true, alreadyBilledQuantity: true, flags: true,
        },
        orderBy: { lineNo: 'asc' },
    },
} satisfies Prisma.ErpBillMatchSelect;

export const BILL_ORDER_STATEMENT = {
    id: true, billId: true, reasonCode: true, orderStatementNote: true, statedByUserId: true, confirmedByUserId: true, confirmedAt: true,
    createdAt: true,
} satisfies Prisma.ErpBillOrderStatementSelect;

export const REORDER_RULE = {
    id: true, warehouseId: true, itemId: true, supplierId: true, reorderPoint: true, reorderQuantity: true, active: true, createdByUserId: true,
    createdAt: true, updatedAt: true,
} satisfies Prisma.ErpReorderRuleSelect;

export const REORDER_PROPOSAL = {
    id: true, proposalNumber: true, warehouseId: true, itemId: true, supplierId: true, ruleId: true, reorderPoint: true, reorderQuantity: true,
    availableQuantity: true, inboundQuantity: true, figuresAt: true, suggestedQuantity: true, orderUnitId: true, orderUnitCode: true,
    orderQuantityText: true, status: true, taskId: true, purchaseOrderId: true, dismissCode: true, requestedByUserId: true, decidedByUserId: true,
    decidedAt: true, createdAt: true,
} satisfies Prisma.ErpReorderProposalSelect;

// ─── stock ───

export const WAREHOUSE = {
    id: true, warehouseCode: true, warehouseLabel: true, status: true, frozenAt: true, frozenByUserId: true, freezeCode: true, lastUnfrozenAt: true,
    lastUnfrozenByUserId: true, createdByUserId: true, createdAt: true, updatedAt: true,
    bins: {
        select: {
            id: true, warehouseId: true, binCode: true, binUse: true, active: true, createdByUserId: true, createdAt: true, updatedAt: true,
        },
        orderBy: { id: 'asc' },
    },
    authorities: {
        select: {
            id: true, warehouseId: true, writer: true, externalSystem: true, validFrom: true, validTo: true, activationId: true,
            createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpWarehouseSelect;

export const LOT = {
    id: true, itemId: true, lotCode: true, expiryDay: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpStockLotSelect;

export const SERIAL = {
    id: true, itemId: true, serialCode: true, receivedLineId: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpStockSerialSelect;

export const STOCK_MOVEMENT = {
    id: true, movementNumber: true, kind: true, warehouseId: true, warehouseCode: true, occurredAt: true, sourceKind: true, sourceId: true,
    orderReference: true, documentRef: true, reversesMovementId: true, lineCount: true, createdByUserId: true, approvedByUserId: true,
    recordedAt: true,
    lines: {
        select: {
            id: true, movementId: true, lineNo: true, kind: true, warehouseId: true, itemId: true, itemSku: true, binId: true, binCode: true,
            lotId: true, lotCode: true, serialId: true, serialCode: true, onHandDelta: true, reservedDelta: true, quantityText: true, unitCode: true,
            reservationId: true, sourceLineId: true, reversesLineId: true,
        },
        orderBy: { lineNo: 'asc' },
    },
} satisfies Prisma.ErpStockMovementSelect;

export const STOCK_BALANCE = {
    id: true, warehouseId: true, binId: true, itemId: true, lotId: true, serialId: true, onHand: true, reserved: true, lastMovementAt: true,
    createdAt: true,
} satisfies Prisma.ErpStockBalanceSelect;

export const STOCK_RESERVATION = {
    id: true, sourceKind: true, sourceId: true, sourceLineId: true, movementLineId: true, orderReference: true, warehouseId: true, binId: true,
    itemId: true, lotId: true, serialId: true, quantity: true, consumed: true, released: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpStockReservationSelect;

export const STOCK_ACTIVATION = {
    id: true, warehouseId: true, cutoverAt: true, linesJson: true, contentHash: true, emptyOpening: true, externalOutstandingRef: true,
    outstandingAcknowledged: true, status: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true, movementId: true,
    reservationMovementId: true, writeOutMovementId: true,
} satisfies Prisma.ErpStockActivationSelect;

export const STOCK_CORRECTION = {
    id: true, correctionNumber: true, warehouseId: true, reasonCode: true, occurredAt: true, linesJson: true, contentHash: true,
    reversesMovementId: true, supportRef: true, status: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true,
    movementId: true,
} satisfies Prisma.ErpStockCorrectionSelect;

export const STOCK_TRANSFER = {
    id: true, transferNumber: true, fromWarehouseId: true, fromWarehouseCode: true, toWarehouseId: true, toWarehouseCode: true, status: true,
    dispatchMovementId: true, documentRef: true, dispatchedAt: true, completedAt: true, lineCount: true, createdByUserId: true, createdAt: true,
    lines: {
        select: {
            id: true, transferId: true, lineNo: true, itemId: true, itemSku: true, lotId: true, lotCode: true, expiryDay: true, serialId: true,
            serialCode: true, unitCode: true, sent: true, received: true,
        },
        orderBy: { lineNo: 'asc' },
    },
    exceptions: {
        select: {
            id: true, exceptionNumber: true, kind: true, transferId: true, transferLineId: true, warehouseId: true, warehouseCode: true, itemId: true,
            itemSku: true, lotCode: true, serialCode: true, unitCode: true, quantity: true, state: true, outcome: true, reportedByUserId: true,
            reportedAt: true, resolvedByUserId: true, resolvedAt: true, movementId: true, correctionId: true, taskId: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpStockTransferSelect;

// ─── stock-value: what the stock is worth, and how that came about ───

export const COST_CLASS = {
    id: true, code: true, label: true, active: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpCostClassSelect;

export const ITEM_COST_CLASS = {
    id: true, itemId: true, costClassId: true, assignedByUserId: true, createdAt: true,
} satisfies Prisma.ErpItemCostClassSelect;

export const WAREHOUSE_BOOK = {
    id: true, warehouseId: true, warehouseCode: true, bookId: true, startAfterNumber: true, openingDay: true, openingCount: true,
    assignedByUserId: true, createdAt: true,
} satisfies Prisma.ErpWarehouseBookSelect;

export const COST_POLICY = {
    id: true, bookId: true, costClassId: true, revision: true, effectiveFrom: true, costMethod: true, inventoryAccount: true,
    costOfSalesAccount: true, receivedAccount: true, gainAccount: true, lossAccount: true, writeDownAccount: true, contentHash: true,
    policyStatus: true, preparedByUserId: true, decidedByUserId: true, decidedAt: true, approvedAlone: true, closedCode: true, createdAt: true,
} satisfies Prisma.ErpCostPolicySelect;

export const VALUE_POOL = {
    id: true, bookId: true, warehouseId: true, itemId: true, policyId: true, costMethod: true, quantity: true, valueMinor: true,
    writtenDownMinor: true, lastEntryNo: true, lastEntryDay: true, layerCount: true, createdAt: true,
} satisfies Prisma.ErpValuePoolSelect;

export const VALUE_ENTRY = {
    id: true, bookId: true, entryNo: true, poolId: true, warehouseId: true, itemId: true, policyId: true, effect: true, quantityDelta: true,
    valueDeltaMinor: true, writtenDownDelta: true, quantityAfter: true, valueAfterMinor: true, entryDay: true, occurredDay: true, late: true,
    movementLineId: true, movementNumber: true, undoesEntryId: true, purchaseOrderLineId: true, salesOrderLineId: true, transferLineId: true,
    billMatchLineId: true, adjustmentLineId: true, batchId: true, createdAt: true,
    lines: {
        select: { id: true, entryId: true, lineNo: true, accountRole: true, accountCode: true, amountMinor: true },
        orderBy: { lineNo: 'asc' },
    },
    moves: {
        select: { id: true, layerId: true, entryId: true, quantityDelta: true, valueDeltaMinor: true },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpValueEntrySelect;

export const COST_LAYER = {
    id: true, poolId: true, layerNo: true, originEntryId: true, purchaseOrderLineId: true, acquiredDay: true, quantity: true, valueMinor: true,
    createdAt: true,
} satisfies Prisma.ErpCostLayerSelect;

export const COST_HOLD = {
    id: true, bookId: true, warehouseId: true, itemId: true, movementLineId: true, movementNumber: true, lineNo: true, quantity: true,
    occurredDay: true, holdCode: true, statedLineId: true, clearedByEntryId: true, createdAt: true,
} satisfies Prisma.ErpCostHoldSelect;

export const COST_ADJUSTMENT = {
    id: true, bookId: true, adjustmentNo: true, adjustmentKind: true, shareBasis: true, adjustmentDay: true, amountMinor: true, otherAccount: true,
    causeCode: true, evidenceReference: true, evidenceSha256: true, contentHash: true, adjustmentStatus: true, preparedByUserId: true,
    decidedByUserId: true, decidedAt: true, approvedAlone: true, closedCode: true, createdAt: true,
    lines: {
        select: { id: true, adjustmentId: true, lineNo: true, targetKind: true, targetId: true, amountMinor: true },
        orderBy: { lineNo: 'asc' },
    },
} satisfies Prisma.ErpCostAdjustmentSelect;

export const VALUE_BATCH = {
    id: true, bookId: true, batchNo: true, entryDay: true, entryCount: true, fromEntryNo: true, toEntryNo: true, totalsJson: true, contentHash: true,
    attempt: true, batchStatus: true, journalId: true, startedByUserId: true, postedAt: true, createdAt: true,
} satisfies Prisma.ErpValueBatchSelect;

// ─── documents, beside the suppliers' bills: what an auditor was given about the stock ───

/** With its manifest as the text that was hashed. */
export const STOCK_EXPORT = {
    id: true, bookId: true, exportNumber: true, seriesId: true, revision: true, startsOn: true, endsOn: true, warehouseIds: true, auditRef: true,
    clientRef: true, requestRef: true, throughEntryNo: true, ledgerThroughNo: true, manifestText: true, manifestSha256: true, changesJson: true,
    exportStatus: true, preparedByUserId: true, approvedByUserId: true, approvedAt: true, approvedAlone: true, closedByUserId: true, closedAt: true,
    closedCode: true, createdAt: true,
} satisfies Prisma.ErpStockExportSelect;

export const STOCK_EXPORT_FILE = {
    id: true, exportId: true, fileKind: true, exportFileName: true, rowCount: true, controlsJson: true, contentSha256: true, byteLength: true,
    createdAt: true,
} satisfies Prisma.ErpStockExportFileSelect;

// ─── assets ───

export const ASSET_CLASS = {
    id: true, bookId: true, code: true, label: true, costAccount: true, accumulatedAccount: true, expenseAccount: true, impairmentAccount: true,
    gainAccount: true, lossAccount: true, usefulLifeMonths: true, taxCategory: true, classStatus: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpAssetClassSelect;

export const FIXED_ASSET = {
    id: true, bookId: true, assetNumber: true, label: true, classId: true, currency: true, sourceKind: true, sourceBillId: true,
    sourceJournalId: true, sourceAccount: true, sourceReference: true, itAssetId: true, acquiredOn: true, inServiceOn: true, costMinor: true,
    accountsJson: true, assetStatus: true, contentHash: true, capitalizationJournalId: true, preparedByUserId: true, submittedAt: true,
    approvedByUserId: true, approvedAlone: true, approvedAt: true, disposedOn: true, closedCode: true, closedByUserId: true, closedAt: true,
    createdAt: true,
    components: {
        select: {
            id: true, assetId: true, componentNo: true, label: true, costMinor: true, createdAt: true,
        },
        orderBy: { componentNo: 'asc' },
    },
    schedules: {
        select: {
            id: true, assetId: true, componentId: true, schedulePurpose: true, revision: true, depreciationMethod: true, depreciableMinor: true,
            residualMinor: true, lifeMonths: true, annualRateBp: true, taxCategory: true, taxRegime: true, rateThroughPeriod: true, laterRateBp: true, rulesetVersion: true, priorDepreciatedMinor: true,
            firstPeriod: true, eventId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    allocations: {
        select: {
            id: true, assetId: true, revision: true, fromPeriod: true, sharesJson: true, eventId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    events: {
        select: {
            id: true, bookId: true, assetId: true, eventNo: true, eventKind: true, effectiveOn: true, contentJson: true, evidenceReference: true,
            eventStatus: true, journalId: true, proposedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true,
            createdAt: true,
        },
        orderBy: { eventNo: 'asc' },
    },
} satisfies Prisma.FixedAssetSelect;

export const DEPRECIATION_RUN = {
    id: true, bookId: true, periodCode: true, runNo: true, currency: true, runStatus: true, contentHash: true, bookTotalMinor: true,
    taxTotalMinor: true, journalId: true, preparedByUserId: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, closedCode: true,
    closedByUserId: true, closedAt: true, createdAt: true,
    lines: {
        select: {
            id: true, runId: true, assetId: true, componentId: true, schedulePurpose: true, periodCode: true, amountMinor: true,
            cumulativeMinor: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpDepreciationRunSelect;

// ─── tax: VAT ───

export const TAX_FILER = {
    id: true, bookId: true, revision: true, taxFilerJson: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpTaxFilerProfileSelect;

export const TAX_RULES_REVIEW = {
    id: true, bookId: true, rulesetVersion: true, rulesetHash: true, reviewOutcome: true, opinionRef: true, reviewedByUserId: true, createdAt: true,
} satisfies Prisma.ErpTaxRulesetReviewSelect;

export const TAX_COEFFICIENT = {
    id: true, bookId: true, taxYear: true, revision: true, coefficientBp: true, calculationRef: true, recordedByUserId: true, createdAt: true,
} satisfies Prisma.ErpTaxCoefficientSelect;

export const TAX_ENTRY = {
    id: true, bookId: true, sourceKind: true, sourceId: true, sourceHash: true, register: true, documentCode: true, documentNumber: true,
    documentDay: true, taxPointDay: true, originPeriodCode: true, periodCode: true, currency: true, counterpartyJson: true, subject: true,
    linesJson: true, evidenceCode: true, supportRef: true, originalEntryId: true, supersedesEntryId: true, rulesetVersion: true, entryStatus: true,
    holdCode: true, blockCode: true, exclusionCode: true, correctionBasis: true, decidedByUserId: true, decidedAlone: true, decidedAt: true,
    numberStanding: true, numberProofRef: true, contentHash: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpTaxEntrySelect;

/** The protocol by which a book charges itself the VAT of what it bought abroad. */
export const SELF_CHARGE_PROTOCOL = {
    id: true, bookId: true, billId: true, seriesPrefix: true, number: true, documentNumber: true, taxPointDay: true, protocolDay: true, groundCode: true,
    chargedRateBp: true, supplierJson: true, bookJson: true, billJson: true, supplyLabel: true, baseMinor: true, vatMinor: true, currency: true,
    contentHash: true, protocolStatus: true, voidCode: true, voidedByUserId: true, voidedAt: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpSelfChargeProtocolSelect;

export const TAX_PACKAGE = {
    id: true, bookId: true, taxService: true, periodCode: true, revision: true, currency: true, packageStatus: true, rulesetVersion: true,
    rulesetHash: true, inputHash: true, manifestHash: true, manifestJson: true, boxesJson: true, bridgeJson: true, findingsJson: true,
    blockerCount: true, warningCount: true, filerRevision: true, settlementJson: true, entryIds: true, sourceCutoffAt: true, preparedByUserId: true,
    submittedByUserId: true, submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, packetHash: true,
    amendsPackageId: true, amendmentBasis: true, incomingNumber: true, receivedAt: true, closedCode: true, closedByUserId: true, closedAt: true,
    createdAt: true,
    events: {
        select: {
            id: true, packageId: true, eventKind: true, occurredAt: true, acquisition: true, incomingNumber: true, noticeSha256: true,
            rejectionCodes: true, correctionDueDay: true, recordedByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    signoffs: {
        select: {
            id: true, packageId: true, groupCode: true, differenceMinor: true, signoffCode: true, signoffNote: true, signedByUserId: true,
            createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpTaxPackageSelect;

export const TAX_PACKAGE_FILE = {
    id: true, packageId: true, fileKind: true, fileSha256: true, byteLength: true, recordCount: true, taxFileBase64: true, createdAt: true,
} satisfies Prisma.ErpTaxPackageFileSelect;

// ─── filings: what goes to an authority, the profit tax and SAF-T among it ───

export const FILING_AUTHORITY = {
    id: true, taxpayerId: true, representativeRef: true, services: true, channel: true, credentialKind: true, delegationEvidenceRef: true, validFrom: true, validTo: true,
    status: true, requestedByUserId: true, activatedByUserId: true, activatedAt: true, lastCheckedAt: true, lastCheckOutcome: true, revokedAt: true,
    revokedByUserId: true, revocationCode: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpNapAuthoritySelect;

export const FILING_SCOPE = {
    id: true, bookId: true, filingService: true, revision: true, scopeDecision: true, effectiveFrom: true, effectiveTo: true, basisCode: true,
    scopeFactsJson: true, proofRef: true, proofSha256: true, rulesetVersion: true, rulesetHash: true, scopeStatus: true, statedByUserId: true,
    decidedByUserId: true, decidedAt: true, approvedAlone: true, createdAt: true,
} satisfies Prisma.ErpFilingScopeSelect;

export const FILING_OBLIGATION = {
    id: true, bookId: true, service: true, periodLabel: true, deadline: true, channel: true, status: true, authorityId: true, handedOffAt: true,
    handedOffByUserId: true, filingReference: true, filedOn: true, recordedByUserId: true, createdByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpFilingObligationSelect;

export const FILING_PACKET = {
    id: true, bookId: true, filingService: true, datasetKind: true, periodLabel: true, revision: true, packetStatus: true, rulesetVersion: true,
    rulesetHash: true, sourceHash: true, contentHash: true, contentJson: true, buildJson: true, findingsJson: true, blockerCount: true,
    warningCount: true, warningCodes: true, acceptedWarnings: true, contributorUserIds: true, preparedByUserId: true, submittedByUserId: true,
    submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, packetHash: true, amendsPacketId: true, amendmentBasis: true,
    settledOutcome: true, settledAt: true, closedCode: true, closedByUserId: true, closedAt: true, createdAt: true,
} satisfies Prisma.ErpFilingPacketSelect;

export const FILING_PACKET_PART = {
    id: true, packetId: true, partKind: true, partNo: true, partSha256: true, byteLength: true, recordCount: true, filingPartBase64: true,
    createdAt: true,
} satisfies Prisma.ErpFilingPacketPartSelect;

export const FILING_ATTEMPT = {
    id: true, bookId: true, filingId: true, packetId: true, packetHash: true, filingService: true, adapterCode: true, attemptChannel: true,
    attemptNo: true, attemptStatus: true, ownerUserId: true, authorityId: true, dispatchedAt: true, dispatchedByUserId: true, incomingNumber: true,
    receivedAt: true, settledAt: true, correctionDueDay: true, replacesAttemptId: true, createdByUserId: true, createdAt: true,
    events: {
        select: {
            id: true, attemptId: true, attemptVersion: true, eventKind: true, fromStatus: true, toStatus: true, occurredAt: true, acquisition: true,
            incomingNumber: true, signedSha256: true, timestampSha256: true, noticeSha256: true, outcomeCodes: true, ownerUserId: true,
            recordedByUserId: true, createdAt: true,
        },
        orderBy: { attemptVersion: 'asc' },
    },
} satisfies Prisma.ErpFilingAttemptSelect;

export const DUTY_RECORD = {
    id: true, bookId: true, dutyCode: true, periodLabel: true, recordNo: true, dutyState: true, authorityReference: true, doneOn: true,
    recordedByUserId: true, createdAt: true,
} satisfies Prisma.ErpDutyRecordSelect;

export const PROFIT_TAX_YEAR = {
    id: true, bookId: true, taxYear: true, citFactsJson: true, statedByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpCitYearSelect;

export const PROFIT_TAX_ENTRY = {
    id: true, bookId: true, taxYear: true, entryKind: true, entryCode: true, amountMinor: true, usedMinor: true, occurredOn: true, proofRef: true,
    proofSha256: true, citExplanation: true, entryStatus: true, statedByUserId: true, removedByUserId: true, removedAt: true, createdAt: true,
} satisfies Prisma.ErpCitEntrySelect;

export const PROFIT_TAX_COMPANY = {
    id: true, bookId: true, revision: true, citProfileJson: true, changedByUserId: true, createdAt: true,
} satisfies Prisma.ErpCitProfileSelect;

export const ACTIVITY_REPORT = {
    id: true, bookId: true, fiscalYear: true, revision: true, reportKind: true, formVersion: true, setId: true, setHash: true, statedFiguresJson: true,
    worksheetJson: true, worksheetHash: true, reportFindingsJson: true, blockerCount: true, reportStatus: true, preparedByUserId: true, submittedByUserId: true,
    submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, incomingNumber: true, filedOn: true, filedByUserId: true, proofRef: true,
    proofSha256: true, correctsReportId: true, correctionRequiredAt: true, keptCode: true, keptByUserId: true, keptAt: true, closedCode: true,
    closedByUserId: true, closedAt: true, createdAt: true,
} satisfies Prisma.ErpActivityReportSelect;

export const SAFT_PROFILE = {
    id: true, bookId: true, revision: true, saftProfileJson: true, changedByUserId: true, createdAt: true,
} satisfies Prisma.ErpSaftProfileSelect;

export const SAFT_PARTY = {
    id: true, bookId: true, partyKind: true, partyId: true, revision: true, saftPartyJson: true, changedByUserId: true, createdAt: true,
} satisfies Prisma.ErpSaftPartySelect;

export const SAFT_MAPPING = {
    id: true, bookId: true, mappingKind: true, sourceKey: true, targetCode: true, detailJson: true, revision: true, changedByUserId: true,
    createdAt: true,
} satisfies Prisma.ErpSaftMappingSelect;

// ─── closing: closing a month and a year ───

export const CLOSE_RUN = {
    id: true, bookId: true, periodId: true, periodCode: true, revision: true, currency: true, yearEnd: true, closeStatus: true, snapshotNo: true,
    frozenHash: true, frozenAt: true, frozenByUserId: true, startedByUserId: true, lockedByUserId: true, approvedAlone: true, lockedAt: true,
    lockedPeriodVersion: true, supersedesRunId: true, closedCode: true, closedByUserId: true, closedAt: true, createdAt: true,
    items: {
        select: {
            id: true, closeRunId: true, itemCode: true, itemKind: true, itemStatus: true, signedWatermark: true, signedReadingJson: true,
            signedByUserId: true, signedAt: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    snapshots: {
        select: {
            id: true, closeRunId: true, snapshotNo: true, frozenJson: true, frozenHash: true, differencesJson: true, frozenByUserId: true,
            createdAt: true,
        },
        orderBy: { snapshotNo: 'asc' },
    },
    adjustments: {
        select: {
            id: true, closeRunId: true, bookId: true, periodCode: true, adjustmentNo: true, adjustmentKind: true, contentJson: true,
            contentHash: true, reversesOn: true, evidenceReference: true, adjustmentStatus: true, journalId: true, reversalJournalId: true,
            proposedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, createdAt: true,
        },
        orderBy: { adjustmentNo: 'asc' },
    },
} satisfies Prisma.ErpCloseRunSelect;

export const CLOSE_IMPORT = {
    id: true, bookId: true, periodCode: true, sourceCode: true, revision: true, currency: true, balancesJson: true, pendingJson: true,
    pendingCount: true, evidenceReference: true, evidenceSha256: true, contentHash: true, importStatus: true, preparedByUserId: true,
    decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, createdAt: true,
} satisfies Prisma.ErpCloseImportSelect;

export const PERIOD_REOPENING = {
    id: true, bookId: true, periodId: true, periodCode: true, periodVersion: true, closeRunId: true, requestCode: true, evidenceReference: true,
    reopeningStatus: true, effectsJson: true, requestedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true,
    createdAt: true,
} satisfies Prisma.ErpPeriodReopeningSelect;

export const REPORTING_PROFILE = {
    id: true, bookId: true, fiscalYear: true, revision: true, framework: true, entitySize: true, auditRequired: true, activityStatus: true,
    groupPosition: true, componentsJson: true, evidenceReference: true, contentHash: true, profileStatus: true, preparedByUserId: true,
    decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, createdAt: true,
} satisfies Prisma.ErpReportingProfileSelect;

export const STATEMENT_MAPPING = {
    id: true, bookId: true, accountCode: true, revision: true, cashFlowLine: true, equityColumn: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpStatementMappingSelect;

export const STATEMENT_COMPARATIVE = {
    id: true, bookId: true, fiscalYear: true, revision: true, sourceCurrency: true, linesJson: true, evidenceReference: true, contentHash: true,
    comparativeStatus: true, preparedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, createdAt: true,
} satisfies Prisma.ErpStatementComparativeSelect;

export const STATEMENT_SET = {
    id: true, bookId: true, fiscalYear: true, revision: true, statementBasis: true, framework: true, currency: true, profileId: true,
    profileHash: true, closeRunIds: true, inputHash: true, statementsJson: true, comparativesJson: true, bridgeJson: true, unmappedJson: true,
    checksJson: true, differencesJson: true, priorSetId: true, blockerCount: true, contentHash: true, setStatus: true, preparedByUserId: true,
    submittedByUserId: true, submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, correctionRequiredAt: true,
    correctionReopeningId: true, closedCode: true, closedByUserId: true, closedAt: true, createdAt: true,
    signoffs: {
        select: {
            id: true, setId: true, signerRole: true, setContentHash: true, signedOn: true, evidenceReference: true, evidenceSha256: true,
            recordedByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    packages: {
        select: {
            id: true, bookId: true, fiscalYear: true, setId: true, packageNo: true, manifestJson: true, manifestHash: true, packageStatus: true,
            preparedByUserId: true, externalReference: true, filedOn: true, filedByUserId: true, closedCode: true, closedByUserId: true,
            closedAt: true, createdAt: true,
        },
        orderBy: { packageNo: 'asc' },
    },
} satisfies Prisma.ErpStatementSetSelect;

export const YEAR_INVENTORY = {
    id: true, bookId: true, fiscalYear: true, revision: true, inventoryKind: true, countedOn: true, countAreasJson: true, netSalesMinor: true,
    proofRef: true, proofSha256: true, inventoryStatus: true, statedByUserId: true, decidedByUserId: true, decidedAt: true, approvedAlone: true, createdAt: true,
} satisfies Prisma.ErpYearInventorySelect;

export const OWNER_DECISION = {
    id: true, bookId: true, fiscalYear: true, decisionNo: true, setId: true, setHash: true, resultMinor: true, allocationsJson: true, decidedOn: true,
    proofRef: true, proofSha256: true, decisionStatus: true, statedByUserId: true, removedByUserId: true, removedAt: true, createdAt: true,
} satisfies Prisma.ErpOwnerDecisionSelect;

// ─── bank ───

export const BANK_ACCOUNT = {
    id: true, bookId: true, accountLabel: true, identifierKind: true, bankIdentifier: true, currency: true, ledgerAccountId: true,
    accountStatus: true, closedAt: true, closedByUserId: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpBankAccountSelect;

export const STATEMENT_PROFILE = {
    id: true, bookId: true, profileLabel: true, mappingJson: true, mappingHash: true, profileStatus: true, createdByUserId: true, createdAt: true,
    updatedAt: true,
} satisfies Prisma.ErpBankStatementProfileSelect;

export const BANK_STATEMENT = {
    id: true, bookId: true, bankAccountId: true, statementSource: true, contentHash: true, profileId: true, mappingHash: true,
    fileSha256: true, feedConnectionId: true, periodFrom: true, periodTo: true, currency: true, openingMinor: true, closingMinor: true,
    creditMinor: true, debitMinor: true, lineCount: true, importedByUserId: true, createdAt: true,
} satisfies Prisma.ErpBankStatementSelect;

export const BANK_STATEMENT_LINE = {
    id: true, statementId: true, bankAccountId: true, lineNo: true, bookingDay: true, valueDay: true, signedMinor: true, currency: true,
    externalTransactionId: true, paymentReference: true, balanceAfterMinor: true, bankNarrative: true, payerText: true, payerIdentifier: true,
    originalLineText: true, lineState: true, reviewCode: true, candidateMovementId: true, movementId: true, identityDecision: true,
    decidedByUserId: true, decidedAt: true, createdAt: true,
} satisfies Prisma.ErpBankStatementLineSelect;

export const BANK_MOVEMENT = {
    id: true, bookId: true, bankAccountId: true, firstLineId: true, firstSource: true, bookingDay: true, valueDay: true, signedMinor: true,
    currency: true, externalTransactionId: true, paymentReference: true, duplicateOfMovementId: true, duplicateByUserId: true, duplicateAt: true,
    createdAt: true,
} satisfies Prisma.ErpBankMovementSelect;

export const BANK_MATCH = {
    id: true, bookId: true, matchStatus: true, proposalSource: true, proposedByUserId: true, reasonCodes: true, matchScore: true, entryDay: true,
    currency: true, bookMinor: true, fiscalReceiptRef: true, matchNote: true, decidedByUserId: true, decidedAt: true, decidedAlone: true,
    rejectionCode: true, journalId: true, unmatchCode: true, unmatchDay: true, unmatchRequestedByUserId: true, unmatchRequestedAt: true,
    unmatchedByUserId: true, unmatchedAt: true, unmatchedAlone: true, reversalJournalId: true, returnedByMatchId: true, createdAt: true,
    movements: {
        select: {
            id: true, matchId: true, movementId: true, position: true, takenMinor: true, rate: true, bookMinor: true, createdAt: true,
        },
        orderBy: { position: 'asc' },
    },
    targets: {
        select: {
            id: true, matchId: true, position: true, targetKind: true, signedMinor: true, openItemId: true, customerId: true, supplierId: true,
            accountId: true, documentRef: true, returnsMatchId: true, createdAt: true,
        },
        orderBy: { position: 'asc' },
    },
} satisfies Prisma.ErpBankMatchSelect;

// ─── payments: whom the workspace pays, and its cash ───

export const PAYEE = {
    id: true, bookId: true, payeeKind: true, supplierId: true, payeeLegalName: true, payeeAccountNumber: true, payeeBic: true, payeeStatus: true,
    verifyMethod: true, verifyEvidenceRef: true, payeeRejectCode: true, decidedByUserId: true, decidedAt: true, retireCode: true,
    retiredByUserId: true, retiredAt: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpPayeeSelect;

export const PAYMENT_LIMIT = {
    id: true, bookId: true, bankAccountId: true, limitRevision: true, debtorBic: true, instructionMaxMinor: true, batchMaxMinor: true,
    dayMaxMinor: true, secondApproverFromMinor: true, approvalDays: true, limitStatus: true, proposedByUserId: true, decidedByUserId: true,
    decidedAt: true, withdrawnByUserId: true, withdrawnAt: true, createdAt: true,
} satisfies Prisma.ErpPaymentLimitSelect;

export const PAYMENT_OBLIGATION = {
    id: true, bookId: true, obligationKind: true, obligationSource: true, sourceKey: true, sourceRevision: true, obligationLabel: true, payeeId: true,
    ledgerAccountId: true, amountMinor: true, currency: true, napPaymentCode: true, dueDay: true, filingId: true, obligationStatus: true, createdByUserId: true,
    decidedByUserId: true, decidedAt: true, withdrawnByUserId: true, withdrawnAt: true, createdAt: true,
} satisfies Prisma.ErpPaymentObligationSelect;

export const PAYMENT_BATCH = {
    id: true, bookId: true, bankAccountId: true, batchNumber: true, batchKind: true, currency: true, executionDay: true, batchStatus: true,
    revision: true, contentHash: true, totalMinor: true, lineCount: true, preparedByUserIds: true, createdByUserId: true, limitId: true,
    requiredApprovals: true, submittedByUserId: true, submittedAt: true, approvedAt: true, approvalExpiresAt: true, releasedByUserId: true,
    releasedAt: true, cancelledByUserId: true, cancelledAt: true, cancelCode: true, createdAt: true,
    instructions: {
        select: {
            id: true, bookId: true, batchId: true, position: true, itemKind: true, openItemId: true, obligationId: true, payeeId: true,
            amountMinor: true, currency: true, endToEndRef: true, remittanceText: true, lineState: true, stateCode: true, providerLineRef: true,
            lastNoticeAt: true, holdOwnerUserId: true, settledMatchId: true, settledAt: true, retryOfInstructionId: true, createdAt: true,
            notices: {
                select: {
                    id: true, instructionId: true, noticeSource: true, noticeKey: true, noticeState: true, noticeCode: true, noticeAt: true,
                    noticeEvidenceRef: true, outcome: true, payloadHash: true, recordedByUserId: true, createdAt: true,
                },
                orderBy: { id: 'asc' },
            },
        },
        orderBy: { position: 'asc' },
    },
    approvals: {
        select: {
            id: true, batchId: true, revision: true, decision: true, contentHash: true, approverUserId: true, returnCode: true, decidedAt: true,
            createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    dispatches: {
        select: {
            id: true, batchId: true, channel: true, provider: true, fileFormat: true, environment: true, messageRef: true, contentHash: true,
            fileSha256: true, dispatchState: true, refusalCode: true, providerBatchRef: true, sentByUserId: true, answeredAt: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpPaymentBatchSelect;

export const CASH_BOX = {
    id: true, bookId: true, boxLabel: true, currency: true, ledgerAccountId: true, custodianUserId: true, previousCustodianUserId: true,
    custodianSince: true, custodianChangedByUserId: true, boxStatus: true, closedAt: true, closedByUserId: true, createdByUserId: true,
    createdAt: true,
} satisfies Prisma.ErpCashBoxSelect;

export const CASH_VOUCHER = {
    id: true, bookId: true, cashBoxId: true, voucherNumber: true, voucherKind: true, amountMinor: true, currency: true, voucherDay: true,
    counterAccountId: true, documentRef: true, fiscalReceiptRef: true, voucherMemo: true, voucherStatus: true, voucherRejectCode: true,
    journalId: true, createdByUserId: true, decidedByUserId: true, decidedAt: true, createdAt: true,
} satisfies Prisma.ErpCashVoucherSelect;

export const CASH_COUNT = {
    id: true, bookId: true, cashBoxId: true, countDay: true, denominationsJson: true, countedMinor: true, expectedMinor: true, varianceMinor: true,
    currency: true, countNote: true, countedByUserId: true, keeperUserId: true, countStatus: true, varianceCode: true, varianceAccountId: true,
    journalId: true, reviewedByUserId: true, reviewedAt: true, createdAt: true,
} satisfies Prisma.ErpCashCountSelect;

// ─── employment ───

export const EMPLOYMENT = {
    id: true, bookId: true, employeeId: true, employmentNumber: true, status: true, scheduledStartOn: true, registeredStartOn: true,
    actualStartOn: true, endedOn: true, timeZone: true, accountUserId: true, restrictedAt: true, restrictionBasis: true, restrictedByUserId: true,
    createdByUserId: true, createdAt: true, updatedAt: true,
    contractVersions: {
        select: {
            id: true, employmentId: true, revision: true, changeKind: true, correctsVersionId: true, signedOn: true, effectiveFrom: true,
            positionTitle: true, occupationCode: true, contractBasis: true, termEndsOn: true, workDays: true, dailyMinutes: true, startMinute: true,
            breakMinutes: true, annualLeaveDays: true, registerBasis: true, activityCode: true, workplaceCode: true, hoursBasis: true,
            baseSalary: true, salaryCurrency: true, contentHash: true, createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
    events: {
        select: {
            id: true, employmentId: true, eventKind: true, contractVersionId: true, occurredOn: true, effectiveOn: true, submitBy: true,
            correctBy: true, terminationGround: true, status: true, escalationReference: true, escalatedByUserId: true, escalatedAt: true,
            prescriptionNumber: true, prescriptionOn: true, prescriptionByUserId: true, prescriptionAt: true, createdByUserId: true, createdAt: true, updatedAt: true,
        },
        orderBy: { id: 'asc' },
    },
    leaveEntries: {
        select: {
            id: true, employmentId: true, entryKind: true, days: true, entryOn: true, absenceId: true, createdByUserId: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpEmploymentSelect;

export const EMPLOYMENT_SUBMISSION = {
    id: true, employmentId: true, eventId: true, attempt: true, submissionKind: true, correctsSubmissionId: true, contractVersionId: true,
    status: true, registerPayload: true, payloadHash: true, submitBy: true, preparedByUserId: true, validatedAt: true, approvedByUserId: true,
    approvedAt: true, authorityId: true, handedOffByUserId: true, handedOffAt: true, portalReference: true, receivedOn: true, protocolReference: true,
    protocolOn: true, protocolSha256: true, resultRecordedAt: true, resultByUserId: true, outcomeCode: true, registerRefusalText: true,
    remediateBy: true, employeeCopyOn: true, employeeCopyByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpEmploymentSubmissionSelect;

export const SHIFT = {
    id: true, employmentId: true, shiftKind: true, shiftStatus: true, workedOn: true, startsAt: true, endsAt: true, breakMinutes: true,
    overtimeMinutes: true, plannedShiftId: true, recordedByUserId: true, approvedByUserId: true, approvedAt: true, voidedByUserId: true,
    voidedAt: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpShiftSelect;

// ─── absence ───

export const ABSENCE = {
    id: true, employmentId: true, absenceKind: true, absenceStatus: true, startsOn: true, endsOn: true, workingDays: true, requestedByUserId: true,
    decidedByUserId: true, decidedAt: true, cancelledByUserId: true, cancelledAt: true, medicalCertificateRef: true, medicalNote: true,
    createdAt: true, updatedAt: true,
} satisfies Prisma.ErpAbsenceSelect;

export const TIME_MONTH = {
    id: true, bookId: true, periodCode: true, revision: true, approvalStatus: true, contentHash: true, approvedByUserId: true, approvedAt: true,
    reopenCause: true, reopenedByUserId: true, reopenedAt: true,
    lines: {
        select: {
            id: true, approvalId: true, employmentId: true, payCode: true, minutes: true, days: true, adjustedMinutes: true, adjustedDays: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpTimeMonthApprovalSelect;

export const LABOUR_RECORD = {
    id: true, employmentId: true, recordKind: true, subjectKey: true, recordNo: true, labourFacts: true, recordedByUserId: true, recordedAt: true,
} satisfies Prisma.ErpLabourRecordSelect;

export const SICK_DOCUMENT = {
    id: true, bookId: true, employmentId: true, absenceId: true, documentKind: true, documentStatus: true, presentedOn: true, dueOn: true,
    sickDocumentDetails: true, sickDocumentHash: true, insuredServiceStatement: true, serviceStatedByUserId: true, serviceStatedAt: true,
    sickHoldReference: true, heldByUserId: true, heldAt: true, releasedByUserId: true, releasedAt: true, withdrawalCode: true,
    withdrawnByUserId: true, withdrawnAt: true, recordedByUserId: true, createdAt: true,
} satisfies Prisma.ErpSickDocumentSelect;

export const SICK_PAY_MANDATE = {
    id: true, bookId: true, signerUserId: true, evidenceReference: true, evidenceSha256: true, validFrom: true, validTo: true,
    requestedByUserId: true, activatedByUserId: true, activatedAt: true, revokedByUserId: true, revokedAt: true, revocationCode: true,
    createdAt: true,
} satisfies Prisma.ErpNoiMandateSelect;

export const SICK_PAY_CHANGE = {
    id: true, bookId: true, employmentId: true, documentId: true, receivedOn: true, dueOn: true, benefitChangeDetails: true, changeHash: true,
    changeStatus: true, recordedByUserId: true, withdrawnByUserId: true, withdrawnAt: true, createdAt: true,
} satisfies Prisma.ErpBenefitChangeSelect;

export const SICK_PAY_CERTIFICATE = {
    id: true, bookId: true, employmentId: true, documentId: true, annex: true, recordCode: true, sequence: true, aboutCertificateId: true,
    changeId: true, certificatePayload: true, contentHash: true, sourceHash: true, warningCodes: true, acceptedWarnings: true, dueOn: true, certificateStatus: true,
    preparedByUserId: true, submittedByUserId: true, submittedAt: true, decidedByUserId: true, decidedAt: true, discardCode: true,
    certificateResult: true, resultCodes: true, acceptedReference: true, resultAt: true, refileDueDay: true, createdAt: true,
} satisfies Prisma.ErpNoiCertificateSelect;

// ─── payroll ───

export const PAYROLL_EMPLOYER = {
    id: true, bookId: true, profileNumber: true, effectiveFrom: true, activityCode: true, workAccidentBp: true, floorsJson: true, overtimeBp: true,
    holidayBp: true, nightPerHourMilli: true, sourceReference: true, contentHash: true, profileStatus: true, preparedByUserId: true, preparedAt: true,
    decidedByUserId: true, decidedAt: true,
} satisfies Prisma.ErpPayrollEmployerProfileSelect;

export const OVERTIME_AGREEMENT = {
    id: true, bookId: true, agreementNumber: true, fromYear: true, yearHours: true, sourceReference: true, agreementStatus: true, preparedByUserId: true,
    preparedAt: true, decidedByUserId: true, decidedAt: true,
} satisfies Prisma.ErpOvertimeAgreementSelect;

export const PAYROLL_POSTING = {
    id: true, bookId: true, mapNumber: true, wagesExpenseAccountId: true, contributionsExpenseAccountId: true, netPayAccountId: true,
    incomeTaxAccountId: true, stateInsuranceAccountId: true, supplementaryPensionAccountId: true, professionalPensionAccountId: true,
    healthInsuranceAccountId: true, netDeductionsAccountId: true, voucherTaxAccountId: true, preparedByUserId: true, preparedAt: true,
} satisfies Prisma.ErpPayrollPostingMapSelect;

export const PAYROLL_RULES_REVIEW = {
    id: true, bookId: true, rulesetCode: true, rulesetHash: true, verdict: true, evidenceReference: true, reviewedByUserId: true, reviewedAt: true,
} satisfies Prisma.ErpPayrollRuleReviewSelect;

export const PAY_TERMS = {
    id: true, employmentId: true, effectiveFrom: true, termsNumber: true, workerKind: true, labourCategory: true, pensionCohort: true,
    sourceReference: true, recordedByUserId: true, recordedAt: true,
} satisfies Prisma.ErpPayTermsSelect;

export const PAY_COMPONENT = {
    id: true, employmentId: true, componentKind: true, componentLabel: true, componentAmount: true, fromPeriod: true, toPeriod: true,
    sourceReference: true, componentStatus: true, recordedByUserId: true, recordedAt: true, endedByUserId: true, endedAt: true,
} satisfies Prisma.ErpPayComponentSelect;

export const PAY_RUN = {
    id: true, bookId: true, periodCode: true, runKind: true, runNumber: true, sequence: true, originalRunId: true, runStatus: true, accrualOn: true,
    paymentOn: true, withholdingOn: true, rulesetCode: true, rulesetHash: true, rulesJson: true, ruleReviewId: true, profileId: true,
    postingMapId: true, profileJson: true, timeRevision: true, timeContentHash: true, engineVersion: true, inputsHash: true, resultsHash: true,
    peopleCount: true, isolatedCount: true, totalsJson: true, preparedByUserId: true, preparedAt: true, submittedByUserId: true, submittedAt: true,
    decidedByUserId: true, decidedAt: true, discardCode: true, postedJournalId: true, postedAt: true, postedByUserId: true, runNote: true,
    specialistNote: true, approverEnteredPay: true, isolatedAcknowledged: true, smallGroupAcknowledged: true,
    obligations: {
        select: {
            id: true, runId: true, liability: true, dueOn: true, employerMinor: true, employeeMinor: true, amountMinor: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpPayRunSelect;

export const PAYSLIP = {
    id: true, runId: true, employmentId: true, slipStatus: true, isolationCode: true, frozenInput: true, inputHash: true, payslipFigures: true,
    payslipDelta: true, figuresHash: true, createdAt: true,
} satisfies Prisma.ErpPayslipSelect;

export const RELIEF_STATEMENT = {
    id: true, employmentId: true, effectiveFrom: true, statementNumber: true, reliefFacts: true, sourceReference: true, recordedByUserId: true, recordedAt: true,
} satisfies Prisma.ErpReliefStatementSelect;

// ─── declarations: what insurance and income tax ask about pay ───

export const DECLARATION_EMPLOYER = {
    id: true, bookId: true, activityRow: true, employerFilingDetails: true, updatedByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpDeclarationEmployerDetailSelect;

export const INSURED_PERSON = {
    id: true, employmentId: true, detailKind: true, insuredDetails: true, detailHash: true, updatedByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpInsuredPersonDetailSelect;

export const DECLARATION = {
    id: true, bookId: true, declarationKind: true, periodLabel: true, sequence: true, declarationStatus: true, settledOutcome: true, settledAt: true,
    dueOn: true, sourceHash: true, contentHash: true, rulesCode: true, rulesHash: true, sourceRunIds: true, peopleCount: true, recordCount: true,
    columnCount: true, findingsJson: true, blockerCount: true, warningCodes: true, acceptedWarnings: true, increaseBasis: true,
    permissionReference: true, preparedByUserId: true, submittedByUserId: true, submittedAt: true, decidedByUserId: true, decidedAt: true,
    discardCode: true, createdAt: true,
    records: {
        select: {
            id: true, declarationId: true, employmentId: true, recordPosition: true, recordCode: true, recordPayload: true, recordHash: true,
            recordResult: true, resultCodes: true, acceptedReference: true, resultAt: true, createdAt: true,
        },
        orderBy: { recordPosition: 'asc' },
    },
    columns: {
        select: {
            id: true, declarationId: true, columnPosition: true, columnCode: true, paymentCode: true, columnMonth: true, columnDay: true,
            columnPayload: true, columnHash: true, columnResult: true, resultCodes: true, acceptedReference: true, resultAt: true, createdAt: true,
        },
        orderBy: { columnPosition: 'asc' },
    },
    liabilities: {
        select: {
            id: true, declarationId: true, liability: true, amountMinor: true, dueOn: true, createdAt: true,
        },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ErpDeclarationSelect;

export const DECLARATION_DISPUTE = {
    id: true, bookId: true, declarationKind: true, periodLabel: true, openCode: true, openedByUserId: true, openedAt: true, closeCode: true,
    disputeNote: true, closedByUserId: true, closedAt: true,
} satisfies Prisma.ErpDeclarationDisputeSelect;

export const DECLARATION_ATTEMPT = {
    id: true, bookId: true, attemptService: true, declarationId: true, certificateId: true, attemptNo: true, attemptStatus: true, contentHash: true,
    adapterCode: true, attemptChannel: true, ownerUserId: true, authorityId: true, dispatchedAt: true, dispatchedByUserId: true, incomingNumber: true,
    receivedAt: true, settledAt: true, refileDueDay: true, replacesAttemptId: true, createdByUserId: true, createdAt: true,
    events: {
        select: {
            id: true, attemptId: true, attemptVersion: true, eventKind: true, fromStatus: true, toStatus: true, occurredAt: true, acquisition: true,
            incomingNumber: true, signedSha256: true, noticeSha256: true, outcomeCodes: true, ownerUserId: true, recordedByUserId: true,
            createdAt: true,
        },
        orderBy: { attemptVersion: 'asc' },
    },
} satisfies Prisma.ErpDeclarationAttemptSelect;

export const DECLARATION_PROTOCOL = {
    id: true, attemptId: true, protocolSha256: true, protocolMediaType: true, byteLength: true, protocolBase64: true, recordedByUserId: true,
    createdAt: true,
} satisfies Prisma.ErpDeclarationProtocolSelect;

export const OFFICIAL_FILE = {
    id: true, bookId: true, fileSubject: true, subjectId: true, layoutCode: true, layoutSha256: true, writerCode: true, contentHash: true, officialName: true,
    fileSha256: true, byteLength: true, officialFileBase64: true, producedByUserId: true, producedAt: true,
} satisfies Prisma.ErpOfficialFileSelect;

export const YEAR_SETTLEMENT = {
    id: true, bookId: true, employeeId: true, taxYear: true, revision: true, settlementStatus: true, mainEmployer: true, yearFacts: true, yearFigures: true,
    sourceHash: true, contentHash: true, rulesCode: true, warningCodes: true, acceptedWarnings: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true,
    discardCode: true, differenceDone: true, differenceOn: true, differenceEvidence: true, differenceByUserId: true, differenceRecordedAt: true,
} satisfies Prisma.ErpYearSettlementSelect;

export const YEAR_STATEMENT = {
    id: true, bookId: true, taxYear: true, sequence: true, statementStatus: true, statementRows: true, peopleCount: true, contentHash: true, warningCodes: true,
    acceptedWarnings: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true, discardCode: true, statementResult: true,
    resultReference: true, resultOn: true, resultByUserId: true,
} satisfies Prisma.ErpYearStatementSelect;

// ─── salary-accounts ───

export const STATUTORY_RECORD = {
    id: true, employeeId: true, statutoryName: true, identifierKind: true, personalIdentifier: true, bankIban: true, createdByUserId: true,
    updatedByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpEmployeeStatutoryRecordSelect;

export const SALARY_INSTRUCTION = {
    id: true, runId: true, employmentId: true, instructionKey: true, instructionStatus: true, payOn: true, instructionAmount: true,
    instructionIban: true, instructionPayee: true, withdrawalCode: true, withdrawnByUserId: true, withdrawnAt: true, createdAt: true,
} satisfies Prisma.ErpSalaryInstructionSelect;

// ─── a company that moves to ERP ───

export const REHEARSAL_WORKSPACE = { id: true, markedByUserId: true, createdAt: true } satisfies Prisma.ErpRehearsalWorkspaceSelect;

export const MIGRATION_PACK = {
    id: true, bookId: true, packNo: true, contract: true, sourceLabel: true, sourceExportedAt: true, cutoverDay: true, sourceCurrency: true,
    packStatus: true, manifestJson: true, manifestHash: true, signedByUserId: true, signedAt: true, readingJson: true, readingHash: true,
    acceptedByUserId: true, acceptedAt: true, approvedAlone: true, withdrawnByUserId: true, withdrawnAt: true, withdrawnCode: true,
    createdByUserId: true, createdAt: true,
    parts: {
        select: {
            id: true, packId: true, bookId: true, rowKind: true, rowCount: true, controlJson: true, partHash: true, partStatus: true, loadedThrough: true,
            loadedByUserId: true, loadedAt: true, approvedByUserId: true, approvedAt: true, targetId: true, createdAt: true,
        },
        orderBy: { rowKind: 'asc' },
    },
} satisfies Prisma.ErpMigrationPackSelect;

export const MIGRATION_ROW = {
    id: true, partId: true, bookId: true, rowKind: true, lineNo: true, sourceId: true, migrationContent: true, rowStatus: true, outcomeCode: true,
    targetType: true, targetId: true, setAsideCode: true, setAsideByUserId: true, setAsideAt: true, createdAt: true,
} satisfies Prisma.ErpMigrationRowSelect;

export const PAYROLL_HISTORY_MONTH = {
    id: true, bookId: true, packId: true, rowId: true, employmentId: true, periodCode: true, historyFigures: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpPayrollHistoryMonthSelect;

export const PARALLEL_RUN = {
    id: true, bookId: true, periodId: true, periodCode: true, runStatus: true, formerSystemLabel: true, openedByUserId: true, signedOffByUserId: true,
    signedOffAt: true, approvedAlone: true, certificateJson: true, certificateHash: true, abandonedAt: true, createdAt: true,
    checks: {
        select: {
            id: true, runId: true, bookId: true, checkKind: true, revision: true, formerFiguresJson: true, erpFiguresJson: true, checkResult: true,
            contentHash: true, evidenceReference: true, recordedByUserId: true, createdAt: true,
            variances: {
                select: {
                    id: true, runId: true, checkId: true, lineCode: true, formerAmount: true, erpAmount: true, differenceAmount: true, varianceStatus: true,
                    causeCode: true, evidenceReference: true, explainedByUserId: true, explainedAt: true, createdAt: true,
                },
                orderBy: { lineCode: 'asc' },
            },
        },
        orderBy: [{ checkKind: 'asc' }, { revision: 'asc' }],
    },
} satisfies Prisma.ErpParallelRunSelect;

export const PARALLEL_CERTIFICATE = {
    id: true, bookId: true, periodCode: true, certificateJson: true, certificateHash: true, takenByUserId: true, createdAt: true,
} satisfies Prisma.ErpParallelCertificateSelect;

export const CUTOVER_DRILL = {
    id: true, bookId: true, drillKind: true, drillOutcome: true, startedAt: true, finishedAt: true, measuresJson: true, evidenceReference: true,
    attemptId: true, recordedByUserId: true, reviewedByUserId: true, reviewedAt: true, reviewOutcome: true, approvedAlone: true, createdAt: true,
} satisfies Prisma.ErpCutoverDrillSelect;

export const CUTOVER = {
    id: true, bookId: true, cutoverNo: true, cutoverDay: true, cutoverStatus: true, formerSystemLabel: true, withCrm: true, setupKind: true, certificateId: true,
    freezeJson: true, freezeHash: true, frozenByUserId: true, frozenAt: true, endedByUserId: true, endedAt: true, endedCode: true, createdByUserId: true,
    createdAt: true,
    domains: {
        select: {
            id: true, cutoverId: true, bookId: true, domain: true, domainState: true, nativeFrom: true, nativeByUserId: true, nativeAt: true,
            returnedByUserId: true, returnedAt: true, returnedCode: true, createdAt: true,
        },
        orderBy: { domain: 'asc' },
    },
    items: {
        select: {
            id: true, cutoverId: true, bookId: true, itemCode: true, itemSubject: true, itemStatus: true, systemChecked: true, evidenceReference: true,
            validUntil: true, ownerUserId: true, backupUserId: true, formerLastNumber: true, taskId: true, answeredByUserId: true, answeredAt: true,
            createdAt: true,
        },
        orderBy: [{ itemCode: 'asc' }, { itemSubject: 'asc' }],
    },
    signatures: { select: { id: true, cutoverId: true, capacity: true, signedHash: true, signedByUserId: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ErpCutoverSelect;

export const NUMBER_FLOOR = { id: true, bookId: true, floorNumber: true, floorCause: true, causeId: true, createdAt: true } satisfies Prisma.ErpNumberFloorSelect;

export const LOST_EFFECT = {
    id: true, holdId: true, bookId: true, effectKind: true, effectReference: true, sourceReference: true, documentNumber: true, happenedOn: true,
    effectState: true, settledCode: true, settledTargetId: true, evidenceReference: true, settledByUserId: true, settledAt: true, recordedTargetId: true,
    recordedByUserId: true, recordedAt: true, createdAt: true,
} satisfies Prisma.ErpLostEffectSelect;

// ─── how the values are written ───

/** The columns that hold a date without a time. The guard holds the list against the schema's `@db.Date`. */
export const DATE_ONLY: ReadonlySet<string> = new Set([
    'accrualOn', 'acquiredDay', 'acquiredOn', 'actualStartOn', 'adjustmentDay', 'allocationDay', 'alternativeRegimeFrom', 'alternativeRegimeTo', 'answeredOn', 'asOfDay', 'bookingDay',
    'cancelProtocolDay', 'columnDay', 'correctBy', 'correctionDueDay', 'countDay', 'countedOn', 'cutoverDay', 'deadline', 'decidedOn', 'differenceOn', 'disposedOn', 'documentDate', 'documentDay', 'doneOn', 'dueDay', 'dueOn',
    'effectiveFrom', 'effectiveOn', 'effectiveTo', 'employeeCopyOn', 'endedOn', 'endsOn', 'entryDate', 'entryDay', 'entryOn', 'eurRateDay',
    'executionDay', 'expectedDay', 'expiryDay', 'filedOn', 'fromDay', 'happenedOn', 'inServiceOn', 'issueDay', 'lastEntryDay', 'nativeFrom', 'occurredDay', 'occurredOn', 'openingDay', 'orderedDay', 'outcomeDay', 'payOn',
    'paymentOn', 'periodFrom', 'periodTo', 'prescriptionOn', 'presentedOn', 'protocolDay', 'protocolOn', 'receivedOn', 'refileDueDay', 'registeredStartOn', 'remediateBy', 'resultOn',
    'reversesOn', 'scheduledStartOn', 'signedOn', 'startsOn', 'submitBy', 'taxPointDay', 'termEndsOn', 'unmatchDay', 'validFrom', 'validTo', 'validUntil',
    'valueDay', 'voucherDay', 'withholdingOn', 'workedOn',
]);

/** Where a name of that list is an instant: who wrote a warehouse's stock changes at a minute. */
export const INSTANTS: ReadonlySet<string> = new Set(['authorities.validFrom', 'authorities.validTo']);

/** Encrypted text that holds a JSON document. */
export const DOCUMENTS: ReadonlySet<string> = new Set([
    'certificatePayload', 'columnPayload', 'differenceEvidence', 'frozenInput', 'historyFigures', 'insuredDetails', 'insuredServiceStatement', 'labourFacts', 'migrationContent',
    'payslipDelta', 'payslipFigures', 'recordPayload', 'registerPayload', 'reliefFacts', 'sickDocumentDetails', 'statementRows', 'yearFacts', 'yearFigures',
]);

/** A stored row as the export writes it. */
export const plainRow = rowWriter({ dateOnly: DATE_ONLY, instants: INSTANTS, documents: DOCUMENTS });
