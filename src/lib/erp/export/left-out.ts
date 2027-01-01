/**
 * What ERP's owner export leaves out, and why (#6956). Every model of ERP's schema is either
 * read by a record of `inflect-erp-export/2` (`./shapes.ts`) or named here, and so is every
 * column of a model that is read. `tests/guards/erp-export-covers-the-schema.test.ts` holds
 * both lists against the schema.
 *
 * The rule for a new table: what a company would miss belongs in the export. A secret, a
 * setting of who may do what here, a queue and what ERP works out by itself do not.
 */

export const MODELS_LEFT_OUT: Readonly<Record<string, string>> = {
    ErpBankFeedConnection: "The connection to a bank, with its token. The statements it brought are in `bank`.",
    ErpBankFeedCheckpoint: 'How far that connection has read.',
    ErpBankApprovalSetting: 'Whether one person may decide a bank match here. Who decided is in each match.',
    ErpCloseApproverSetting: 'Whether a second person approves here. Who approved is in each closing.',
    ErpFilingApproverSetting: 'Whether a second person approves here. Who approved is in each filing.',
    ErpTaxApproverSetting: 'Whether a second person approves here. Who approved is in each package.',
    ErpCorrectionApprovalRule: 'Whether a second person approves a correction here. Who posted one is in its journal.',
    ErpPurchasingPolicy: 'The tolerances a bill is matched with here. Those a match used are in the match.',
    ErpCostEvent: 'Movements that wait to be valued. The movements are in `stock`, and what each was valued at in `stock-value`.',
    ErpCostingState: 'How far the valuing of the stock has come. What was valued is in `stock-value`.',
    ErpStockExportPart: 'A working copy while the files of an audit export are built, emptied once they are stored.',
    ErpReferenceRateRead: 'When the published rates were read. They are the same for everybody.',
    ErpReferenceRate: 'The rates the European Central Bank publishes, the same for everybody. The one a bill was booked at is in the bill.',
    ErpImportBatch: 'What an import did with each line. The records it made are in the export.',
};

/** The workspace's id, the count that guards an edit, and what keeps a repeated request from being carried out twice. */
export const COLUMNS_LEFT_OUT_EVERYWHERE: readonly string[] = ['tenantId', 'version', 'commandId', 'commandHash'];

const SEARCHED_BY = 'The name beside it, in the letters a search compares.';
const REPEATED = 'Keeps a repeated request from being carried out twice.';
const LOOKED_UP_BY = 'Finds an equal value without opening it. The value itself is beside it.';
const LAST_LETTERS = 'The last letters of the number beside it.';
const IN_THE_STORE = "Where the file lies in this installation's store. The file is handed out by the record's id.";
const OF_A_SECRET = 'About the secret with which this installation signs in at the tax authority.';
const SEALED_HERE = 'A seal that only this installation can check. What it seals is beside it.';
const BALANCE = 'How ERP finds a balance: the warehouse, bin, item, lot and serial beside it.';

export const COLUMNS_LEFT_OUT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    ErpCustomer: { legalNameKey: SEARCHED_BY },
    ErpSupplier: { legalNameKey: SEARCHED_BY },
    ErpItem: { itemLabelKey: SEARCHED_BY },
    ErpCrmMapping: { commandFingerprint: REPEATED },
    ErpJournal: { commandKey: REPEATED },
    ErpEmployment: { createKey: REPEATED },
    ErpSalesOrder: { closeCommandId: REPEATED, closeCommandHash: REPEATED },
    ErpSupplierBill: { fileRecordId: IN_THE_STORE, fileStorageKey: IN_THE_STORE, billNumberKey: SEARCHED_BY, payeeIbanHash: 'Only this installation can compare it. The last letters of the account are beside it.' },
    ErpBankAccount: { bankIdentifierHash: LOOKED_UP_BY, bankIdentifierTail: LAST_LETTERS },
    ErpBankStatement: { statementKey: REPEATED },
    ErpBankStatementLine: { payerIdentifierHash: LOOKED_UP_BY, payerIdentifierTail: LAST_LETTERS },
    ErpBankStatementProfile: { profileLabelKey: SEARCHED_BY },
    ErpEmployeeStatutoryRecord: { personalIdentifierHash: LOOKED_UP_BY },
    ErpSickDocument: { sickNumberHash: LOOKED_UP_BY },
    ErpDeclarationRecord: { recordKeyHash: LOOKED_UP_BY },
    ErpNoiCertificate: { keyHash: LOOKED_UP_BY, accountHash: LOOKED_UP_BY },
    ErpMigrationPack: { createKey: REPEATED, createFingerprint: REPEATED },
    ErpMigrationRow: { rowHash: LOOKED_UP_BY },
    ErpPayrollHistoryMonth: { figuresHash: LOOKED_UP_BY },
    ErpParallelRun: { createKey: REPEATED, certificateSeal: SEALED_HERE },
    ErpParallelCertificate: { certificateSeal: SEALED_HERE },
    ErpCutoverDrill: { createKey: REPEATED },
    ErpCutover: { createKey: REPEATED, createFingerprint: REPEATED },
    ErpPayee: { payeeAccountHash: LOOKED_UP_BY, payeeAccountTail: LAST_LETTERS },
    ErpPaymentApproval: { approvalSeal: 'A seal that only this installation can check. Who approved what, and when, is beside it.' },
    ErpNapAuthority: { secretRef: OF_A_SECRET, activationCodeHash: OF_A_SECRET, activationCodeExpiresAt: OF_A_SECRET },
    ErpStockMovementLine: { balanceKey: BALANCE },
    ErpStockBalance: { balanceKey: BALANCE },
    ErpStockReservation: { balanceKey: BALANCE },
    ErpStockExport: { progressJson: 'How far its files are built, and what was read when it was opened. Both are in its manifest.' },
    ErpStockExportFile: { fileStorageKey: IN_THE_STORE },
};
