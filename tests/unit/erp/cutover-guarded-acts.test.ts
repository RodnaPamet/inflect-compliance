/**
 * Every ERP act that issues, pays, files or tells an authority asks who the
 * writer of that area is (Inflect Business P27). The list names each function;
 * a function that stops asking, or asks about another area, fails here. A new
 * act adds its line. What each refusal does is proved in
 * tests/integration/erp-cutover-guard*.test.ts.
 */
import * as fs from 'fs';
import { allCallExpressionsOf, codeOf, functionBodyOf } from '../../helpers/source-blocks';
import { repoRelativeFiles } from '../../helpers/repo-files';

const ROOT = 'src/app-layer/usecases/erp/';
const GUARD = 'assertErpEffectsOpenInTx';

const ACTS: ReadonlyArray<readonly [file: string, fn: string, domain: string, act: 'ISSUE' | 'SEND']> = [
    // An invoice from a routed source and one written here are both issued by it.
    ['sales-documents.ts', 'issueInvoiceInTx', 'SALES', 'ISSUE'],
    ['sales-documents.ts', 'issueErpSalesNote', 'SALES', 'ISSUE'],
    ['sales-documents.ts', 'voidErpSalesDocument', 'SALES', 'ISSUE'],
    ['sales-cancellation.ts', 'drawUpErpCancellationProtocol', 'SALES', 'ISSUE'],
    ['self-charge-protocols.ts', 'issueErpSelfChargeProtocol', 'SALES', 'ISSUE'],
    ['self-charge-protocols.ts', 'voidErpSelfChargeProtocol', 'SALES', 'ISSUE'],
    ['due-reminders.ts', 'sendErpDueReminders', 'SALES', 'SEND'],
    ['due-reminders.ts', 'deliverQueuedReminders', 'SALES', 'SEND'],
    ['payment-approvals.ts', 'decideErpPaymentBatch', 'PAYMENTS', 'ISSUE'],
    ['cash-vouchers.ts', 'decideErpCashVoucher', 'PAYMENTS', 'ISSUE'],
    ['payment-dispatch.ts', 'releaseErpPaymentBatch', 'PAYMENTS', 'SEND'],
    ['payment-dispatch.ts', 'exportErpPaymentFile', 'PAYMENTS', 'SEND'],
    // `advance` makes every step of a packet; it asks when the step is the approval.
    ['filing/packets.ts', 'advance', 'FILINGS', 'ISSUE'],
    ['tax-packages.ts', 'advance', 'FILINGS', 'ISSUE'],
    ['filing/packets.ts', 'readErpFilingFile', 'FILINGS', 'SEND'],
    ['tax-packages.ts', 'readErpTaxFile', 'FILINGS', 'SEND'],
    ['filings.ts', 'handOffErpFiling', 'FILINGS', 'SEND'],
    ['filing/attempts.ts', 'handOffErpFilingAttempt', 'FILINGS', 'SEND'],
    ['statements/publication.ts', 'prepareErpPublicationPackage', 'FILINGS', 'SEND'],
    ['hr/payroll/run-decisions.ts', 'approveErpPayRun', 'PAYROLL', 'ISSUE'],
    ['hr/payroll/instructions.ts', 'completeErpSalaryInstructions', 'PAYROLL', 'ISSUE'],
    ['hr/payroll/instruction-payments.ts', 'registerSalaryPayments', 'PAYROLL', 'ISSUE'],
    ['hr/declarations/payments.ts', 'proposeDeclarationPayments', 'PAYROLL', 'ISSUE'],
    ['hr/declarations/declarations.ts', 'approveDeclaration', 'PAYROLL', 'ISSUE'],
    ['hr/declarations/attempts.ts', 'handOffAttempts', 'PAYROLL', 'SEND'],
    ['hr/submissions.ts', 'approveSubmission', 'PAYROLL', 'ISSUE'],
    ['hr/submissions.ts', 'stepSubmission', 'PAYROLL', 'SEND'],
    ['hr/benefits/certificates.ts', 'approveNoiCertificate', 'PAYROLL', 'ISSUE'],
    ['hr/official-files.ts', 'keepOfficialFileInTx', 'PAYROLL', 'ISSUE'],
    ['hr/year-end/settlements.ts', 'approveYearSettlement', 'PAYROLL', 'ISSUE'],
    ['hr/year-end/statements.ts', 'approveYearStatement', 'PAYROLL', 'ISSUE'],
    ['stock-journal.ts', 'postStockMovementInTx', 'STOCK', 'ISSUE'],
    ['costing/exports.ts', 'approveErpStockExport', 'STOCK', 'SEND'],
];

const read = (file: string) => fs.readFileSync(ROOT + file, 'utf8');

it.each(ACTS)('%s: %s asks about %s before it may %s', (file, fn, domain, act) => {
    const calls = allCallExpressionsOf(functionBodyOf(read(file), fn), GUARD);
    expect(calls).toHaveLength(1);
    if (fn !== 'handOffErpFiling') expect(calls[0]).toContain(`domain: '${domain}'`);
    expect(calls[0]).toContain(`act: '${act}'`);
});

it('a social insurance filing asks about payroll, the others about filings', () => {
    expect(allCallExpressionsOf(functionBodyOf(read('filings.ts'), 'handOffErpFiling'), GUARD)[0])
        .toContain("domain: f.service === 'SOCIAL_INSURANCE_DECLARATION' ? 'PAYROLL' : 'FILINGS'");
});

it('the approvals of a tax package and of a filing packet go through that step', () => {
    for (const [file, fn] of [['filing/packets.ts', 'approveErpFilingPacket'], ['tax-packages.ts', 'approveErpTaxPackage']]) {
        const calls = allCallExpressionsOf(functionBodyOf(read(file), fn), 'advance');
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("to: 'APPROVED'");
    }
});

it('nothing asks without its line in the list', () => {
    const found: Record<string, number> = {};
    for (const file of repoRelativeFiles().filter((f) => f.startsWith('src/') && /\.tsx?$/.test(f) && !f.endsWith('/cutover/authority.ts'))) {
        const src = fs.readFileSync(file, 'utf8');
        if (!src.includes(GUARD)) continue;
        const n = allCallExpressionsOf(codeOf(src), GUARD).length;
        if (n > 0) found[file.replace(ROOT, '')] = n;
    }
    const listed: Record<string, number> = {};
    for (const [file] of ACTS) listed[file] = (listed[file] ?? 0) + 1;
    expect(found).toEqual(listed);
});

it('stock asks only after a restore: recording a movement is open before the cutover', () => {
    expect(allCallExpressionsOf(functionBodyOf(read('stock-journal.ts'), 'postStockMovementInTx'), GUARD)[0]).toContain('bookId: null');
});
