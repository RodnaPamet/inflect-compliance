/**
 * A small synthetic company with real postings, for the SAF-T suites
 * (Inflect Business P19): it sells, credits, buys, is paid, pays, moves money
 * between its own accounts and owns a laptop, and its months are closed
 * through the close's own commands. No live service, no signing credential
 * and no real taxpayer; the numbers only pass the arithmetic of a number.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ledgerWorld } from './erp-ledger-fixture';
import { assetWorld, type AssetBook } from './erp-assets-fixture';
import { closeCommand, closeWorld } from './erp-close';
import { filingWorld } from './erp-filing-fixture';
import { address, saftProfile } from './erp-saft-files';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { createErpAccount, updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { readErpFilingFile } from '@/app-layer/usecases/erp/filing/packets';
import { listErpSaftMappings, setErpSaftMappings } from '@/app-layer/usecases/erp/saft/mappings';
import { listErpSaftParties, saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { SAFT_MAPPING_KINDS } from '@/lib/erp/saft/mappings';
import type { SaftMappingChange, SaftPartyKind } from '@/lib/erp/saft/contract';

/** A year of months, or the first of them. */
export const months = (year: number, count = 12) => Array.from({ length: count }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);

/** Where each account stands in the yearly statements. */
const STATEMENT_LINES: Readonly<Record<string, string>> = {
    '204': 'BS.A.II.2', '2414': 'BS.A.II.2', '401': 'BS.E.4', '4531': 'BS.B.II.4', '499': 'BS.B.II.4', '503': 'BS.B.IV.2', '101': 'BS.C.I', '123': 'BS.C.VI',
    '602': 'PL.11', '603': 'PL.14', '609': 'PL.17', '709': 'PL.4',
};
/** What a person would choose where no suggestion fits the test's chart. */
const CHOSEN: Readonly<Record<string, string>> = { '602': '60212', '609': '60901', '2414': '241', '504': '503' };

export type LedgerLine = { accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string; customerId?: string; supplierId?: string; currency?: string; rate?: string };
type Keeps = 'RECEIVABLE' | 'PAYABLE' | 'NONE';

export function saftWorld(prisma: PrismaClient, prefix: string) {
    const w = ledgerWorld(prisma, prefix);
    const a = assetWorld(prisma, w);
    const { t } = a;
    const f = filingWorld(prisma, w, t);
    const close = closeWorld(prisma, w);

    /** A book with money accounts beside the documents' and the register's, decided in scope and with approved rules. */
    async function openBook(code: string, taxpayerId: string, periods: string[]): Promise<AssetBook> {
        const book = await a.openAssetBook(code, taxpayerId, periods);
        const clerk = await t.as('clerk');
        for (const [c, nature] of [['503', 'DEBIT'], ['504', 'DEBIT'], ['101', 'CREDIT'], ['123', 'CREDIT']] as const) {
            await createErpAccount(clerk, book.bookId, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: `${periods[0]}-01` });
        }
        await t.approveRules(book, periods[0]);
        await f.approveScope(book.bookId, 'SAF_T');
        await f.approveRules(book.bookId, 'SAF_T', periods[0]);
        return book;
    }

    const post = async (book: AssetBook, day: string, lines: LedgerLine[], keeps: Keeps = 'NONE') => {
        const eventId = `saft-${randomUUID()}`;
        return postErpSourceEvent(await t.as('owner'), book.bookId, {
            eventId, sourceSystem: 'TEST', documentType: 'BANK_ENTRY', sourceId: eventId, revision: 1, effectType: 'POST', entryDate: day, lines, ...(keeps === 'NONE' ? {} : { subledger: keeps }),
        });
    };
    const received = (book: AssetBook, day: string, customerId: string, amount: string) =>
        post(book, day, [{ accountCode: '503', side: 'DEBIT', amount }, { accountCode: '411', side: 'CREDIT', amount, customerId }], 'RECEIVABLE');
    const paid = (book: AssetBook, day: string, supplierId: string, amount: string) =>
        post(book, day, [{ accountCode: '401', side: 'DEBIT', amount, supplierId }, { accountCode: '503', side: 'CREDIT', amount }], 'PAYABLE');

    async function describeCompany(book: AssetBook) {
        await saveErpSaftProfile(await t.as('clerk'), { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
    }

    /** Every customer and supplier gets an address; its number comes from its record. */
    async function describeParties(book: AssetBook) {
        const clerk = await t.as('clerk');
        for (const partyKind of ['CUSTOMER', 'SUPPLIER'] as SaftPartyKind[]) {
            const { items } = await listErpSaftParties(clerk, { bookId: book.bookId, partyKind, limit: 100 });
            for (const p of items.filter((i) => !i.complete)) {
                await saveErpSaftParty(clerk, {
                    bookId: book.bookId, partyKind, partyId: p.partyId, expectedRevision: p.revision,
                    details: { address: { ...address(), country: p.countryCode, ...(p.countryCode === 'BG' ? {} : { region: null, city: 'Berlin', street: 'Hauptstrasse' }) }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
                });
            }
        }
    }

    /** Set every code that has a suggestion to it, or to what a person would choose; `except` stays unset. */
    async function mapCodes(book: AssetBook, except: readonly string[] = []) {
        const clerk = await t.as('clerk');
        for (const mappingKind of SAFT_MAPPING_KINDS) {
            const { items } = await listErpSaftMappings(clerk, { bookId: book.bookId, mappingKind, limit: 100 });
            const changes: SaftMappingChange[] = items.flatMap((i) => {
                const targetCode = CHOSEN[i.sourceKey] ?? i.suggestion?.targetCode ?? null;
                if (targetCode === null || i.targetCode !== null || except.includes(i.sourceKey)) return [];
                return [{ sourceKey: i.sourceKey, targetCode, detail: i.suggestion?.detail ?? null, expectedRevision: i.revision }];
            });
            if (changes.length > 0) await setErpSaftMappings(clerk, { bookId: book.bookId, mappingKind, changes });
        }
    }

    /** Approve the month's VAT return and close the month. */
    async function closeMonth(book: AssetBook, periodCode: string) {
        await t.approved(book, 'VAT_RETURN', periodCode);
        return (await close.companyOf(book.bookId)).closeMonth(periodCode);
    }

    /** December: every account on its statement line, the result transferred to 123, then the same close. */
    async function closeYear(book: AssetBook, year: string) {
        await t.approved(book, 'VAT_RETURN', `${year}-12`);
        const c = await close.companyOf(book.bookId);
        for (const [code, statementLine] of Object.entries(STATEMENT_LINES)) {
            const account = await prisma.erpAccount.findFirst({ where: { bookId: book.bookId, code }, select: { id: true, version: true } });
            if (account) await updateErpAccount(c.clerk, account.id, { expectedVersion: account.version, statementLine });
        }
        const run = await startErpCloseRun(c.owner, { bookId: book.bookId, periodCode: `${year}-12`, commandId: closeCommand() });
        const p = await proposeErpCloseAdjustment(c.owner, book.bookId, run.id, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123', evidenceReference: 'YEAR-END', commandId: closeCommand() });
        await decideErpCloseAdjustment(c.controller, book.bookId, p.id, { decision: 'APPROVE', expectedVersion: 1 });
        await c.signAll(run.id);
        const { version } = await getErpCloseRun(c.owner, book.bookId, run.id);
        const frozen = await freezeErpCloseRun(c.owner, book.bookId, run.id, { expectedVersion: version });
        await lockErpCloseRun(c.controller, book.bookId, run.id, { expectedVersion: frozen.version });
    }

    async function fileOf(packetId: string): Promise<Buffer> {
        const file = await readErpFilingFile(await t.as('clerk'), packetId, 'SAFT_XML');
        return Buffer.from(file.bytes);
    }

    const tearDown = () => close.tearDown([...f.tables(), ...a.tables()]);

    return { w, a, t, f, close, openBook, post, received, paid, describeCompany, describeParties, mapCodes, closeMonth, closeYear, fileOf, tearDown };
}
