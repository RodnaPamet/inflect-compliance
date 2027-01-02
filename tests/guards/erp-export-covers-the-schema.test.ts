/**
 * ERP's owner export (#6956): every table and every column of ERP is either in the export or
 * named, with the reason, in `src/lib/erp/export/left-out.ts`; a record that a page of ERP
 * shows only with a restricted key is in a kind that asks for that key; and no cursor is too
 * long for the door that takes it. How the shapes are held against the schema is in
 * `tests/helpers/export-coverage.ts`.
 */
import * as fs from 'node:fs';

import { SORTS } from '@/app-layer/usecases/erp/owner-export';
import { fitting, ROWS_OF } from '@/app-layer/usecases/erp/owner-export-rows';
import { COLUMNS_LEFT_OUT, COLUMNS_LEFT_OUT_EVERYWHERE, MODELS_LEFT_OUT } from '@/lib/erp/export/left-out';
import * as shapes from '@/lib/erp/export/shapes';
import { ERP_EXPORT_KINDS, ERP_EXPORT_NEEDS } from '@/lib/modules/erp/exports';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';

import { exportCoverage } from '../helpers/export-coverage';

const READER = 'src/app-layer/usecases/erp/owner-export.ts';

const coverage = exportCoverage({
    shapesFile: 'src/lib/erp/export/shapes.ts',
    shapes,
    own: (model) => model.name.startsWith('Erp'),
    leftOut: { models: MODELS_LEFT_OUT, columnsEverywhere: COLUMNS_LEFT_OUT_EVERYWHERE, columns: COLUMNS_LEFT_OUT },
});

/**
 * Every encrypted column of the export with its kind and the keys that kind asks for. A new one is
 * added once its page in ERP has been read: the kind asks for every key that page asks for, or the
 * record goes into another kind. Without a key are those whose page asks only for what an Owner's
 * role carries. The number of a customer or a supplier who is a person is whole in `saftPartyJson`,
 * as in the file that goes to the tax office, and masked on its page.
 */
const SEALED: readonly string[] = [
    'parties-and-items: ErpVatNumberCheck.viesAnswerText',
    'sales: ErpSalesOrder.orderClosingNote',
    'purchasing: ErpBillOrderStatement.orderStatementNote',
    'tax: ErpTaxFilerProfile.taxFilerJson',
    'tax: ErpTaxPackageFile.taxFileBase64',
    'filings: ErpFilingPacketPart.filingPartBase64',
    'payroll (payroll): ErpFilingPacketPart.filingPartBase64',
    'filings: ErpCitEntry.citExplanation',
    'filings: ErpCitProfile.citProfileJson',
    'filings: ErpSaftProfile.saftProfileJson',
    'filings: ErpSaftParty.saftPartyJson',
    'cutover: ErpMigrationRow.migrationContent',
    'bank (bank): ErpMigrationRow.migrationContent',
    'employment (payroll): ErpMigrationRow.migrationContent',
    'payroll (payroll): ErpMigrationRow.migrationContent',
    'bank (bank): ErpBankAccount.bankIdentifier',
    'bank (bank): ErpBankStatementLine.bankNarrative, payerText, payerIdentifier, paymentReference, originalLineText',
    'bank (bank): ErpBankMovement.paymentReference',
    'bank (bank): ErpBankMatch.matchNote',
    'payments (treasury): ErpPayee.payeeLegalName, payeeAccountNumber',
    'payroll-payments (treasury, payroll): ErpPayee.payeeLegalName, payeeAccountNumber',
    'payments (treasury): ErpPaymentObligation.obligationLabel',
    'payroll-payments (treasury, payroll): ErpPaymentObligation.obligationLabel',
    'payments (treasury): ErpCashVoucher.voucherMemo',
    'payroll-payments (treasury, payroll): ErpCashVoucher.voucherMemo',
    'payments (treasury): ErpCashCount.countNote',
    'employment (payroll): ErpEmploymentSubmission.registerPayload, registerRefusalText',
    'absence (payroll, medical): ErpAbsence.medicalCertificateRef, medicalNote',
    'absence (payroll, medical): ErpLabourRecord.labourFacts',
    'absence (payroll, medical): ErpSickDocument.sickDocumentDetails, insuredServiceStatement, sickHoldReference',
    'payroll (payroll): ErpPayrollHistoryMonth.historyFigures',
    'payroll (payroll): ErpPayComponent.componentLabel, componentAmount',
    'payroll (payroll): ErpPayRun.runNote, specialistNote',
    'payslips (payroll, medical): ErpPayslip.frozenInput, payslipFigures, payslipDelta',
    'payslips (payroll, medical): ErpReliefStatement.reliefFacts',
    'payslips (payroll, medical): ErpYearSettlement.yearFacts, yearFigures, differenceEvidence',
    'payslips (payroll, medical): ErpYearStatement.statementRows',
    'payslips (payroll, medical): ErpOfficialFile.officialFileBase64',
    'declarations (payroll): ErpOfficialFile.officialFileBase64',
    'sick-pay (payroll, medical, bank): ErpOfficialFile.officialFileBase64',
    'declarations (payroll): ErpDeclarationEmployerDetail.employerFilingDetails',
    'declarations (payroll): ErpInsuredPersonDetail.insuredDetails',
    'sick-pay (payroll, medical, bank): ErpInsuredPersonDetail.insuredDetails',
    'declarations (payroll): ErpDeclarationDispute.disputeNote',
    'declarations (payroll): ErpDeclarationProtocol.protocolBase64',
    'sick-pay (payroll, medical, bank): ErpDeclarationProtocol.protocolBase64',
    'sick-pay (payroll, medical, bank): ErpBenefitChange.benefitChangeDetails',
    'sick-pay (payroll, medical, bank): ErpNoiCertificate.certificatePayload',
    'salary-accounts (payroll, bank): ErpEmployeeStatutoryRecord.statutoryName, personalIdentifier, bankIban',
    'salary-accounts (payroll, bank): ErpSalaryInstruction.instructionAmount, instructionIban, instructionPayee',
];

/** What the export reads under a record without counting it first, and why that is never much. */
const STAY_FEW: Readonly<Record<string, string>> = {
    'ErpBook.periods': 'twelve a year',
    'ErpBook.policies': 'one for each change of a book’s rules',
    'ErpBook.issuerRoutes': 'one for each way out of a book',
    'ErpCloseRun.adjustments': 'ten close runs a page, at most 500 each (`CLOSE_ADJUSTMENTS_MAX`)',
    'ErpCloseRun.items': 'the steps of a close, which the code names',
    'ErpCloseRun.snapshots': 'one for each time a close is reckoned again',
    'ErpCustomer.taxRegistrations': 'one a country',
    'ErpCutover.domains': 'the areas of ERP, which the code names',
    'ErpCutover.items': 'the lines of the checklist, which the code names',
    'ErpCutover.signatures': 'who signed it',
    'ErpSupplier.taxRegistrations': 'one a country',
    'ErpDeclaration.columns': 'ten declarations a page, at most `D6_COLUMNS_MAX` each',
    'ErpDeclaration.liabilities': 'one for each tax and insurance',
    'ErpDeclarationAttempt.events': 'the steps of one attempt',
    'ErpFilingAttempt.events': 'the steps of one attempt',
    'ErpEmployment.contractVersions': 'one for each change of a contract',
    'ErpEmployment.events': 'one for each change of a contract',
    'ErpItem.barcodes': 'one for each package of an item',
    'ErpItem.conversions': 'one for each unit of an item',
    'ErpItem.stockRule': 'one at most',
    'ErpJournal.source': 'one at most',
    'ErpMigrationPack.parts': 'one for each kind of record, which the code names',
    'ErpParallelRun.checks': 'ten months a page, each area compared a few times',
    'ErpParallelCheck.variances': 'one for each figure compared',
    'ErpPayRun.obligations': 'one for each tax and insurance',
    'ErpPaymentBatch.approvals': 'who approved it',
    'ErpPaymentBatch.dispatches': 'one for each time it was handed over',
    'ErpPaymentInstruction.notices': 'what the bank said of one payment',
    'ErpValueEntry.lines': 'one for each account an entry moves',
    'ErpStatementSet.packages': 'one for each time it was published',
    'ErpStatementSet.signoffs': 'who signed it',
    'ErpTaxPackage.events': 'the steps of one package',
    'ErpTaxPackage.signoffs': 'who signed it',
    'ErpWarehouse.authorities': 'one for each change of who keeps its stock',
    'FixedAsset.components': 'at most twenty (`ASSET_COMPONENTS_MAX`)',
    'FixedAsset.allocations': 'one for each change of who bears the cost',
    'FixedAsset.events': 'what happened to one asset',
};

describe('ERP’s owner export against the schema', () => {
    it('finds the schema, the shapes and what they read', () => {
        expect(coverage.models.length).toBeGreaterThan(140);
        expect(coverage.roots.length).toBeGreaterThan(70);
        expect(coverage.exported.get('ErpJournalLine')!.size).toBeGreaterThan(5);
    });

    it('has every model of ERP in the export or left out with a reason, never both', () => {
        expect(coverage.modelFaults()).toEqual({ undecided: [], both: [], gone: [] });
        for (const reason of Object.values(MODELS_LEFT_OUT)) expect(reason.length).toBeGreaterThan(15);
    });

    it('has every column of an exported model in the export or left out with a reason, never both', () => {
        expect(coverage.columnFaults()).toEqual({ undecided: [], both: [], gone: [] });
    });

    it('exports no column that holds a secret, a token or a key of the store', () => {
        // `KEP` or `PIK`: which kind of signature the agency takes, never the signature.
        expect(coverage.columnsLike(/token|secret|credential|storageKey|pathKey|activationCode/i)).toEqual(['ErpNapAuthority.credentialKind']);
        expect(coverage.columnsLike(/seal$/i)).toEqual([]);
    });

    it('writes a date without a time as a date, and the two instants of that name as instants', () => {
        expect(coverage.dateFaults(shapes.DATE_ONLY, shapes.INSTANTS)).toEqual([]);
    });

    it('reads every shape, each sort of record once in its kind, with a cursor that fits', () => {
        const reader = fs.readFileSync(READER, 'utf8');
        expect(coverage.roots.map((r) => r.shape).filter((shape) => !reader.includes(`shapes.${shape}`))).toEqual([]);
        for (const kind of ERP_EXPORT_KINDS) {
            const records = SORTS[kind].map((s) => s.record);
            expect(records.length).toBeGreaterThan(0);
            expect(new Set(records).size).toBe(records.length);
            // `<record>:<id>`, a uuid at most, in the 64 characters the Platform admits.
            for (const record of records) expect(`${record}:${'x'.repeat(36)}`.length).toBeLessThanOrEqual(64);
        }
    });

    it('counts the rows under a record before it reads them, or knows why they stay few', () => {
        const counts = fs.readFileSync('src/app-layer/usecases/erp/owner-export-rows.ts', 'utf8');
        const uncounted = [...coverage.under].filter(([, model]) => !counts.includes(`db.${model[0]!.toLowerCase()}${model.slice(1)}.groupBy(`)).map(([relation]) => relation);
        expect(uncounted.sort()).toEqual(Object.keys(STAY_FEW).sort());
        // And each count is asked for by the sort it counts.
        const records = new Set(Object.values(SORTS).flatMap((sorts) => sorts.filter((sort) => sort.fit).map((sort) => sort.record)));
        expect(Object.keys(ROWS_OF).filter((record) => !records.has(record))).toEqual([]);
    });

    it('ends a page where the limit is reached, after one record at least', () => {
        expect([fitting([], 5), fitting([9, 1], 5), fitting([2, 3, 1], 5), fitting([0, 0, 0], 5)]).toEqual([1, 1, 2, 3]);
    });

    it('names every encrypted column with the keys its kind asks for', () => {
        // Which kinds read a model by one of its shapes, by the text of the reader.
        const reader = fs.readFileSync(READER, 'utf8').split('\n');
        const kindsOf = new Map<string, Set<string>>();
        let kind = '';
        for (const line of reader) {
            const opens = /^ {4}'?([a-z-]+)'?: \[/.exec(line);
            if (opens) kind = opens[1]!;
            if (kind === '') continue;
            for (const { shape, model } of coverage.roots) if (new RegExp(`shapes\\.${shape}\\b`).test(line)) kindsOf.set(model, (kindsOf.get(model) ?? new Set()).add(kind));
        }
        const open = [...kindsOf].flatMap(([model, kinds]) => {
            const sealed = (ENCRYPTED_FIELDS as Readonly<Record<string, readonly string[]>>)[model] ?? [];
            const read = sealed.filter((column) => coverage.exported.get(model)!.has(column));
            const asks = (k: string) => (ERP_EXPORT_NEEDS as Readonly<Record<string, readonly string[]>>)[k]?.map((key) => /^erp\.(\w+)_view$/.exec(key)![1]).join(', ');
            return read.length === 0 ? [] : [...kinds].map((k) => `${k}${asks(k) === undefined ? '' : ` (${asks(k)})`}: ${model}.${read.join(', ')}`);
        });
        expect(open).toEqual(SEALED);
    });
});
