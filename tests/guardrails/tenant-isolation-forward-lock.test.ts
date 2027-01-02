/**
 * Tenant-model isolation FORWARD-LOCK (extends H5 / GAP-1).
 *
 * \`rls-coverage.test.ts\` DB-verifies that every tenant-scoped model carries
 * the canonical RLS policy triple + FORCE — a STRUCTURAL proof (shape). This
 * ratchet adds the BEHAVIOURAL axis (conduct): every tenant-scoped model must
 * be CLASSIFIED as either
 *   • ISOLATION_TESTED — it has a dedicated two-tenant behavioural test that
 *     drives the real usecases/repos under two tenant contexts and proves a
 *     tenant-B caller cannot read/mutate tenant-A rows (file must exist); or
 *   • ISOLATION_BASELINE — a snapshot of the models that pre-date this lock,
 *     currently proven only structurally by rls-coverage. A dedicated
 *     behavioural test is a tracked follow-up.
 *
 * The forward-lock: a NEWLY-ADDED tenant model appears in neither set, so CI
 * FAILS until it is triaged — pushing new subsystems toward a real two-tenant
 * behavioural test by construction. See docs/new-subsystem-checklist.md.
 *
 * Structural certifies shape; behavioural certifies conduct. This platform
 * now enforces both.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseSchemaModels } from "../helpers/prisma-schema-models";

const ROOT = path.resolve(__dirname, "../..");
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));

/** Models with a dedicated two-tenant BEHAVIOURAL isolation test. */
const ISOLATION_TESTED: Readonly<Record<string, string>> = {
    // Inflect Business P14.1: ERP's master records. Through B's own context with
    // RLS live, B reads none of A's rows in any of the seven tables, cannot
    // write one naming A, and cannot change one of A's; the usecases answer A's
    // record as a 404 to B.
    ErpCustomer: 'tests/integration/erp-master-records.test.ts',
    ErpSupplier: 'tests/integration/erp-master-records.test.ts',
    ErpTaxRegistration: 'tests/integration/erp-master-records.test.ts',
    ErpUnit: 'tests/integration/erp-master-records.test.ts',
    ErpItem: 'tests/integration/erp-master-records.test.ts',
    ErpCrmMapping: 'tests/integration/erp-master-records.test.ts',
    ErpImportBatch: 'tests/integration/erp-master-records.test.ts',
    ErpBook: 'tests/integration/erp-books.test.ts',
    ErpFiscalPeriod: 'tests/integration/erp-books.test.ts',
    ErpAccountingPolicy: 'tests/integration/erp-books.test.ts',
    ErpAccount: 'tests/integration/erp-ledger-accounts.test.ts',
    ErpDimensionValue: 'tests/integration/erp-ledger-accounts.test.ts',
    ErpJournal: 'tests/integration/erp-journals.test.ts',
    ErpJournalLine: 'tests/integration/erp-journals.test.ts',
    ErpSourceEvent: 'tests/integration/erp-journals.test.ts',
    ErpOpenItem: 'tests/integration/erp-journals.test.ts',
    ErpFilingObligation: 'tests/integration/erp-filings.test.ts',
    ErpNapAuthority: 'tests/integration/erp-filings.test.ts',
    ErpIssuerRoute: 'tests/integration/erp-routing.test.ts',
    ErpRoutedSource: 'tests/integration/erp-routing.test.ts',
    ErpCorrectionApprovalRule: 'tests/integration/erp-routing.test.ts',
    ErpSalesDocument: 'tests/integration/erp-sales-documents.test.ts',
    ErpSupplierBill: 'tests/integration/erp-supplier-bills.test.ts',
    ErpAllocation: 'tests/integration/erp-open-items.test.ts',
    ErpOpenItemDispute: 'tests/integration/erp-open-items.test.ts',
    ErpDueReminder: 'tests/integration/erp-open-items.test.ts',
    ErpLateInterestRate: 'tests/integration/erp-collection.test.ts',
    // Inflect Business P25.1a: ERP's stock master data and purchasing set-up.
    // Through B's own context with RLS live, B reads none of A's rows in any of
    // the eight tables, cannot write one naming A and cannot change one of A's;
    // the usecases answer A's warehouse, bin and item as a 404 to B.
    ErpWarehouse: 'tests/integration/erp-inventory-master.test.ts',
    ErpBin: 'tests/integration/erp-inventory-master.test.ts',
    ErpStockAuthority: 'tests/integration/erp-inventory-master.test.ts',
    ErpItemStockRule: 'tests/integration/erp-inventory-master.test.ts',
    ErpItemUnitConversion: 'tests/integration/erp-inventory-master.test.ts',
    ErpItemBarcode: 'tests/integration/erp-inventory-master.test.ts',
    ErpSupplierItemTerm: 'tests/integration/erp-inventory-master.test.ts',
    ErpPurchasingPolicy: 'tests/integration/erp-inventory-master.test.ts',
    ErpPurchaseOrder: 'tests/integration/erp-purchase-orders.test.ts',
    ErpPurchaseOrderLine: 'tests/integration/erp-purchase-orders.test.ts',
    ErpStockMovement: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockMovementLine: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockBalance: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockReservation: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockLot: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockSerial: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockActivation: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpStockCorrection: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpCostEvent: 'tests/integration/erp-stock-database-guards.test.ts',
    ErpBillMatch: 'tests/integration/erp-bill-match.test.ts',
    ErpBillMatchLine: 'tests/integration/erp-bill-match.test.ts',
    ErpBillOrderStatement: 'tests/integration/erp-bill-needs-match.test.ts',
    ErpStockTransfer: 'tests/integration/erp-stock-transfer-guards.test.ts',
    ErpStockTransferLine: 'tests/integration/erp-stock-transfer-guards.test.ts',
    ErpStockException: 'tests/integration/erp-stock-transfer-guards.test.ts',
    ErpReorderRule: 'tests/integration/erp-reorder.test.ts',
    ErpReorderProposal: 'tests/integration/erp-reorder.test.ts',
    ErpOutlet: 'tests/integration/erp-sales-orders.test.ts',
    ErpSalesOrder: 'tests/integration/erp-sales-orders.test.ts',
    ErpSalesOrderLine: 'tests/integration/erp-sales-orders.test.ts',
    ErpDeliveryOutcome: 'tests/integration/erp-sales-orders.test.ts',
    ErpBankAccount: 'tests/integration/erp-bank-statements.test.ts',
    ErpBankStatementProfile: 'tests/integration/erp-bank-statements.test.ts',
    ErpBankStatement: 'tests/integration/erp-bank-statements.test.ts',
    ErpBankStatementLine: 'tests/integration/erp-bank-statements.test.ts',
    ErpBankMovement: 'tests/integration/erp-bank-statements.test.ts',
    ErpBankFeedConnection: 'tests/integration/erp-bank-feeds.test.ts',
    ErpBankFeedCheckpoint: 'tests/integration/erp-bank-feeds.test.ts',
    ErpBankMatch: 'tests/integration/erp-bank-matches.test.ts',
    ErpBankMatchMovement: 'tests/integration/erp-bank-matches.test.ts',
    ErpBankMatchTarget: 'tests/integration/erp-bank-matches.test.ts',
    ErpBankApprovalSetting: 'tests/integration/erp-bank-one-person.test.ts',
    DsarPersonExport: 'tests/integration/person-exports.test.ts',
    DsarExportSetting: 'tests/integration/person-exports.test.ts',
    ErpTaxRulesetReview: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxApproverSetting: 'tests/integration/erp-tax-approver.test.ts',
    ErpTaxCoefficient: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxEntry: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxFilerProfile: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxPackage: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxPackageFile: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxPackageEvent: 'tests/integration/erp-tax-packages.test.ts',
    ErpTaxBridgeSignoff: 'tests/integration/erp-tax-packages.test.ts',
    // The self-charge protocol and the invoice the VAT Act asks for.
    ErpSelfChargeProtocol: 'tests/integration/erp-vat-month.test.ts',
    ErpVatNumberCheck: 'tests/integration/erp-public-checks.test.ts',
    ErpDutyRecord: 'tests/integration/erp-deadlines.test.ts',
    // Inflect Business P22 — employment records and attendance.
    ErpEmployment: 'tests/integration/erp-hr-records.test.ts',
    ErpEmployeeStatutoryRecord: 'tests/integration/erp-hr-records.test.ts',
    ErpEmploymentContractVersion: 'tests/integration/erp-hr-records.test.ts',
    ErpEmploymentEvent: 'tests/integration/erp-hr-records.test.ts',
    ErpEmploymentSubmission: 'tests/integration/erp-hr-records.test.ts',
    ErpShift: 'tests/integration/erp-hr-time.test.ts',
    ErpAbsence: 'tests/integration/erp-hr-time.test.ts',
    ErpLeaveEntry: 'tests/integration/erp-hr-time.test.ts',
    ErpTimeMonthApproval: 'tests/integration/erp-hr-time.test.ts',
    ErpTimeMonthLine: 'tests/integration/erp-hr-time.test.ts',
    // Inflect Business P18: all twenty tables of the close, one row each in A.
    // Through B's own context with RLS live B sees none of them, changes none and
    // writes none naming A; without the module A itself sees none.
    ErpAssetClass: 'tests/integration/erp-close-tables-isolation.test.ts',
    FixedAsset: 'tests/integration/erp-close-tables-isolation.test.ts',
    FixedAssetComponent: 'tests/integration/erp-close-tables-isolation.test.ts',
    FixedAssetSchedule: 'tests/integration/erp-close-tables-isolation.test.ts',
    FixedAssetAllocation: 'tests/integration/erp-close-tables-isolation.test.ts',
    FixedAssetEvent: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpDepreciationRun: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpDepreciationLine: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpCloseApproverSetting: 'tests/integration/erp-close-approver.test.ts',
    ErpCloseRun: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpCloseSnapshot: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpCloseItem: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpCloseImport: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpCloseAdjustment: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpPeriodReopening: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpReportingProfile: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpStatementMapping: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpStatementComparative: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpStatementSet: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpStatementSignature: 'tests/integration/erp-close-tables-isolation.test.ts',
    ErpPublicationPackage: 'tests/integration/erp-close-tables-isolation.test.ts',
    // Inflect Business P19: the eleven tables of the tax filings, tested as P18's are.
    ErpFilingScope: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpFilingApproverSetting: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpCitYear: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpActivityReport: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpYearInventory: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpOwnerDecision: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpCitProfile: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpCitEntry: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpSaftProfile: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpSaftParty: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpSaftMapping: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpFilingPacket: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpFilingPacketPart: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpFilingAttempt: 'tests/integration/erp-filing-tables-isolation.test.ts',
    ErpFilingAttemptEvent: 'tests/integration/erp-filing-tables-isolation.test.ts',
    // Inflect Business P23 — payroll.
    ErpPayrollRuleReview: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayrollEmployerProfile: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayrollPostingMap: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayTerms: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayComponent: 'tests/integration/erp-payroll-schema.test.ts',
    ErpReliefStatement: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayRun: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayslip: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayrollObligation: 'tests/integration/erp-payroll-schema.test.ts',
    ErpSalaryInstruction: 'tests/integration/erp-payroll-schema.test.ts',
    ErpPayee: 'tests/integration/erp-payment-payees.test.ts',
    ErpPaymentLimit: 'tests/integration/erp-payment-limits.test.ts',
    ErpPaymentObligation: 'tests/integration/erp-payment-obligations.test.ts',
    ErpPaymentBatch: 'tests/integration/erp-payment-batches.test.ts',
    ErpPaymentInstruction: 'tests/integration/erp-payment-batches.test.ts',
    ErpPaymentApproval: 'tests/integration/erp-payment-approvals.test.ts',
    ErpPaymentDispatch: 'tests/integration/erp-payment-dispatch.test.ts',
    ErpPaymentNotice: 'tests/integration/erp-payment-dispatch.test.ts',
    ErpCashBox: 'tests/integration/erp-cash-desk.test.ts',
    ErpCashVoucher: 'tests/integration/erp-cash-desk.test.ts',
    ErpCashCount: 'tests/integration/erp-cash-desk.test.ts',
    ErpInsuredPersonDetail: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationEmployerDetail: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclaration: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationRecord: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationColumn: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationLiability: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationDispute: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationAttempt: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationAttemptEvent: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpOfficialFile: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    // Inflect Business P32.3 — the Labour Code's limits.
    ErpLabourRecord: 'tests/integration/erp-labour-limits.test.ts',
    ErpOvertimeAgreement: 'tests/integration/erp-labour-limits.test.ts',
    ErpYearSettlement: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpYearStatement: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpDeclarationProtocol: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpSickDocument: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpNoiMandate: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpBenefitChange: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpNoiCertificate: 'tests/integration/erp-declaration-tables-isolation.test.ts',
    ErpCostClass: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpItemCostClass: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpWarehouseBook: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostPolicy: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostingState: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpValuePool: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpValueEntry: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpValueEntryLine: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostLayer: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostLayerMove: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostHold: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostAdjustment: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpCostAdjustmentLine: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpValueBatch: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpStockExport: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpStockExportFile: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpStockExportPart: 'tests/integration/erp-costing-tables-isolation.test.ts',
    ErpRehearsalWorkspace: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpMigrationPack: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpMigrationPart: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpMigrationRow: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpPayrollHistoryMonth: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpParallelRun: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpParallelCheck: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpParallelVariance: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpParallelCertificate: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpCutoverDrill: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpCutover: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpCutoverDomain: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpCutoverItem: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpCutoverSignature: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpNumberFloor: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    ErpLostEffect: 'tests/integration/erp-cutover-tables-isolation.test.ts',
    // Vector store Phase 1.7 — both tables, one file, against the real tables
    // with pgvector loaded and RLS live: B's nearest-neighbour query, key
    // listing, chunk read, write and delete never reach A's rows, the
    // composite FK refuses a cross-tenant chunk reference even for a
    // superuser, and purging A leaves no row of either.
    KnowledgeChunk: 'tests/integration/vector-tenant-isolation.test.ts',
    KnowledgeChunkEmbedding: 'tests/integration/vector-tenant-isolation.test.ts',
    // The notes vault: B reads, counts, changes and deletes nothing of A's
    // vault or notes, deleting B's vault leaves A's chunks, and the composite
    // FK refuses a B note in A's vault even for a superuser.
    KnowledgeVault: 'tests/integration/notes-vault-repository.test.ts',
    KnowledgeNote: 'tests/integration/notes-vault-repository.test.ts',
    // #4568 — the lease's isolation case opens a lease in each of two tenants
    // and asserts a sweep in one reaches only its own. RLS enforces it in the
    // database too (`FORCE ROW LEVEL SECURITY` + `tenant_isolation`), which is
    // why the test runs every call inside `runInTenantContext` rather than on
    // the global client: on the global client the insert's `WITH CHECK` would
    // refuse it, so a passing test there would prove nothing about isolation.
    OpenShellSandboxLease: 'tests/unit/agentic/openshell-sandbox-lease.test.ts',
    // Step 5b (#4165): through the engine's real store with RLS live, B reads
    // none of A's provisions or A's workspace connection, and cannot write one.
    AgentProfileProvision: 'tests/integration/agent-profile-provision-two-tenant.test.ts',
    // Step 5c (#4166): through the real clean-up with RLS live, B reads none of
    // A's clean-up records and cannot write one for A; A's purge, removal and
    // DSAR clean-ups never touch B's sessions, agents or records.
    ManagedAgentsCleanup: 'tests/integration/managed-agents-cleanup.test.ts',
    // A control node's link to its Control: B cannot link to A's control, its
    // RLS-bound read sees none of A's rows, and the facts read and the reverse
    // lookup learn nothing about A's control.
    ProcessNodeControl: 'tests/integration/process-node-control-two-tenant.test.ts',
    // #6017 — a vendor's client-side controls: B cannot attach one to A's
    // vendor, A's control or A's report, list A's, or change or remove A's.
    VendorClientControl: 'tests/integration/vendor-client-control-two-tenant.test.ts',
    Comment: 'tests/integration/comments.test.ts',
    // #6038 — a request, its two sides, its evidence links and its numbering:
    // B can neither list, read, move, edit nor link A's requests, nor number into A.
    AuditEvidenceRequest: 'tests/integration/audit-evidence-requests.test.ts',
    AuditEvidenceRequestRequester: 'tests/integration/audit-evidence-requests.test.ts',
    AuditEvidenceRequestRequestee: 'tests/integration/audit-evidence-requests.test.ts',
    AuditEvidenceRequestEvidence: 'tests/integration/audit-evidence-requests.test.ts',
    AuditEvidenceRequestClientItem: 'tests/integration/audit-evidence-request-client-items.test.ts',
    AuditEvidenceRequestNote: 'tests/integration/evidence-request-notes.test.ts',
    AuditEvidenceRequestTemplate: 'tests/integration/evidence-request-templates.test.ts',
    AuditEvidenceRequestTag: 'tests/integration/evidence-request-tags.test.ts',
    AuditEvidenceRequestBell: 'tests/integration/evidence-request-bells.test.ts',
    AuditEvidenceRequestRelation: 'tests/integration/evidence-request-relations.test.ts',
    // Infleqt Audit 6a — B reads and deletes none of A's datasets, lines, refused lines or saved mappings.
    AuditDataset: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetStockRow: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetMovementRow: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetSalesRow: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetCostRow: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetPriceRow: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetRefusal: 'tests/integration/audit-datasets.test.ts',
    AuditDatasetMapping: 'tests/integration/audit-datasets.test.ts',
    AuditInventoryLedgerBalance: 'tests/integration/audit-inventory.test.ts',
    AuditInventoryLedgerBalanceList: 'tests/integration/audit-inventory.test.ts',
    AuditInventoryCount: 'tests/integration/audit-inventory-count.test.ts',
    AuditInventoryCountPlace: 'tests/integration/audit-inventory-count.test.ts',
    AuditInventoryCountLine: 'tests/integration/audit-inventory-count.test.ts',
    AuditInventoryCountEntry: 'tests/integration/audit-inventory-count.test.ts',
    AuditInventoryDecision: 'tests/integration/audit-inventory-results.test.ts',
    AuditInventorySignOff: 'tests/integration/audit-inventory-results.test.ts',
    AuditInventoryEvidence: 'tests/integration/audit-inventory-results.test.ts',
    AuditInventoryRun: 'tests/integration/audit-inventory-runs.test.ts',
    AuditInventoryRunSource: 'tests/integration/audit-inventory-runs.test.ts',
    AuditInventoryResult: 'tests/integration/audit-inventory-runs.test.ts',
    AuditInventoryCutoffTest: 'tests/integration/audit-inventory-cutoff.test.ts',
    AuditInventoryCutoffCheck: 'tests/integration/audit-inventory-cutoff.test.ts',
    AuditInventoryExceptionLink: 'tests/integration/audit-inventory-follow-ups.test.ts',
    AuditDatasetItem: 'tests/integration/audit-dataset-summaries.test.ts',
    AuditDatasetItemMonth: 'tests/integration/audit-dataset-summaries.test.ts',
    AuditDatasetGroupMonth: 'tests/integration/audit-dataset-summaries.test.ts',
    AuditEvidenceRequestSequence: 'tests/integration/audit-evidence-requests.test.ts',
    ExternalAuditorGrant: 'tests/integration/external-auditor-grants.test.ts',
    ExternalAuditorGrantArea: 'tests/integration/external-auditor-grants.test.ts',
    ExternalAuditorGrantCycle: 'tests/integration/external-auditor-grants.test.ts',
    ExternalAuditorGrantTemplate: 'tests/integration/external-auditor-grants.test.ts',
    // Risk- and asset-node links, the same four refusals, in one file.
    ProcessNodeRisk: 'tests/integration/process-node-risk-asset-two-tenant.test.ts',
    ProcessNodeAsset: 'tests/integration/process-node-risk-asset-two-tenant.test.ts',
    // #3861 — all three. The VALUE here is a path, not prose: "every dedicated
    // isolation-test file exists" resolves it with `exists()`, so a reason
    // written in this slot would fail that sibling test. What the one file
    // proves for each:
    //   HostConsumer            tenant one's token admits nothing in tenant
    //                           two; a token naming tenant two's id with
    //                           tenant one's consumer is refused; the token
    //                           endpoint will not mint across the slug; and
    //                           rotate, revoke and kill from tenant two all
    //                           answer not-found.
    //   HostConsumerMessage     the quota count and the replay unique are both
    //                           tenant-scoped, exercised while tenant two
    //                           holds its own consumer.
    //   HostConsumerKillSwitch  engaging a kill on tenant one's consumer from
    //                           tenant two is refused, and the uncached
    //                           resolve is tenant-scoped.
    HostConsumer: "tests/integration/a2a-host-consumer-admission.test.ts",
    HostConsumerMessage: "tests/integration/a2a-host-consumer-admission.test.ts",
    HostConsumerKillSwitch: "tests/integration/a2a-host-consumer-admission.test.ts",
    LegacyAccountResolution: "tests/integration/legacy-reconcile-rls.test.ts",
    LegacyIdentityAlias: "tests/integration/legacy-reconcile-rls.test.ts",
    LegacyMatchVerdict: "tests/integration/legacy-match-verdict-rls.test.ts",
    LegacyAccessSnapshot: "tests/integration/legacy-access-rls.test.ts",
    LegacyAccount: "tests/integration/legacy-access-rls.test.ts",
    ExternalToolParameterSet:
        "tests/integration/external-tool-parameters.test.ts",
    ExternalToolParameterSetApproval:
        "tests/integration/external-tool-parameter-approval.test.ts",
    IdentityAccountLink: "tests/integration/identity-account-link-rls.test.ts",
    IdentityDepartmentGroupRule:
        "tests/integration/identity-department-group-rule-rls.test.ts",
    PreHire: "tests/integration/pre-hire-rls.test.ts",
    IdentityWriteJournal: "tests/integration/identity-write-journal-rls.test.ts",
    ExternalWriteJournal: "tests/integration/external-write-journal-rls.test.ts",
    ExternalToolPriorStateRead: "tests/integration/external-write-journal-rls.test.ts",
    EvidenceControlLink: "tests/integration/evidence-control-link-rls.test.ts",
    TenantFrameworkPack: "tests/integration/framework-pack-scope.test.ts",
    EvidenceRiskLink: "tests/integration/evidence-risk-asset-link-rls.test.ts",
    EvidenceAssetLink: "tests/integration/evidence-risk-asset-link-rls.test.ts",
    EvidenceTag: "tests/integration/evidence-risk-asset-link-rls.test.ts",
    AccessReviewConnectedDecision: "tests/integration/access-review-rls.test.ts",
    AccessReviewAgentPack: "tests/integration/access-review-agent-campaign.test.ts",
    AccessReviewAgentNarrowing: "tests/integration/access-review-agent-campaign.test.ts",
    AccessReviewAgentSpendingWithdrawal: "tests/integration/access-review-agent-spending-withdrawal.test.ts",
    AccessReviewDecisionSampleAudit: "tests/integration/access-review-agent-campaign.test.ts",
    ControlException: "tests/integration/control-exception-rls.test.ts",
    InboundQuestionnaire: "tests/integration/wave-features-rls.test.ts",
    Device: "tests/integration/wave-features-rls.test.ts",
    Employee: "tests/integration/wave-features-rls.test.ts",
    RegisteredAgent: "tests/integration/agent-registry-isolation.test.ts",
    RegisteredAgentTool: "tests/integration/mcp-tool-authz-per-invocation.test.ts",
    AgentRiskAssessment: "tests/integration/agent-assessment-isolation.test.ts",
    AgentRiskAssessmentAnswer: "tests/integration/agent-assessment-isolation.test.ts",
    AgentPolicyCard: "tests/integration/policy-card-isolation.test.ts",
    AgentPolicyCardVersion: "tests/integration/policy-card-isolation.test.ts",
    AgentProposalApproval: "tests/integration/proposal-review-tiering.test.ts",
    AgentProposalSampleAudit: "tests/integration/proposal-sample-audit.test.ts",
    McpToolManifestPin: "tests/integration/tool-manifest-pin-isolation.test.ts",
    AgentKillSwitch: "tests/integration/agent-kill-switch.test.ts",
    AgentKillSwitchDrill: "tests/integration/kill-switch-drill.test.ts",
    AgentBehaviourWindow: "tests/integration/agent-circuit-breaker-isolation.test.ts",
    AgentBehaviourBaseline: "tests/integration/agent-behaviour-fingerprint.test.ts",
    AgentBehaviourAnomaly: "tests/integration/agent-behaviour-fingerprint.test.ts",
    AgentCircuitBreaker: "tests/integration/agent-circuit-breaker-isolation.test.ts",
    AgenticEvidenceArtefact: "tests/integration/agentic-evidence-isolation.test.ts",
    AgentHarnessScannerKey: "tests/integration/agent-harness-ingest.test.ts",
    AgentHarnessScan: "tests/integration/agent-harness-ingest.test.ts",
    AgentHarnessScanItem: "tests/integration/agent-harness-ingest.test.ts",
    DiscoveredAgent: "tests/integration/agent-harness-ingest.test.ts",
    ThirdPartyAppScan: "tests/integration/third-party-app-scans.test.ts",
    DiscoveredThirdPartyApp: "tests/integration/third-party-app-scans.test.ts",
    ThirdPartyAppScanItem: "tests/integration/third-party-app-scans.test.ts",
    AgentRuleScan: "tests/integration/agent-rule-scans.test.ts",
    AgentRuleScanItem: "tests/integration/agent-rule-scans.test.ts",
    AgentProberKey: "tests/integration/probe-runs.test.ts",
    ProbeApproverKey: "tests/integration/probe-runs.test.ts",
    ProbeRun: "tests/integration/probe-runs.test.ts",
    ProbeRunTarget: "tests/integration/probe-runs.test.ts",
    ProbeRunOutcome: "tests/integration/probe-runs.test.ts",
    AgentHarnessAcceptance: "tests/integration/agent-harness-ingest.test.ts",
    PeerAgentReplyDelivery: "tests/integration/a2a-reply-delivery.test.ts",
    AgentHarnessEstate: "tests/integration/agent-harness-estates.test.ts",
    AgentHarnessEstateSource: "tests/integration/agent-harness-estates.test.ts",
    AgentOwnershipTransfer: "tests/integration/agent-ownership-transfer.test.ts",
    AgentServicePrincipalConfirmation: "tests/integration/agent-service-principal-link-confirmation.test.ts",
    AgentEntraIdentity: "tests/integration/agent-entra-identity.test.ts",
    Agent365TelemetryExport: "tests/integration/agent-365-telemetry-setting.test.ts",
    Agent365WorkIqToken: "tests/integration/agent-365-work-iq-token.test.ts",
    Agent365Message: "tests/integration/agent-365-messages.test.ts",
    Agent365MessageReply: "tests/integration/agent-365-message-replies.test.ts",
    ModuleAgentRun: "tests/integration/module-agent-runs.test.ts",
    ModuleSkillPause: "tests/integration/module-skill-brake.test.ts",
    Agent365WorkIqToolCatalogue: "tests/integration/agent-365-work-iq-tool-review.test.ts",
    DiscoveredAgentAttribution: "tests/integration/agent-review-attribution.test.ts",
    PeerAgent: "tests/integration/peer-agents.test.ts",
    AuditWorkpaper: "tests/integration/audit-workpaper.test.ts",
    AuditWorkpaperFinding: "tests/integration/audit-workpaper.test.ts",
    AuditWorkpaperSampleReview: "tests/integration/audit-workpaper-sample-review.test.ts",
    AuditWorkpaperNarrative: "tests/integration/audit-workpaper-narrative.test.ts",
    TenantSkill: "tests/integration/tenant-skills.test.ts",
    TenantSkillVersion: "tests/integration/tenant-skills.test.ts",
    AgentProfile: "tests/integration/agent-profiles.test.ts",
    AgentProfileVersion: "tests/integration/agent-profiles.test.ts",
    AgentProfileFlowLayout: "tests/integration/agent-profile-flow-layout.test.ts",
    PeerAgentMessage: "tests/integration/a2a-peer-messaging.test.ts",
    A2aPushSubscription: "tests/integration/a2a-peer-messaging.test.ts",
    A2aPushDelivery: "tests/integration/a2a-peer-messaging.test.ts",
    PeerAgentKillSwitch: "tests/integration/a2a-peer-messaging.test.ts",
    TenantA2aSigningKey: "tests/integration/a2a-peer-messaging.test.ts",
    TenantA2aCardSignature: "tests/integration/a2a-hybrid-signing.test.ts",
    PeerAgentInboundCredential: "tests/integration/a2a-peer-messaging.test.ts",
    PeerInvitation: "tests/integration/peer-invitations.test.ts",
    AgentSpendingAuthority: "tests/integration/agent-spending-authority.test.ts",
    AgentSigningDirectory: "tests/integration/agent-signing-directory.test.ts",
    WorkflowRunDeferral: "tests/integration/workflow-run-deferral.test.ts",
    // #5854 item 3: through the real store with RLS live, B reads none of A's
    // checkpoint and cannot write one for A's run; each tenant's continued
    // conversation carries only its own content.
    WorkflowRunCheckpoint: "tests/integration/tool-runner-continues-its-conversation.test.ts",
    // Agent code execution, Step 3: with RLS live, tenant B reads none of A's
    // run's code artefacts, and A reads its own decrypted.
    AgentRunCodeArtefact: "tests/integration/code-execution-run-code.test.ts",
    // Agent memory, Step 1: through the real usecases with RLS live, tenant B
    // cannot list, delete or wipe A's memories, and inside one tenant one
    // agent's memories are never another's.
    AgentMemory: "tests/integration/agent-memory-isolation.test.ts",
    // Another workspace's editor gets a 404 for A's import and reads no row of it.
    ArchiveImport: 'tests/integration/archive-import.test.ts',
    // A file sent in pieces, on both stores: another workspace's member gets a 404 from every act on A's upload and reads no row of it.
    StoredUpload: 'tests/integration/uploads-in-pieces.test.ts',
    // #6287 — external NIS2 assessment intake: through the real usecases and
    // the real extraction with RLS live, B cannot list, read, upload into,
    // remove from or re-read A's assessment, reads none of A's passages, and
    // the composite FKs refuse a B row pointing at A's file or assessment.
    Nis2ExternalAssessment: 'tests/integration/nis2-external-assessment-two-tenant.test.ts',
    Nis2ExternalAssessmentFile: 'tests/integration/nis2-external-assessment-two-tenant.test.ts',
    Nis2ExternalAssessmentChunk: 'tests/integration/nis2-external-assessment-two-tenant.test.ts',
    Nis2ExternalAssessmentArchive: 'tests/integration/nis2-external-assessment-two-tenant.test.ts',
    // #6288 — tenant B starts no evaluation of A's assessment, reads none of
    // A's runs or verdicts, and the composite FKs refuse a B row naming A's.
    Nis2ExternalEvaluationRun: 'tests/integration/nis2-external-evaluation-two-tenant.test.ts',
    Nis2ExternalEvaluationItem: 'tests/integration/nis2-external-evaluation-two-tenant.test.ts',
    // Inflect Business P02.1 — a workspace's module opt-out: with RLS live, B
    // reads none of A's opt-outs and can neither write one into A nor remove
    // A's; the organization admin's switch refuses another organization's
    // workspace.
    TenantModuleOptOut: 'tests/integration/org-module-grants.test.ts',
    // Owner decision 802 (the Islestone module's P4) — a member's role within a
    // role-layered module: with RLS live, each workspace reads only its own
    // rows and A cannot change B's.
    TenantModuleRole: 'tests/integration/tenant-module-role.test.ts',
    // Inflect Business P02.3b — a module's outbox event: with RLS live, B reads
    // none of A's events and cannot consume one; a workspace not holding the
    // module can neither write nor read its own.
    ModuleOutboxEvent: 'tests/integration/module-outbox.test.ts',
    // Inflect Business P13.2a — a module's dispatch hold after a restore: with
    // RLS live, B reads none of A's holds and releases none; `app_user`
    // inserts none at all.
    ModuleDispatchHold: 'tests/integration/module-dispatch-hold.test.ts',
    // Inflect Business P03.1a — CRM records: with RLS live, B reads none of A's
    // accounts, people, links, identifiers, leads or timeline, changes none and
    // plants none; a context that does not hold CRM reads none of its own.
    CrmAccount: 'tests/integration/crm-records.test.ts',
    CrmPerson: 'tests/integration/crm-records.test.ts',
    CrmAccountPerson: 'tests/integration/crm-records.test.ts',
    CrmIdentifier: 'tests/integration/crm-records.test.ts',
    CrmLead: 'tests/integration/crm-records.test.ts',
    CrmTimelineEvent: 'tests/integration/crm-records.test.ts',
    // Inflect Business P03.1b — intake forms, their versions, submissions and
    // consent facts: with RLS live, B reads none of A's forms, versions,
    // submissions or consent and plants none; a form's tenant comes from the
    // form, so a submission naming another workspace lands in the form's own.
    CrmIntakeForm: 'tests/integration/crm-intake.test.ts',
    CrmIntakeFormVersion: 'tests/integration/crm-intake.test.ts',
    CrmIntakeSubmission: 'tests/integration/crm-intake.test.ts',
    CrmConsentEvent: 'tests/integration/crm-intake.test.ts',
    // Inflect Business P03.3 — CSV import: with RLS live, B reads none of A's
    // imports, rows, aliases or journal and plants none; an import commits
    // only into its own workspace.
    CrmImportBatch: 'tests/integration/crm-import.test.ts',
    CrmImportRow: 'tests/integration/crm-import.test.ts',
    CrmImportAlias: 'tests/integration/crm-import.test.ts',
    CrmImportJournalEntry: 'tests/integration/crm-import.test.ts',
    CrmPipeline: 'tests/integration/crm-deals.test.ts',
    CrmStage: 'tests/integration/crm-deals.test.ts',
    CrmDeal: 'tests/integration/crm-deals.test.ts',
    CrmStageChange: 'tests/integration/crm-deals.test.ts',
    // P05.1b — a private note: B reads none of A's, and inside A nobody but
    // its author reads it, the OWNER included.
    CrmPrivateNote: 'tests/integration/crm-tasks.test.ts',
    // What a person tells the assistant: B reads none of A's, and inside A
    // nobody but that person reads it, the OWNER included.
    AssistantProfile: 'tests/integration/assistant-profile.test.ts',
    AssistantChat: 'tests/integration/assistant-chats.test.ts',
    AssistantChatTurn: 'tests/integration/assistant-chats.test.ts',
    AssistantMemory: 'tests/integration/assistant-memory.test.ts',
    // P06.1 — quotes: another workspace holding CRM reads, reprices and
    // borrows none of A's quotes, revisions, lines, products or settings.
    CrmProduct: 'tests/integration/crm-quotes.test.ts',
    CrmQuoteSettings: 'tests/integration/crm-quotes.test.ts',
    CrmQuote: 'tests/integration/crm-quotes.test.ts',
    CrmQuoteRevision: 'tests/integration/crm-quotes.test.ts',
    CrmQuoteLine: 'tests/integration/crm-quotes.test.ts',
    CrmQuoteDecision: 'tests/integration/crm-quote-decisions.test.ts',
    // P06.3a — another workspace holding CRM reads, opens and logs nothing
    // of A's stored documents, customer links or presentations.
    CrmQuoteDocument: 'tests/integration/crm-quote-documents.test.ts',
    CrmQuoteDocumentLink: 'tests/integration/crm-quote-documents.test.ts',
    CrmQuotePresentation: 'tests/integration/crm-quote-documents.test.ts',
    // P06.3b — another workspace holding CRM reads, offers, holds and
    // releases nothing of A's finance queue.
    CrmInvoiceIntent: 'tests/integration/crm-invoice-intents.test.ts',
    CrmInvoiceIntentEvent: 'tests/integration/crm-invoice-intents.test.ts',
    CrmOrderSettings: 'tests/integration/crm-orders.test.ts',
    CrmSalesOrder: 'tests/integration/crm-orders.test.ts',
    CrmSalesOrderLine: 'tests/integration/crm-orders.test.ts',
    CrmSalesOrderEvent: 'tests/integration/crm-orders.test.ts',
    CrmStockConnection: 'tests/integration/crm-stock.test.ts',
    CrmStockItemLink: 'tests/integration/crm-stock.test.ts',
    CrmStockMovement: 'tests/integration/crm-stock.test.ts',
    CrmStockMovementLine: 'tests/integration/crm-stock.test.ts',
    CrmStockFixtureBalance: 'tests/integration/crm-stock.test.ts',
    CrmStockFixtureMovement: 'tests/integration/crm-stock.test.ts',
    CrmDeliveryNoteTemplate: 'tests/integration/crm-delivery-notes.test.ts',
    CrmDeliveryNoteTemplateVersion: 'tests/integration/crm-delivery-notes.test.ts',
    CrmDeliveryNote: 'tests/integration/crm-delivery-notes.test.ts',
    // P11.3a — another workspace holding CRM lists, previews, sweeps and fires
    // none of A's rules, and A's sweep makes no follow-up on B's deals.
    CrmAutomationRuleRevision: 'tests/integration/crm-automation-rules.test.ts',
    CrmAutomationRun: 'tests/integration/crm-automation-rules.test.ts',
    CrmAutomationFiring: 'tests/integration/crm-automation-rules.test.ts',
    CrmRuleTemplateApplication: 'tests/integration/crm-rule-templates.test.ts',
    // P07.1 — another workspace holding CRM previews, hands off, downloads,
    // links and reviews nothing of A's.
    CrmInvoiceHandoffBatch: 'tests/integration/crm-invoice-handoffs.test.ts',
    CrmInvoiceHandoffRow: 'tests/integration/crm-invoice-handoffs.test.ts',
    CrmInvoiceLink: 'tests/integration/crm-invoice-handoffs.test.ts',
    // P07.2 — another workspace holding CRM reads, checks and links nothing
    // of A's accounting connections.
    CrmAccountingConnection: 'tests/integration/crm-accounting-connections.test.ts',
    CrmAccountingCustomerLink: 'tests/integration/crm-accounting-connections.test.ts',
    CrmAccountingItemLink: 'tests/integration/crm-accounting-connections.test.ts',
    // P08.1 — another workspace holding CRM reads, changes, checks and
    // revokes none of A's mailbox and calendar connections.
    CrmChannelConnection: 'tests/integration/crm-channel-connections.test.ts',
    // P08.2 — another workspace holding CRM synchronises into, reads, triages
    // and lists none of A's conversations, messages or test mailbox.
    CrmMailThread: 'tests/integration/crm-mail-sync.test.ts',
    CrmMailMessage: 'tests/integration/crm-mail-sync.test.ts',
    CrmChannelFixtureMessage: 'tests/integration/crm-mail-sync.test.ts',
    // P08.3 — another workspace holding CRM synchronises into, reads and
    // revokes none of A's calendar busy times or test calendar.
    CrmCalendarEvent: 'tests/integration/crm-calendar-sync.test.ts',
    CrmChannelFixtureEvent: 'tests/integration/crm-calendar-sync.test.ts',
    // P08.3b — another workspace holding CRM lists, reads, holds over,
    // cancels and opens the links of none of A's schedules and bookings.
    CrmBookingSchedule: 'tests/integration/crm-bookings.test.ts',
    CrmBooking: 'tests/integration/crm-bookings.test.ts',
    CrmBookingLink: 'tests/integration/crm-bookings.test.ts',
    // P08.2 — another workspace holding CRM queues, cancels, resolves and
    // reads none of A's replies.
    CrmMailReply: 'tests/integration/crm-mail-replies.test.ts',
    // P09.1a — another workspace holding CRM reads, changes, lifts and counts
    // none of A's lists, members, segments, suppressions or campaigns.
    CrmMarketingList: 'tests/integration/crm-marketing-audience.test.ts',
    CrmListSubscription: 'tests/integration/crm-marketing-audience.test.ts',
    CrmSegment: 'tests/integration/crm-marketing-audience.test.ts',
    CrmSuppression: 'tests/integration/crm-marketing-audience.test.ts',
    CrmCampaign: 'tests/integration/crm-marketing-audience.test.ts',
    // P09.2a — another workspace holding CRM finds none of A's campaigns, so
    // reads, revises, freezes, tests and decides nothing of theirs.
    CrmCampaignRevision: 'tests/integration/crm-campaign-preparation.test.ts',
    CrmCampaignDecision: 'tests/integration/crm-campaign-preparation.test.ts',
    CrmCampaignTestSend: 'tests/integration/crm-campaign-preparation.test.ts',
    CrmCampaignRecipient: 'tests/integration/crm-campaign-preparation.test.ts',
    CrmMarketingSinkMessage: 'tests/integration/crm-campaign-preparation.test.ts',
    // P09.2a2 — another workspace holding CRM finds none of A's deliveries,
    // sink entries, sink account or dispatch hold, and runs none of A's events.
    CrmCampaignDelivery: 'tests/integration/crm-campaign-dispatch.test.ts',
    CrmMarketingSinkEntry: 'tests/integration/crm-campaign-dispatch.test.ts',
    CrmMarketingSinkAccount: 'tests/integration/crm-campaign-dispatch.test.ts',
    CrmMarketingDispatchState: 'tests/integration/crm-campaign-dispatch.test.ts',
    // P09.3a — another workspace holding CRM records none of A's sink events,
    // and A's delivery report counts none of its events.
    CrmMarketingSinkEvent: 'tests/integration/crm-campaign-outcomes.test.ts',
    CrmCampaignDeliveryEvent: 'tests/integration/crm-campaign-outcomes.test.ts',
    // P07.3 — another workspace holding CRM issues, reads and reconciles
    // nothing of A's, and its synthetic book holds none of A's invoices.
    CrmInvoiceAttempt: 'tests/integration/crm-invoice-issue.test.ts',
    CrmAccountingFixtureInvoice: 'tests/integration/crm-invoice-issue.test.ts',
    // P07.3b — another workspace holding CRM reads, records and corrects no
    // balance or fact of A's invoices.
    CrmInvoiceBalanceObservation: 'tests/integration/crm-invoice-status.test.ts',
    CrmInvoiceStatusFact: 'tests/integration/crm-invoice-status.test.ts',
    // Another workspace holding CRM neither reads nor settles an invoice ERP
    // issued for an entry of A's.
    CrmInvoiceErpNotice: 'tests/integration/crm-erp-invoice-also-issued.test.ts',
    // P05.3 — a task reminder: another workspace holding the same module
    // reads none, settles none and writes none for a task it does not hold.
    TaskReminder: 'tests/integration/task-reminders.test.ts',
    // PM A1 — the PM module's work core: a workspace holding PM sees only its
    // own rows of every table, a context that does not hold PM sees none, and
    // a write into another workspace, or without PM, is refused.
    Team: 'tests/integration/pm-work-core.test.ts',
    WorkflowState: 'tests/integration/pm-work-core.test.ts',
    Project: 'tests/integration/pm-work-core.test.ts',
    ProjectMember: 'tests/integration/pm-private-projects.test.ts',
    ProjectKeyPrefix: 'tests/integration/pm-work-core.test.ts',
    ProjectKeySequence: 'tests/integration/pm-work-core.test.ts',
    WorkItemType: 'tests/integration/pm-work-core.test.ts',
    WorkItem: 'tests/integration/pm-work-core.test.ts',
    WorkItemKeyAlias: 'tests/integration/pm-work-core.test.ts',
    WorkItemRelation: 'tests/integration/pm-work-core.test.ts',
    Label: 'tests/integration/pm-work-core.test.ts',
    WorkItemLabel: 'tests/integration/pm-work-core.test.ts',
    PmComment: 'tests/integration/pm-work-core.test.ts',
    WorkItemWatcher: 'tests/integration/pm-work-core.test.ts',
    WorkItemLink: 'tests/integration/pm-work-core.test.ts',
    // PM A5a — custom fields and saved views: another workspace sees none of
    // a workspace's rows, a context without PM none, and writes are refused.
    CustomField: 'tests/integration/pm-custom-fields.test.ts',
    CustomFieldOption: 'tests/integration/pm-custom-fields.test.ts',
    CustomFieldValue: 'tests/integration/pm-custom-fields.test.ts',
    SavedView: 'tests/integration/pm-custom-fields.test.ts',
    // PM A6a — cycles, schedules and the transition record: another workspace
    // sees none of a workspace's rows, a context without PM none.
    CycleSchedule: 'tests/integration/pm-cycles.test.ts',
    Cycle: 'tests/integration/pm-cycles.test.ts',
    WorkItemTransition: 'tests/integration/pm-cycles.test.ts',
    // The coverage history: a workspace reads its own rows and never another's,
    // and app_user may write none.
    CoverageHistoryEvent: 'tests/integration/coverage-history-capture.test.ts',
    // PM A7a — a project's milestones.
    Milestone: 'tests/integration/pm-milestones.test.ts',
    // PM A7c1 — a project's item templates and their labels.
    WorkItemTemplate: 'tests/integration/pm-item-templates.test.ts',
    WorkItemTemplateLabel: 'tests/integration/pm-item-templates.test.ts',
    // PM A7c2 — a workspace's project templates.
    ProjectTemplate: 'tests/integration/pm-project-templates.test.ts',
    // PM A7d — a work item's repeat.
    WorkItemRecurrence: 'tests/integration/pm-repeats.test.ts',
    // PM A10b — a type's field rules.
    WorkItemTypeField: 'tests/integration/pm-field-sets.test.ts',
    // PM A8 — a project's intake, its notify list, forms and requests.
    ProjectIntake: 'tests/integration/pm-intake.test.ts',
    IntakeNotifyMember: 'tests/integration/pm-intake.test.ts',
    IntakeForm: 'tests/integration/pm-intake.test.ts',
    IntakeRequest: 'tests/integration/pm-intake.test.ts',
    IntakeFollowUp: 'tests/integration/pm-intake-email.test.ts',
    IntakeBlockedSender: 'tests/integration/pm-intake-email.test.ts',
    IntakeInboundEmail: 'tests/integration/pm-intake-email.test.ts',
    EmailCommentAddress: 'tests/integration/pm-comment-email.test.ts',
    InboundCommentEmail: 'tests/integration/pm-comment-email.test.ts',
    // PM A38b — Slack: the connections and the members' own Slack users.
    ChatChannel: 'tests/integration/pm-chat-channels.test.ts',
    ChatConnection: 'tests/integration/pm-chat.test.ts',
    ChatIdentity: 'tests/integration/pm-chat.test.ts',
    // PM A24 — pages and their content.
    Page: 'tests/integration/pm-pages.test.ts',
    PageContent: 'tests/integration/pm-pages.test.ts',
    // PM A16 — goals and initiatives.
    Goal: 'tests/integration/pm-goals.test.ts',
    Initiative: 'tests/integration/pm-goals.test.ts',
    // PM A14 — the working calendars and their holidays.
    WorkingCalendar: 'tests/integration/pm-working-calendars.test.ts',
    WorkingCalendarHoliday: 'tests/integration/pm-working-calendars.test.ts',
    // PM A19c — time entries.
    TimeEntry: 'tests/integration/pm-time-entries.test.ts',
    // PM A20a — submitted weeks and the workspace's time settings.
    Timesheet: 'tests/integration/pm-timesheets.test.ts',
    TenantTimeSettings: 'tests/integration/pm-timesheets.test.ts',
    // PM A20b — billable rates.
    BillableRate: 'tests/integration/pm-billable-rates.test.ts',
    // PM A18a — calendar sync: the switch, the connections, the pushed events.
    TenantCalendarSettings: 'tests/integration/pm-calendar-sync.test.ts',
    CalendarConnection: 'tests/integration/pm-calendar-sync.test.ts',
    CalendarSyncedEvent: 'tests/integration/pm-calendar-sync.test.ts',
    // PM A37 — the public API: a key's projects, and its idempotent requests.
    ApiKeyProjectLimit: 'tests/integration/pm-api-keys.test.ts',
    ApiIdempotentRequest: 'tests/integration/pm-api-idempotency.test.ts',
    Webhook: 'tests/integration/pm-webhooks.test.ts',
    WebhookDelivery: 'tests/integration/pm-webhooks.test.ts',
    WebhookDeliveryAttempt: 'tests/integration/pm-webhooks.test.ts',
    // PM A39a — imports: an import, its staged copy, what it wrote, and its people.
    WorkImport: 'tests/integration/pm-import-tables.test.ts',
    ImportSource: 'tests/integration/pm-import-sources.test.ts',
    ImportedChange: 'tests/integration/pm-import-sources.test.ts',
    ImportStagedEntity: 'tests/integration/pm-import-tables.test.ts',
    ImportedEntity: 'tests/integration/pm-import-tables.test.ts',
    ImportPersonMatch: 'tests/integration/pm-import-tables.test.ts',
    // PM A31a — files: the stored files, their placements, the uploads, the counter, the settings, the removal queue.
    StoredFile: 'tests/integration/pm-files.test.ts',
    Attachment: 'tests/integration/pm-files.test.ts',
    FileUpload: 'tests/integration/pm-files.test.ts',
    TenantFileUsage: 'tests/integration/pm-files.test.ts',
    TenantFileSettings: 'tests/integration/pm-files.test.ts',
    StoredFileRemoval: 'tests/integration/pm-files.test.ts',
    // PM A34b — electrical design's setting and equipment library.
    TenantElectricalDesignSettings: 'tests/integration/pm-electrical.test.ts',
    ElectricalEquipment: 'tests/integration/pm-electrical.test.ts',
    // PM A35a — automation rules and the outbox of events they listen to.
    PmAutomationRule: 'tests/integration/pm-automation-events.test.ts',
    AutomationEvent: 'tests/integration/pm-automation-events.test.ts',
    PmAutomationExecution: 'tests/integration/pm-automation-engine.test.ts',
    AutomationCreatedWorkItem: 'tests/integration/pm-automation-engine.test.ts',
    AutomationReviewStepAddition: 'tests/integration/pm-automation-actions.test.ts',
    TenantAutomationSettings: 'tests/integration/pm-automation-engine.test.ts',
    TenantAutomationUsage: 'tests/integration/pm-automation-engine.test.ts',
    // PM 6.2b — what approving an agent's proposal made.
    PmProposalResult: 'tests/integration/pm-agent-proposals.test.ts',
    // PM 7.1a — what approving an agent's plan of a project made.
    PmPlanResult: 'tests/integration/pm-plan-proposal.test.ts',
    PmPlanResultRecord: 'tests/integration/pm-plan-proposal.test.ts',
    // PM 7.4b — status reports.
    StatusReportDefinition: 'tests/integration/pm-status-reports.test.ts',
    StatusReport: 'tests/integration/pm-status-reports.test.ts',
    // PM 7.4c — what became of a filed one's sending.
    StatusReportSend: 'tests/integration/pm-status-report-sending.test.ts',
    // PM 8.3a — an export of everything a workspace has in the module.
    WorkspaceExport: 'tests/integration/pm-workspace-export.test.ts',
    PublicLink: 'tests/integration/pm-public-link-tables.test.ts',
    TenantPublicLinkSettings: 'tests/integration/pm-public-link-tables.test.ts',
    TenantGuestSettings: 'tests/integration/pm-project-guest-tables.test.ts',
    ProjectGuestInvite: 'tests/integration/pm-project-guest-tables.test.ts',
    Firm: 'tests/integration/pm-firm-tables.test.ts',
    FirmMember: 'tests/integration/pm-firm-tables.test.ts',
    // PM 6.5b1 — what the knowledge index has of each text.
    KnowledgeSource: 'tests/integration/pm-knowledge-source-rows.test.ts',
    // PM A21a — capacity and time off.
    TenantWorkloadSettings: 'tests/integration/pm-time-off.test.ts',
    MemberCapacity: 'tests/integration/pm-time-off.test.ts',
    TimeOff: 'tests/integration/pm-time-off.test.ts',
    // PM A23b — dashboards and their widgets.
    Dashboard: 'tests/integration/pm-dashboards.test.ts',
    DashboardWidget: 'tests/integration/pm-dashboards.test.ts',
    // PM A33a — checklists and their versions.
    Checklist: 'tests/integration/pm-checklists.test.ts',
    ChecklistVersion: 'tests/integration/pm-checklists.test.ts',
    ChecklistSection: 'tests/integration/pm-checklists.test.ts',
    ChecklistCheck: 'tests/integration/pm-checklists.test.ts',
    // PM A33b — records, results and sign-offs.
    ChecklistRecord: 'tests/integration/pm-checklist-records.test.ts',
    CheckResult: 'tests/integration/pm-checklist-records.test.ts',
    ChecklistSignOff: 'tests/integration/pm-checklist-records.test.ts',
    // PM A13a — a work item's review rounds, steps and reviewers.
    WorkItemReviewRound: 'tests/integration/pm-review-record.test.ts',
    WorkItemReviewStep: 'tests/integration/pm-review-record.test.ts',
    WorkItemReviewer: 'tests/integration/pm-review-record.test.ts',
    // PM 6.3a — an agent's sessions on a work item and their entries.
    DelegateSession: 'tests/integration/pm-delegates.test.ts',
    DelegateEntry: 'tests/integration/pm-delegates.test.ts',
    // PM A13e — the recipient lists a review step names.
    WorkItemReviewStepList: 'tests/integration/pm-review-lists.test.ts',
    // PM A13b — a type's default review steps and whom each names.
    WorkItemTypeReviewStep: 'tests/integration/pm-review-defaults.test.ts',
    WorkItemTypeReviewStepReviewer: 'tests/integration/pm-review-defaults.test.ts',
    // PM A26a — the work items a page names, and who watches a page.
    PageItemMention: 'tests/integration/pm-page-mentions.test.ts',
    PageWatcher: 'tests/integration/pm-page-mentions.test.ts',
    // PM A27a — a page's versions.
    PageVersion: 'tests/integration/pm-page-versions-collab.test.ts',
    // PM A11a — the search vectors of descriptions and comments.
    SearchVector: 'tests/integration/pm-search-vectors.test.ts',
    // PM A11d — the search vectors of page bodies and page comments.
    PageSearchVector: 'tests/integration/pm-page-search.test.ts',
    // PM A32g — the search vectors of attached files' names.
    AttachmentSearchVector: 'tests/integration/pm-attachment-search.test.ts',
    // PM A12d — who a comment or a description mentions.
    Mention: 'tests/integration/pm-mentions.test.ts',
    // PM A12e — what each member hears about.
    PmNotificationPreference: 'tests/integration/pm-notification-preferences.test.ts',
    // PM 8.2 — who is past My Work's first steps.
    FirstStepsEnd: 'tests/integration/pm-first-steps.test.ts',
    // PM A12g — recipient lists and their people.
    RecipientList: 'tests/integration/pm-recipient-lists.test.ts',
    RecipientListMember: 'tests/integration/pm-recipient-lists.test.ts',
};

/**
 * Baseline snapshot (captured 2026-07-10) of tenant models proven structurally
 * by rls-coverage, pending a dedicated behavioural test. NOTHING new belongs
 * here silently — a new model must be a deliberate addition WITH the intent to
 * add a behavioural test, or (preferably) go straight into ISOLATION_TESTED.
 */
const ISOLATION_BASELINE: readonly string[] = [
    "AccessReview",
    "AccessReviewDecision",
    "AgentActionReceipt",
    "AgentProposal",
    "AiDecisionLog",
    "AiGovSelfAssessment",
    "AiGovSelfAssessmentAnswer",
    "AiSystem",
    "AiSystemRequirementLink",
    "Asset",
    "AssetKeySequence",
    "AssetRiskLink",
    "AssetVulnerability",
    "Audit",
    "AuditChecklistItem",
    "AuditCycle",
    "AuditLog",
    "AuditOutbox",
    "AuditPack",
    "AuditPackItem",
    "AuditPackShare",
    "AuditPackShareComment",
    "AutomationExecution",
    "AutomationRule",
    "BackgroundCheck",
    "BiaDependency",
    "BillingAccount",
    "BillingEvent",
    "BusinessImpactAnalysis",
    "ClauseProgress",
    "CompliancePostureSummary",
    "ComplianceSnapshot",
    "ConnectedIdentityAccount",
    "Control",
    "ControlAsset",
    "ControlContributor",
    "ControlEvidenceLink",
    "ControlKeySequence",
    "ControlRequirementLink",
    "ControlTestEvidenceLink",
    "ControlTestPlan",
    "ControlTestRun",
    "ControlTestStep",
    "Evidence",
    "EvidenceReview",
    "FileRecord",
    "Finding",
    "FindingAsset",
    "FindingEvidence",
    "FindingRisk",
    "FrameworkRequirementOrder",
    "InboundQuestionnaireItem",
    "Incident",
    "IncidentEvidence",
    "IncidentNotification",
    "IncidentTimelineEntry",
    "IntegrationConnection",
    "IntegrationExecution",
    "IntegrationSyncMapping",
    "IntegrationWebhookEvent",
    "KeyRiskIndicator",
    "KriReading",
    "LossEvent",
    "Nis2GapAssignment",
    "Nis2SelfAssessment",
    "Nis2SelfAssessmentAnswer",
    "Notification",
    "NotificationOutbox",
    "Policy",
    "PolicyApproval",
    "PolicyControlLink",
    "PolicyEvidenceItem",
    "PolicyVersion",
    "PortfolioSnapshot",
    "ProcessEdge",
    "ProcessEdgeControl",
    "ProcessMap",
    "ProcessMapSnapshot",
    "ProcessNode",
    "QuestionnaireAnswerLibrary",
    "ReadinessSnapshot",
    "ReminderHistory",
    "ReportRun",
    "ReportSchedule",
    "ReportTemplate",
    "Risk",
    "RiskAppetiteBreach",
    "RiskAppetiteConfig",
    "RiskControl",
    "RiskCorrelation",
    "RiskHierarchyLink",
    "RiskHierarchyNode",
    "RiskKeySequence",
    "RiskMatrixConfig",
    "RiskScenario",
    "RiskScoreEvent",
    "RiskSimulationRun",
    "RiskSnapshot",
    "RiskSuggestionItem",
    "RiskSuggestionSession",
    "RiskTreatmentPlan",
    "ScannerFinding",
    "ScannerRun",
    "ScimGroup",
    "Task",
    "TaskComment",
    "TaskKeySequence",
    "TaskLink",
    "TaskWatcher",
    "TenantApiKey",
    "TenantCustomRole",
    "TenantDeviceToken",
    "TenantEntraGroupMapping",
    "TenantFrameworkDelta",
    "TenantIdentityProvider",
    "TenantInvite",
    "TenantMembership",
    "TenantNotificationSettings",
    "TenantOnboarding",
    "TenantScimToken",
    "TenantSecuritySettings",
    "TrainingAssignment",
    "TrainingCourse",
    "TreatmentMilestone",
    "TrustCenter",
    "TrustCenterAccessRequest",
    "TrustCenterAgentVisitDay",
    "TrustCenterDocument",
    "UserIdentityLink",
    "UserMfaEnrollment",
    "TenantCalendarConsent",
    "UserCalendarConnection",
    "UserCalendarEventMapping",
    "UserNotificationPreference",
    "PasskeyPhoneLink",
    "UserPasskey",
    "UserSession",
    "Vendor",
    "VendorAnswerProposal",
    "VendorAssessment",
    "VendorAssessmentAnswer",
    "VendorAssessmentTemplate",
    "VendorAssessmentTemplateQuestion",
    "VendorAssessmentTemplateSection",
    "VendorContact",
    "VendorDocExtraction",
    "VendorDocument",
    "VendorEvidenceBundle",
    "VendorEvidenceBundleItem",
    "VendorLink",
    "VendorMonitor",
    "VendorPostureEvent",
    "VendorRelationship",
    "WorkflowRun",
    "WorkflowStep",
];

describe("Tenant-model isolation forward-lock", () => {
    const tenantModels = parseSchemaModels()
        .filter((m) => m.fields.some((f) => f.name === "tenantId"))
        .map((m) => m.name);
    const classified = new Set([...Object.keys(ISOLATION_TESTED), ...ISOLATION_BASELINE]);

    it("every tenant-scoped model is classified (TESTED or BASELINE) — new models fail here", () => {
        const unclassified = tenantModels.filter((m) => !classified.has(m));
        // A new tenant model trips this. Fix: add a two-tenant behavioural test
        // and list it in ISOLATION_TESTED, or add the model to ISOLATION_BASELINE
        // (rls-coverage is the interim structural proof) with the intent to follow up.
        expect(unclassified).toEqual([]);
    });

    it("no model is in BOTH sets (TESTED xor BASELINE)", () => {
        const both = Object.keys(ISOLATION_TESTED).filter((m) => ISOLATION_BASELINE.includes(m));
        expect(both).toEqual([]);
    });

    it("every dedicated isolation-test file exists", () => {
        const missing = Object.entries(ISOLATION_TESTED).filter(([, f]) => !exists(f)).map(([m]) => m);
        expect(missing).toEqual([]);
    });

    it("no stale classifications — every classified model still exists + is tenant-scoped", () => {
        const live = new Set(tenantModels);
        const stale = [...classified].filter((m) => !live.has(m));
        expect(stale).toEqual([]);
    });
});
