/**
 * The master-key rotation re-wraps every ERP ciphertext, frozen rows included
 * (Inflect Business P25).
 *
 * The rotation writes `v1:` over `v1:` (the previous master key to the current
 * one) and the tenant's own rotation writes `v2:`. ERP freezes a row once it
 * says something for good, so its triggers admit exactly those two re-wraps:
 * otherwise a closed order would refuse the rotation, and its note would be
 * unreadable once the old key is retired. As
 * `crm-key-rotation-rewrap.test.ts`, this runs the REAL rotation across a real
 * key swap over every `Erp` model in the manifest: a model added there needs a
 * seed here.
 *
 * Rows are inserted with the triggers off (the CHECKs still hold): the property
 * under test is the UPDATE triggers.
 */
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { createTenantWithDek, _resetTenantDekCache } from '@/lib/security/tenant-key-manager';
import { decryptField, encryptField, hashForLookup, _resetKeyCache } from '@/lib/security/encryption';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';

const d = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

// Throwaway key material for a test database; never a real key.
const KEY_A = 'erp-rewrap-rotation-test-key-a-0000000000000000000'; // pragma: allowlist secret
const KEY_B = 'erp-rewrap-rotation-test-key-b-1111111111111111111'; // pragma: allowlist secret

const HEX = 'ab'.repeat(32);
const NOW = '2026-12-22T10:00:00.000Z';

/** Each table in the state it is frozen in; every value is text, cast by the column, or a JSON object. */
const SEED: Record<string, Record<string, string | object>> = {
    ErpSalesOrder: {
        orderNumber: '1', customerId: 'erp-rewrap-customer', warehouseId: 'erp-rewrap-warehouse', orderedDay: '2026-12-01', currency: 'EUR',
        status: 'CLOSED', lineCount: '1', netMinor: '100', confirmedByUserId: 'erp-rewrap-user', confirmedAt: NOW, confirmRule: 'AUTHOR_ALLOWED',
        createdByUserId: 'erp-rewrap-user', commandId: 'erp-rewrap-order', commandHash: HEX,
        closeCode: 'OTHER', closedByUserId: 'erp-rewrap-user', closedAt: NOW, closeCommandId: 'erp-rewrap-close', closeCommandHash: HEX,
    },
    ErpBillOrderStatement: {
        billId: 'erp-rewrap-bill', reasonCode: 'OTHER', statedByUserId: 'erp-rewrap-user', commandId: 'erp-rewrap-statement', commandHash: HEX,
    },
    ErpEmployeeStatutoryRecord: {
        employeeId: 'erp-rewrap-employee', identifierKind: 'EGN', personalIdentifierHash: HEX,
        createdByUserId: 'erp-rewrap-user', updatedByUserId: 'erp-rewrap-user', updatedAt: NOW,
    },
    ErpEmploymentContractVersion: {
        employmentId: 'erp-rewrap-employment', revision: '1', changeKind: 'INITIAL', signedOn: '2026-12-01', effectiveFrom: '2026-12-01',
        positionTitle: 'Warehouse worker', occupationCode: '93330001', contractBasis: 'INDEFINITE', workDays: '{1,2,3,4,5}',
        dailyMinutes: '480', startMinute: '540', breakMinutes: '60', annualLeaveDays: '20', salaryCurrency: 'EUR',
        contentHash: HEX, createdByUserId: 'erp-rewrap-user',
    },
    ErpEmploymentSubmission: {
        employmentId: 'erp-rewrap-employment', eventId: 'erp-rewrap-event', attempt: '1', submissionKind: 'INITIAL', status: 'REJECTED',
        payloadHash: HEX, submitBy: '2026-12-04', preparedByUserId: 'erp-rewrap-user', validatedAt: NOW,
        approvedByUserId: 'erp-rewrap-approver', approvedAt: NOW, authorityId: 'erp-rewrap-authority',
        handedOffByUserId: 'erp-rewrap-user', handedOffAt: NOW, portalReference: 'erp-rewrap-1', receivedOn: '2026-12-02',
        protocolReference: 'erp-rewrap-2', protocolOn: '2026-12-02', protocolSha256: HEX, resultRecordedAt: NOW,
        resultByUserId: 'erp-rewrap-user', outcomeCode: 'OTHER', remediateBy: '2026-12-05', updatedAt: NOW,
    },
    ErpAbsence: {
        employmentId: 'erp-rewrap-employment', absenceKind: 'SICKNESS', absenceStatus: 'APPROVED', startsOn: '2026-12-07', endsOn: '2026-12-08',
        workingDays: '2', requestedByUserId: 'erp-rewrap-user', decidedByUserId: 'erp-rewrap-user', decidedAt: NOW, updatedAt: NOW,
    },
    ErpTaxFilerProfile: { bookId: 'erp-rewrap-book', revision: '1', createdByUserId: 'erp-rewrap-user' },
    ErpTaxPackageFile: { packageId: 'erp-rewrap-package', fileKind: 'DEKLAR', fileSha256: HEX, byteLength: '10', recordCount: '1' },
    ErpTaxBridgeSignoff: {
        packageId: 'erp-rewrap-package', groupCode: 'UNEXPLAINED', differenceMinor: '1', signoffCode: 'OTHER', signedByUserId: 'erp-rewrap-user',
    },
    ErpVatNumberCheck: {
        bookId: 'erp-rewrap-book', partyKind: 'CUSTOMER', partyId: 'erp-rewrap-party', registrationId: 'erp-rewrap-registration', viesCountryCode: 'DE', checkedNumber: '123456789',
        checkSource: 'VIES', outcome: 'VALID', answeredOn: '2026-12-01', answerHash: HEX, requestedByUserId: 'erp-rewrap-user', settledAt: NOW, commandId: 'erp-rewrap-vat-check',
    },
    ErpCitEntry: {
        bookId: 'erp-rewrap-book', taxYear: '2026', entryKind: 'ADJUSTMENT', entryCode: '1500', amountMinor: '100', proofRef: 'erp-rewrap-proof',
        entryStatus: 'REMOVED', statedByUserId: 'erp-rewrap-user', removedByUserId: 'erp-rewrap-user', removedAt: NOW,
        commandId: 'erp-rewrap-cit', commandHash: HEX, version: '2',
    },
    ErpCitProfile: { bookId: 'erp-rewrap-book', revision: '1', changedByUserId: 'erp-rewrap-user' },
    ErpSaftProfile: { bookId: 'erp-rewrap-book', revision: '1', changedByUserId: 'erp-rewrap-user' },
    ErpSaftParty: { bookId: 'erp-rewrap-book', partyKind: 'CUSTOMER', partyId: 'erp-rewrap-party', revision: '1', changedByUserId: 'erp-rewrap-user' },
    ErpFilingPacketPart: { packetId: 'erp-rewrap-packet', partKind: 'SAFT_XML', partNo: '1', partSha256: HEX, byteLength: '10', recordCount: '1' },
    ErpBankAccount: {
        bookId: 'erp-rewrap-book', accountLabel: 'Rewrap', identifierKind: 'IBAN', bankIdentifierHash: HEX, bankIdentifierTail: '1234',
        currency: 'EUR', ledgerAccountId: 'erp-rewrap-ledger', accountStatus: 'CLOSED', closedAt: NOW, closedByUserId: 'erp-rewrap-user',
        createdByUserId: 'erp-rewrap-user',
    },
    ErpBankStatementLine: {
        statementId: 'erp-rewrap-statement', bankAccountId: 'erp-rewrap-bank', lineNo: '1', bookingDay: '2026-12-01', valueDay: '2026-12-01',
        signedMinor: '100', currency: 'EUR', payerIdentifierHash: HEX, payerIdentifierTail: '1234', lineState: 'SAME', movementId: 'erp-rewrap-movement',
    },
    ErpBankMovement: {
        bookId: 'erp-rewrap-book', bankAccountId: 'erp-rewrap-bank', firstLineId: 'erp-rewrap-line', firstSource: 'FILE',
        bookingDay: '2026-12-01', valueDay: '2026-12-01', signedMinor: '100', currency: 'EUR',
    },
    // A revoked feed keeps no token, so the one that holds a ciphertext is live.
    ErpBankFeedConnection: {
        bookId: 'erp-rewrap-book', bankAccountId: 'erp-rewrap-bank', feedProvider: 'SYNTHETIC', consentScope: 'TRANSACTIONS_READ',
        consentReference: 'erp-rewrap-consent', consentedByUserId: 'erp-rewrap-user', consentedAt: NOW, consentExpiresOn: '2027-03-01',
    },
    ErpBankMatch: {
        bookId: 'erp-rewrap-book', matchStatus: 'REJECTED', proposalSource: 'PERSON', proposedByUserId: 'erp-rewrap-user',
        reasonCodes: '{CHOSEN_BY_HAND}', matchScore: '0', entryDay: '2026-12-01', currency: 'EUR', bookMinor: '100',
        commandId: 'erp-rewrap-match', commandHash: HEX, decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW, rejectionCode: 'OTHER',
    },
    ErpPayComponent: {
        employmentId: 'erp-rewrap-employment', componentKind: 'BONUS', fromPeriod: '2026-12', toPeriod: '2026-12', sourceReference: 'erp-rewrap',
        componentStatus: 'ENDED', recordedByUserId: 'erp-rewrap-user', endedByUserId: 'erp-rewrap-user', endedAt: NOW,
    },
    ErpLabourRecord: {
        employmentId: 'erp-rewrap-employment', recordKind: 'SERVICE_BEFORE', subjectKey: '-', recordNo: '1', recordedByUserId: 'erp-rewrap-user',
    },
    ErpReliefStatement: {
        employmentId: 'erp-rewrap-employment', effectiveFrom: '2027-01', statementNumber: '1', sourceReference: 'erp-rewrap', recordedByUserId: 'erp-rewrap-user',
    },
    ErpPayRun: {
        bookId: 'erp-rewrap-book', periodCode: '2026-12', runKind: 'REGULAR', runNumber: '1', sequence: '0', runStatus: 'APPROVED',
        accrualOn: '2026-12-31', paymentOn: '2027-01-05', withholdingOn: '2027-01-05', rulesetCode: 'BG-2026-08', rulesetHash: HEX, rulesJson: {},
        ruleReviewId: 'erp-rewrap-review', profileId: 'erp-rewrap-profile', profileJson: {}, timeRevision: '1', timeContentHash: HEX,
        engineVersion: 'erp-rewrap/1', inputsHash: HEX, resultsHash: HEX, peopleCount: '1', isolatedCount: '0', totalsJson: {},
        preparedByUserId: 'erp-rewrap-user', submittedByUserId: 'erp-rewrap-user', submittedAt: NOW, decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW,
        commandId: 'erp-rewrap-run', approverEnteredPay: 'false', isolatedAcknowledged: 'false', smallGroupAcknowledged: 'false',
    },
    ErpPayslip: { runId: 'erp-rewrap-run', employmentId: 'erp-rewrap-employment', slipStatus: 'CALCULATED', inputHash: HEX, figuresHash: HEX },
    ErpSalaryInstruction: {
        runId: 'erp-rewrap-run', employmentId: 'erp-rewrap-employment', instructionKey: 'payroll:erp-rewrap-run:erp-rewrap-employment:1',
        payOn: '2027-01-05', instructionStatus: 'WITHDRAWN', withdrawalCode: 'WRONG_ACCOUNT', withdrawnByUserId: 'erp-rewrap-user', withdrawnAt: NOW,
    },
    ErpPayee: {
        bookId: 'erp-rewrap-book', payeeKind: 'OTHER', payeeAccountHash: HEX, payeeAccountTail: '1234', payeeBic: 'BNBGBGSF',
        payeeStatus: 'REJECTED', payeeRejectCode: 'OTHER', decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW,
        createdByUserId: 'erp-rewrap-user', commandId: 'erp-rewrap-payee', commandHash: HEX,
    },
    ErpPaymentObligation: {
        bookId: 'erp-rewrap-book', obligationKind: 'TAX', obligationSource: 'STATED', sourceKey: 'erp-rewrap', payeeId: 'erp-rewrap-payee',
        ledgerAccountId: 'erp-rewrap-account', amountMinor: '100', currency: 'EUR', dueDay: '2026-12-31', obligationStatus: 'REJECTED',
        createdByUserId: 'erp-rewrap-user', decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW, commandId: 'erp-rewrap-amount', commandHash: HEX,
    },
    ErpPaymentInstruction: {
        bookId: 'erp-rewrap-book', batchId: 'erp-rewrap-batch', position: '1', itemKind: 'OBLIGATION', obligationId: 'erp-rewrap-amount',
        payeeId: 'erp-rewrap-payee', amountMinor: '100', currency: 'EUR', endToEndRef: 'ERP-REWRAP-1', lineState: 'WITHDRAWN',
    },
    ErpCashVoucher: {
        bookId: 'erp-rewrap-book', cashBoxId: 'erp-rewrap-box', voucherNumber: '1', voucherKind: 'PAYMENT', amountMinor: '100', currency: 'EUR',
        voucherDay: '2026-12-01', counterAccountId: 'erp-rewrap-account', voucherStatus: 'REJECTED', voucherRejectCode: 'OTHER',
        createdByUserId: 'erp-rewrap-user', decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW, commandId: 'erp-rewrap-voucher', commandHash: HEX,
    },
    ErpCashCount: {
        bookId: 'erp-rewrap-book', cashBoxId: 'erp-rewrap-box', countDay: '2026-12-01', denominationsJson: {}, countedMinor: '100', expectedMinor: '100',
        varianceMinor: '0', currency: 'EUR', countedByUserId: 'erp-rewrap-user', countStatus: 'ACCEPTED', reviewedByUserId: 'erp-rewrap-approver',
        reviewedAt: NOW, commandId: 'erp-rewrap-count', commandHash: HEX,
    },
    // P24: a filed declaration, its protocol, a closed doubt, and НОИ's papers.
    ErpInsuredPersonDetail: {
        employmentId: 'erp-rewrap-employment', detailKind: 'DECLARATION', detailHash: HEX, updatedByUserId: 'erp-rewrap-user', updatedAt: NOW,
    },
    ErpDeclarationRecord: {
        declarationId: 'erp-rewrap-declaration', employmentId: 'erp-rewrap-employment', recordPosition: '1', recordCode: 'INITIAL', recordHash: HEX,
        recordKeyHash: HEX, recordResult: 'ACCEPTED', resultCodes: '{}', acceptedReference: 'erp-rewrap-1', resultAt: NOW,
    },
    ErpDeclarationColumn: {
        declarationId: 'erp-rewrap-declaration', columnPosition: '1', columnCode: 'REGULAR', paymentCode: '5', columnMonth: '2026-12',
        columnDay: '2026-12-31', columnHash: HEX, columnResult: 'ACCEPTED', resultCodes: '{}', acceptedReference: 'erp-rewrap-1', resultAt: NOW,
    },
    ErpDeclarationDispute: {
        bookId: 'erp-rewrap-book', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-12', openCode: 'FIGURES_DIFFER',
        openedByUserId: 'erp-rewrap-user', closeCode: 'RECONCILED', closedByUserId: 'erp-rewrap-approver', closedAt: NOW, version: '2',
    },
    ErpDeclarationEmployerDetail: { bookId: 'erp-rewrap-book', activityRow: '62', updatedByUserId: 'erp-rewrap-user', updatedAt: NOW },
    ErpOfficialFile: {
        bookId: 'erp-rewrap-book', fileSubject: 'DECLARATION', subjectId: 'erp-rewrap-declaration', layoutCode: 'NAP_D1', layoutSha256: HEX, writerCode: 'w/1', contentHash: HEX,
        officialName: 'EMPL2021.TXT', fileSha256: HEX, byteLength: '10', producedByUserId: 'erp-rewrap-user',
    },
    ErpYearSettlement: {
        bookId: 'erp-rewrap-book', employeeId: 'erp-rewrap-employee', taxYear: '2026', revision: '1', settlementStatus: 'APPROVED', mainEmployer: 'true', sourceHash: HEX, contentHash: HEX, rulesCode: 'R/1',
        preparedByUserId: 'erp-rewrap-user', decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW, differenceDone: 'true', differenceOn: '2027-01-20', differenceByUserId: 'erp-rewrap-user', differenceRecordedAt: NOW,
        commandId: 'erp-rewrap-settlement', commandHash: HEX, version: '3',
    },
    ErpYearStatement: {
        bookId: 'erp-rewrap-book', taxYear: '2026', sequence: '1', statementStatus: 'APPROVED', peopleCount: '1', contentHash: HEX, preparedByUserId: 'erp-rewrap-user', decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW,
        commandId: 'erp-rewrap-statement', commandHash: HEX, version: '2',
    },
    ErpDeclarationProtocol: {
        attemptId: 'erp-rewrap-attempt', protocolSha256: HEX, protocolMediaType: 'application/pdf', byteLength: '10', recordedByUserId: 'erp-rewrap-user',
    },
    ErpSickDocument: {
        bookId: 'erp-rewrap-book', employmentId: 'erp-rewrap-employment', documentKind: 'SICK_NOTE', documentStatus: 'ANNULLED',
        presentedOn: '2026-12-01', dueOn: '2026-12-10', sickNumberHash: HEX, sickDocumentHash: HEX, serviceStatedByUserId: 'erp-rewrap-user',
        serviceStatedAt: NOW, heldByUserId: 'erp-rewrap-user', heldAt: NOW, releasedByUserId: 'erp-rewrap-user', releasedAt: NOW,
        withdrawalCode: 'ISSUER_ANNULLED', withdrawnByUserId: 'erp-rewrap-user', withdrawnAt: NOW, recordedByUserId: 'erp-rewrap-user',
        commandId: 'erp-rewrap-sick', commandHash: HEX,
    },
    ErpBenefitChange: {
        bookId: 'erp-rewrap-book', employmentId: 'erp-rewrap-employment', documentId: 'erp-rewrap-sick', receivedOn: '2026-12-15', dueOn: '2026-12-18', changeHash: HEX,
        changeStatus: 'WITHDRAWN', recordedByUserId: 'erp-rewrap-user', withdrawnByUserId: 'erp-rewrap-user', withdrawnAt: NOW, commandId: 'erp-rewrap-change', commandHash: HEX, version: '2',
    },
    ErpNoiCertificate: {
        bookId: 'erp-rewrap-book', employmentId: 'erp-rewrap-employment', documentId: 'erp-rewrap-sick', annex: 'ANNEX_9', recordCode: 'PRESENT',
        sequence: '1', contentHash: HEX, keyHash: HEX, sourceHash: HEX, dueOn: '2026-12-10', certificateStatus: 'APPROVED', warningCodes: '{}',
        acceptedWarnings: '{}', preparedByUserId: 'erp-rewrap-user', submittedByUserId: 'erp-rewrap-user', submittedAt: NOW,
        decidedByUserId: 'erp-rewrap-approver', decidedAt: NOW, certificateResult: 'ACCEPTED', resultCodes: '{}', acceptedReference: 'erp-rewrap-2',
        resultAt: NOW, commandId: 'erp-rewrap-certificate', commandHash: HEX,
    },
    ErpMigrationRow: { partId: 'erp-rewrap-part', bookId: 'erp-rewrap-book', rowKind: 'CUSTOMERS', lineNo: '1', sourceId: 'erp-rewrap-source', rowHash: HEX },
    ErpPayrollHistoryMonth: {
        bookId: 'erp-rewrap-book', packId: 'erp-rewrap-pack', rowId: 'erp-rewrap-row', employmentId: 'erp-rewrap-employment', periodCode: '2026-11', figuresHash: HEX,
        createdByUserId: 'erp-rewrap-user',
    },
};

const COLUMNS = Object.entries(ENCRYPTED_FIELDS)
    .filter(([model]) => model.startsWith('Erp'))
    .flatMap(([model, fields]) => fields.map((field) => [model, field] as const));

const plaintextOf = (model: string, field: string) => `erp-rewrap ${model}.${field}`;

d('ERP ciphertexts survive a master-key rotation', () => {
    const prisma: PrismaClient = prismaTestClient();
    const KEYS = ['DATA_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY_PREVIOUS', 'LOOKUP_HASH_KEY'] as const;
    const saved = KEYS.map((name) => [name, process.env[name]] as const);
    const before = new Map<string, string>();
    let tenantId = '';
    let userId = '';

    function useKeys(primary: string, previous?: string) {
        process.env.DATA_ENCRYPTION_KEY = primary;
        if (previous) process.env.DATA_ENCRYPTION_KEY_PREVIOUS = previous;
        else delete process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
        _resetKeyCache();
        _resetTenantDekCache();
    }

    const idOf = (model: string) => `erp-rewrap-${model}-${tenantId}`;

    async function stored(model: string, field: string): Promise<string> {
        const rows = await prisma.$queryRawUnsafe<Array<{ v: string }>>(`SELECT "${field}" AS v FROM "${model}" WHERE "id" = $1`, idOf(model));
        return rows[0].v;
    }

    const write = (model: string, field: string, value: string) =>
        prisma.$executeRawUnsafe(`UPDATE "${model}" SET "${field}" = $1 WHERE "id" = $2`, value, idOf(model));

    /** Outside every trigger: seeding a frozen state, and removing it again. */
    async function withoutTriggers(sql: string, ...params: string[]) {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(sql, ...params);
        });
    }

    beforeAll(async () => {
        // The lookup hashes have their own key, as the runbook's first step gives them.
        process.env.LOOKUP_HASH_KEY = KEY_A;
        useKeys(KEY_A);
        const slug = `erp-rewrap-${Date.now()}`;
        tenantId = (await createTenantWithDek({ name: slug, slug })).id;
        const email = `${slug}@example.test`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'erp rewrap' } })).id;
        for (const [model, fields] of Object.entries(ENCRYPTED_FIELDS).filter(([m]) => m.startsWith('Erp'))) {
            const row: Record<string, string | object> = { ...SEED[model], id: idOf(model), tenantId };
            for (const field of fields) {
                const ciphertext = encryptField(plaintextOf(model, field));
                row[field] = ciphertext;
                before.set(`${model}.${field}`, ciphertext);
            }
            const names = Object.keys(row);
            await withoutTriggers(
                `INSERT INTO "${model}" (${names.map((n) => `"${n}"`).join(',')})
                 SELECT ${names.map((n) => `r."${n}"`).join(',')} FROM jsonb_populate_record(NULL::"${model}", $1::jsonb) r`,
                JSON.stringify(row),
            );
        }
    });

    afterAll(async () => {
        for (const model of new Set(COLUMNS.map(([m]) => m))) await withoutTriggers(`DELETE FROM "${model}" WHERE "tenantId" = $1`, tenantId);
        for (const [name, value] of saved) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        _resetKeyCache();
        _resetTenantDekCache();
        await prisma.$disconnect();
    });

    it('has a frozen row of every ERP model that keeps a ciphertext', () => {
        expect(COLUMNS.length).toBeGreaterThan(0);
        expect([...new Set(COLUMNS.map(([model]) => model))].sort()).toEqual(Object.keys(SEED).sort());
    });

    it.each(COLUMNS)('%s.%s refuses words that are not a re-wrap', async (model, field) => {
        await expect(write(model, field, 'other words')).rejects.toThrow(/ERP_[A-Z_]+/);
        expect(await stored(model, field)).toBe(before.get(`${model}.${field}`));
    });

    it('re-wraps every column, which still reads once the old key is retired', async () => {
        useKeys(KEY_B, KEY_A);
        const result = await runKeyRotation({ tenantId, initiatedByUserId: userId });
        const swept = COLUMNS.map(([model, field]) => result.perField.find((f) => f.model === model && f.field === field));
        expect(swept).toEqual(COLUMNS.map(() => expect.objectContaining({ scanned: 1, rewritten: 1, errors: 0 })));

        useKeys(KEY_B);
        for (const [model, field] of COLUMNS) {
            const after = await stored(model, field);
            expect(after).toMatch(/^v1:/);
            expect(decryptField(after)).toBe(plaintextOf(model, field));
            expect(() => decryptField(before.get(`${model}.${field}`) as string)).toThrow();
        }
    });

    it.each(COLUMNS)('%s.%s takes the tenant key', async (model, field) => {
        await write(model, field, 'v2:tenant-key-ciphertext');
        expect(await stored(model, field)).toBe('v2:tenant-key-ciphertext');
    });

    it.each(COLUMNS)('%s.%s never goes back to the master key', async (model, field) => {
        await expect(write(model, field, encryptField(plaintextOf(model, field)))).rejects.toThrow(/ERP_[A-Z_]+/);
        expect(await stored(model, field)).toBe('v2:tenant-key-ciphertext');
    });
});
