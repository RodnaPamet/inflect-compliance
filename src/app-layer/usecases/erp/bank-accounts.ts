/**
 * The bank accounts of an ERP book and how their statement files are read
 * (Inflect Business P20.1a).
 *
 * A bank account is tied to ONE ledger account: a posting account of the
 * book whose control kind is BANK, so nothing but the bank subledger posts to
 * it and a statement's closing balance has one ledger balance to agree with.
 * Its IBAN (checked) or local number is encrypted and matched by a keyed
 * hash; reads show its last four characters. What the account is never
 * changes. A closed account that holds statements is reopened, never connected
 * a second time: a second record would count what the first already holds.
 *
 * A mapping profile is configuration: which column of ONE bank's file is
 * what. A statement keeps the hash of the mapping it was read under.
 *
 * Everything here takes the restricted `erp.bank_view` key (U20) beside
 * `erp_accounting.view` to read and `accounting_manage`, as a person, to
 * write.
 *
 * @module usecases/erp/bank-accounts
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { hashForLookup } from '@/lib/security/encryption';
import { ibanTail, ibanValid, normaliseIban } from '@/lib/erp/bills';
import { mappingRefusal, type BankFileMapping } from '@/lib/erp/bank-file';
import { CURRENCY_CODE } from '@/lib/erp/ledger';
import { journalTriggerReason } from './journals';
import { assertErpBank, assertErpBankPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from './policy';

/** The most live bank accounts one book keeps. */
export const ERP_BANK_ACCOUNTS_MAX = 50;
/** The most live mapping profiles one book keeps. */
export const ERP_BANK_PROFILES_MAX = 50;

const LABEL_MAX = 80;

const accountSelect = {
    id: true, bookId: true, accountLabel: true, identifierKind: true, bankIdentifierTail: true, currency: true,
    ledgerAccountId: true, accountStatus: true, closedAt: true, closedByUserId: true, version: true, createdAt: true,
} satisfies Prisma.ErpBankAccountSelect;
export type ErpBankAccountRow = Prisma.ErpBankAccountGetPayload<{ select: typeof accountSelect }>;

const profileSelect = {
    id: true, bookId: true, profileLabel: true, mappingJson: true, mappingHash: true, profileStatus: true, version: true, updatedAt: true,
} satisfies Prisma.ErpBankStatementProfileSelect;
type ProfileRow = Prisma.ErpBankStatementProfileGetPayload<{ select: typeof profileSelect }>;

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

function cleanLabel(field: string, raw: unknown): string {
    const text = typeof raw === 'string' ? sanitizePlainText(raw).replace(/\s+/g, ' ').trim() : '';
    if (text.length < 1 || text.length > LABEL_MAX) invalid(field, 'A label is 1 to 80 characters.');
    return text;
}

export function isUnique(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** An IBAN or local account number as compared: capitals and digits. */
export function normaliseBankIdentifier(value: string): string {
    return normaliseIban(value).replace(/[^A-Z0-9]/g, '');
}

/** The keyed hash a bank account's identifier is matched by. */
export function bankIdentifierHash(value: string): string {
    return hashForLookup(`erp:bank:${normaliseBankIdentifier(value)}`);
}

export async function readBankBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true, status: true } });
    if (!book) throw notFound('Book not found.');
    return book;
}

/** A bank account of the workspace, or 404. */
export async function readBankAccount(db: PrismaTx, ctx: RequestContext, bankAccountId: string): Promise<ErpBankAccountRow> {
    if (!isErpRecordId(bankAccountId)) throw notFound('Bank account not found.');
    const row = await db.erpBankAccount.findFirst({ where: { id: bankAccountId, tenantId: ctx.tenantId }, select: accountSelect });
    if (!row) throw notFound('Bank account not found.');
    return row;
}

/** The account's lock: imports, feed pages and identity decisions take turns. */
export async function lockBankAccount(db: PrismaTx, bankAccountId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-bank:${bankAccountId}`);
}

/** The book's lock, which every posting takes. Take the account's first where both are needed. */
export async function lockErpBook(db: PrismaTx, bookId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${bookId}`);
}

export function assertBankAccountActive(account: { accountStatus: string }): void {
    if (account.accountStatus !== 'ACTIVE') {
        throw new ConflictError('This bank account is closed.', { reason: 'ERP_BANK_ACCOUNT_CLOSED' });
    }
}

export function bankAccountView(row: ErpBankAccountRow, ledger?: { code: string; label: string } | null) {
    return {
        id: row.id, bookId: row.bookId, label: row.accountLabel, identifierKind: row.identifierKind,
        /** The last four characters of the IBAN or number: never the whole of it. */
        identifierTail: row.bankIdentifierTail, currency: row.currency, ledgerAccountId: row.ledgerAccountId,
        ledgerAccountCode: ledger?.code ?? null, ledgerAccountLabel: ledger?.label ?? null,
        status: row.accountStatus, closedAt: row.closedAt, version: row.version, createdAt: row.createdAt,
    };
}
export type ErpBankAccountView = ReturnType<typeof bankAccountView>;

async function ledgerAccountsOf(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
    const rows = ids.length === 0 ? [] : await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, select: { id: true, code: true, label: true }, take: ids.length,
    });
    return new Map(rows.map((r) => [r.id, r]));
}

async function viewOf(db: PrismaTx, ctx: RequestContext, row: ErpBankAccountRow) {
    return bankAccountView(row, (await ledgerAccountsOf(db, ctx, [row.ledgerAccountId])).get(row.ledgerAccountId));
}

// ─── Bank accounts ────────────────────────────────────────────────────────

export interface ErpBankAccountInput {
    label: string;
    identifierKind: 'IBAN' | 'LOCAL';
    /** The IBAN or local account number. */
    identifier: string;
    currency: string;
    /** The code of the book's BANK control account that keeps it. */
    ledgerAccountCode: string;
}

/** Connect a bank account to the book's BANK control account that keeps it. */
export async function createErpBankAccount(ctx: RequestContext, bookId: string, input: ErpBankAccountInput) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const accountLabel = cleanLabel('label', input.label);
    if (typeof input.identifier !== 'string') invalid('identifier', 'Enter the account number.');
    const identifier = normaliseBankIdentifier(input.identifier);
    if (input.identifierKind === 'IBAN') {
        if (!ibanValid(input.identifier)) invalid('identifier', 'That is not a valid IBAN.', 'ERP_BANK_IDENTIFIER_INVALID');
    } else if (input.identifierKind !== 'LOCAL' || identifier.length < 4 || identifier.length > 34) {
        invalid('identifier', 'A local account number is 4 to 34 letters and digits.', 'ERP_BANK_IDENTIFIER_INVALID');
    }
    const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : '';
    if (!CURRENCY_CODE.test(currency)) invalid('currency', 'A currency is a three-letter code.');
    try {
        return await runInTenantContext(ctx, async (db) => {
            const book = await readBankBook(db, ctx, bookId);
            if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
            const live = await db.erpBankAccount.count({ where: { tenantId: ctx.tenantId, bookId, accountStatus: 'ACTIVE' } });
            if (live >= ERP_BANK_ACCOUNTS_MAX) throw new ConflictError('This book keeps no more bank accounts.', { reason: 'ERP_BANK_ACCOUNTS_FULL' });
            const ledger = await db.erpAccount.findFirst({
                where: { tenantId: ctx.tenantId, bookId, code: String(input.ledgerAccountCode ?? '').trim().toUpperCase() },
                select: { id: true, code: true, label: true, kind: true, controlKind: true, currency: true, restricted: true },
            });
            if (!ledger) invalid('ledgerAccountCode', 'That account is not in this book.', 'ERP_ACCOUNT_UNKNOWN');
            if (ledger.kind !== 'POSTING' || ledger.controlKind !== 'BANK' || (ledger.currency !== null && ledger.currency !== currency)) {
                throw new ConflictError('Name a bank control account of this book, kept in the account\'s currency.', { reason: 'ERP_BANK_LEDGER_ACCOUNT', field: 'ledgerAccountCode' });
            }
            const closed = await db.erpBankAccount.findFirst({
                where: { tenantId: ctx.tenantId, bookId, bankIdentifierHash: bankIdentifierHash(identifier), currency, accountStatus: 'CLOSED', statements: { some: {} } },
                select: { id: true }, orderBy: [{ closedAt: 'desc' }, { id: 'asc' }],
            });
            if (closed) {
                throw new ConflictError('This account was connected before and holds statements. Reopen it, so nothing it holds is counted twice.', { reason: 'ERP_BANK_ACCOUNT_CLOSED_HOLDS_STATEMENTS', bankAccountId: closed.id });
            }
            const row = await db.erpBankAccount.create({
                data: {
                    tenantId: ctx.tenantId, bookId, accountLabel, identifierKind: input.identifierKind, bankIdentifier: identifier,
                    bankIdentifierHash: bankIdentifierHash(identifier), bankIdentifierTail: ibanTail(identifier), currency,
                    ledgerAccountId: ledger.id, createdByUserId: ctx.userId as string,
                },
                select: accountSelect,
            });
            await logEvent(db, ctx, {
                action: 'ERP_BANK_ACCOUNT_CONNECTED', entityType: 'ErpBankAccount', entityId: row.id,
                detailsJson: audit('erp_bank_account_connected', { bookId, currency, identifierKind: input.identifierKind, ledgerAccountCode: ledger.code }),
            });
            return bankAccountView(row, ledger);
        });
    } catch (err) {
        if (isUnique(err)) {
            throw new ConflictError('That bank account or ledger account is already connected.', { reason: 'ERP_BANK_ACCOUNT_EXISTS' });
        }
        if (journalTriggerReason(err) === 'ERP_BANK_LEDGER_ACCOUNT') {
            throw new ConflictError('Name a bank control account of this book, kept in the account\'s currency.', { reason: 'ERP_BANK_LEDGER_ACCOUNT', field: 'ledgerAccountCode' });
        }
        throw err;
    }
}

export interface ErpBankAccountChange {
    expectedVersion: number;
    label?: string;
    /** Take it out of use. What it holds stays, and it can be reopened. */
    close?: boolean;
    /** Put a closed account back in use, with the statements it holds. */
    reopen?: boolean;
}

/** Rename a bank account, close it, or reopen a closed one. What it is never changes. */
export async function updateErpBankAccount(ctx: RequestContext, bankAccountId: string, input: ErpBankAccountChange) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankAccount', bankAccountId);
    const accountLabel = input.label === undefined ? undefined : cleanLabel('label', input.label);
    const reopen = input.reopen === true;
    if (accountLabel === undefined && input.close !== true && !reopen) invalid('label', 'Name what changes.');
    if (reopen && (input.close === true || accountLabel !== undefined)) invalid('reopen', 'Reopen an account on its own.');
    return runInTenantContext(ctx, async (db) => {
        await lockBankAccount(db, bankAccountId);
        const row = await readBankAccount(db, ctx, bankAccountId);
        if (!reopen) assertBankAccountActive(row);
        if (row.version !== input.expectedVersion) throw erpStaleVersion('bank account', await viewOf(db, ctx, row));
        if (reopen) return reopenInTx(db, ctx, row);
        await db.erpBankAccount.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: {
                ...(accountLabel !== undefined ? { accountLabel } : {}),
                ...(input.close === true ? { accountStatus: 'CLOSED', closedAt: new Date(), closedByUserId: ctx.userId as string } : {}),
                version: row.version + 1,
            },
        });
        await logEvent(db, ctx, {
            action: input.close === true ? 'ERP_BANK_ACCOUNT_CLOSED' : 'ERP_BANK_ACCOUNT_RENAMED', entityType: 'ErpBankAccount', entityId: row.id,
            detailsJson: audit(input.close === true ? 'erp_bank_account_closed' : 'erp_bank_account_renamed', { bookId: row.bookId }),
        });
        return viewOf(db, ctx, await readBankAccount(db, ctx, row.id));
    });
}

async function reopenInTx(db: PrismaTx, ctx: RequestContext, row: ErpBankAccountRow) {
    if (row.accountStatus !== 'CLOSED') throw new ConflictError('This bank account is in use.', { reason: 'ERP_BANK_ACCOUNT_OPEN' });
    const book = await readBankBook(db, ctx, row.bookId);
    if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    await db.erpBankAccount.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, version: row.version }, data: { accountStatus: 'ACTIVE', closedAt: null, closedByUserId: null, version: row.version + 1 },
    }).catch((err: unknown) => {
        if (!isUnique(err)) throw err;
        throw new ConflictError('That bank account or ledger account is already connected.', { reason: 'ERP_BANK_ACCOUNT_EXISTS' });
    });
    await logEvent(db, ctx, { action: 'ERP_BANK_ACCOUNT_REOPENED', entityType: 'ErpBankAccount', entityId: row.id, detailsJson: audit('erp_bank_account_reopened', { bookId: row.bookId }) });
    return viewOf(db, ctx, await readBankAccount(db, ctx, row.id));
}

/** The book's bank accounts, live first. */
export async function listErpBankAccounts(ctx: RequestContext, bookId: string, query: { includeClosed?: boolean } = {}) {
    await assertErpBank(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpBankAccount.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.includeClosed ? {} : { accountStatus: 'ACTIVE' }) },
            select: accountSelect,
            orderBy: [{ accountStatus: 'asc' }, { accountLabel: 'asc' }, { id: 'asc' }],
            take: 200,
        });
        const ledger = await ledgerAccountsOf(db, ctx, rows.map((r) => r.ledgerAccountId));
        return { bookId, items: rows.map((r) => bankAccountView(r, ledger.get(r.ledgerAccountId))) };
    });
}

// ─── Mapping profiles ─────────────────────────────────────────────────────

function profileView(p: ProfileRow) {
    return {
        id: p.id, bookId: p.bookId, label: p.profileLabel, mapping: p.mappingJson as unknown as BankFileMapping,
        mappingHash: p.mappingHash, status: p.profileStatus, version: p.version, updatedAt: p.updatedAt,
    };
}
export type ErpBankProfileView = ReturnType<typeof profileView>;

/** The mapping as stored: only known members, columns trimmed. */
function cleanMapping(raw: BankFileMapping): { mapping: BankFileMapping; mappingHash: string } {
    const mapping: BankFileMapping = {
        delimiter: raw.delimiter, encoding: raw.encoding, headerLine: raw.headerLine, dateFormat: raw.dateFormat,
        decimalSeparator: raw.decimalSeparator, amountStyle: raw.amountStyle,
        ...(raw.debitIndicator ? { debitIndicator: sanitizePlainText(raw.debitIndicator).trim().slice(0, 40) } : {}),
        columns: Object.fromEntries(
            Object.entries(raw.columns ?? {}).filter(([, v]) => typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, sanitizePlainText(String(v)).trim().slice(0, 120)]),
        ),
    };
    const refusal = mappingRefusal(mapping);
    if (refusal) invalid(refusal.field, refusal.message, 'ERP_BANK_MAPPING_INVALID');
    return { mapping, mappingHash: erpFingerprint(mapping) };
}

export async function readBankProfile(db: PrismaTx, ctx: RequestContext, profileId: string) {
    if (!isErpRecordId(profileId)) throw notFound('Mapping profile not found.');
    const row = await db.erpBankStatementProfile.findFirst({ where: { id: profileId, tenantId: ctx.tenantId }, select: profileSelect });
    if (!row) throw notFound('Mapping profile not found.');
    return profileView(row);
}

export async function listErpBankProfiles(ctx: RequestContext, bookId: string) {
    await assertErpBank(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpBankStatementProfile.findMany({
            where: { tenantId: ctx.tenantId, bookId, profileStatus: 'ACTIVE' }, select: profileSelect,
            orderBy: [{ profileLabelKey: 'asc' }, { id: 'asc' }], take: ERP_BANK_PROFILES_MAX,
        });
        return { bookId, items: rows.map(profileView) };
    });
}

const LABEL_TAKEN = () => new ConflictError('Another mapping profile has that name.', { reason: 'ERP_BANK_PROFILE_EXISTS', field: 'label' });

export async function createErpBankProfile(ctx: RequestContext, bookId: string, input: { label: string; mapping: BankFileMapping }) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const profileLabel = cleanLabel('label', input.label);
    const { mapping, mappingHash } = cleanMapping(input.mapping);
    try {
        return await runInTenantContext(ctx, async (db) => {
            await readBankBook(db, ctx, bookId);
            const live = await db.erpBankStatementProfile.count({ where: { tenantId: ctx.tenantId, bookId, profileStatus: 'ACTIVE' } });
            if (live >= ERP_BANK_PROFILES_MAX) throw new ConflictError('This book keeps no more mapping profiles.', { reason: 'ERP_BANK_PROFILES_FULL' });
            const row = await db.erpBankStatementProfile.create({
                data: {
                    tenantId: ctx.tenantId, bookId, profileLabel, profileLabelKey: profileLabel.toLowerCase(),
                    mappingJson: mapping as unknown as Prisma.InputJsonValue, mappingHash, createdByUserId: ctx.userId as string,
                },
                select: profileSelect,
            });
            await logEvent(db, ctx, {
                action: 'ERP_BANK_PROFILE_SAVED', entityType: 'ErpBankStatementProfile', entityId: row.id,
                detailsJson: audit('erp_bank_profile_saved', { bookId, mappingHash, version: 1 }),
            });
            return profileView(row);
        });
    } catch (err) {
        if (isUnique(err)) throw LABEL_TAKEN();
        throw err;
    }
}

export interface ErpBankProfileChange {
    expectedVersion: number;
    label?: string;
    mapping?: BankFileMapping;
    archive?: boolean;
}

/** Change or archive a profile. Statements already read keep the mapping's hash. */
export async function updateErpBankProfile(ctx: RequestContext, profileId: string, input: ErpBankProfileChange) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankStatementProfile', profileId);
    const profileLabel = input.label === undefined ? undefined : cleanLabel('label', input.label);
    const cleaned = input.mapping === undefined ? undefined : cleanMapping(input.mapping);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const row = await readBankProfile(db, ctx, profileId);
            if (row.status !== 'ACTIVE') throw new ConflictError('This mapping profile is archived.', { reason: 'ERP_BANK_PROFILE_ARCHIVED' });
            if (row.version !== input.expectedVersion) throw erpStaleVersion('mapping profile', row);
            const moved = await db.erpBankStatementProfile.updateMany({
                where: { id: row.id, tenantId: ctx.tenantId, version: row.version, profileStatus: 'ACTIVE' },
                data: {
                    ...(profileLabel !== undefined ? { profileLabel, profileLabelKey: profileLabel.toLowerCase() } : {}),
                    ...(cleaned ? { mappingJson: cleaned.mapping as unknown as Prisma.InputJsonValue, mappingHash: cleaned.mappingHash } : {}),
                    ...(input.archive === true ? { profileStatus: 'ARCHIVED' } : {}),
                    version: row.version + 1,
                },
            });
            if (moved.count !== 1) throw erpStaleVersion('mapping profile', await readBankProfile(db, ctx, profileId));
            await logEvent(db, ctx, {
                action: input.archive === true ? 'ERP_BANK_PROFILE_ARCHIVED' : 'ERP_BANK_PROFILE_SAVED', entityType: 'ErpBankStatementProfile', entityId: row.id,
                detailsJson: audit('erp_bank_profile_saved', { bookId: row.bookId, mappingHash: cleaned?.mappingHash ?? row.mappingHash, version: row.version + 1 }),
            });
            return readBankProfile(db, ctx, profileId);
        });
    } catch (err) {
        if (isUnique(err)) throw LABEL_TAKEN();
        throw err;
    }
}
