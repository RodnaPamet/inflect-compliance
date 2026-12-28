/**
 * DOES THE STOCK LIST AGREE WITH THE ACCOUNTS? (Infleqt Audit 7a.) The balance of
 * the inventory accounts in the client's trial balance, as the auditor read it,
 * beside the total of the lists it covers.
 *
 *   - One balance covers one list or several of one day and one currency.
 *   - The totals are copied, so what stood beside the balance that day stays.
 *   - A record is never changed. A correction is another one, and the newest that
 *     names a list counts for it. It is matched by the list's hash: the same file
 *     imported again keeps it.
 *   - It stops nothing. The difference is shown wherever the list is.
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { canonicalText, fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { LEDGER_BALANCES_PER_AUDIT, LEDGER_NOTE_MAX, LEDGER_TEXT_MAX, agreementOf, differenceOf, sumOf, whyNotOneBalance } from '@/lib/audit-inventory/ledger';
import { assertCanReadInventory, assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryLedgerRepository, type StoredBalance } from '../repositories/AuditInventoryLedgerRepository';
import { AuditInventoryReadRepository, type DatasetForInventory } from '../repositories/AuditInventoryReadRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import type { RecordLedgerBalanceInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** Amounts are decimal text. */
export interface LedgerBalanceView {
    id: string;
    /** 1, 2, 3 in the audit. */
    number: number;
    day: string;
    currency: string;
    balance: string;
    accounts: string;
    readFrom: string;
    note: string | null;
    recordedAt: string;
    recordedBy: { id: string; name: string | null };
    lists: Array<{ datasetId: string; label: string; contentHash: string; total: string; linesWithoutValue: number; deleted: boolean }>;
    listTotal: string;
    /** The lists less the accounts. */
    difference: string;
}

async function toViews(db: PrismaTx, ctx: RequestContext, balances: readonly StoredBalance[]): Promise<LedgerBalanceView[]> {
    const people = [...new Set(balances.map(({ recordedByUserId }) => recordedByUserId))];
    const users = people.length ? await db.user.findMany({ where: { id: { in: people } }, select: { id: true, name: true }, take: people.length }) : [];
    const names = new Map(users.map(({ id, name }) => [id, name]));
    const called = await AuditInventoryReadRepository.namesOf(db, ctx, [...new Set(balances.flatMap(({ lists }) => lists.map(({ datasetId }) => datasetId)))]);
    return balances.map((row) => {
        const totals = row.lists.map(({ listTotal }) => listTotal.toFixed());
        const balance = row.balance.toFixed();
        return {
            id: row.id,
            number: row.ordinal,
            day: row.balanceOn.toISOString().slice(0, 10),
            currency: row.currency,
            balance,
            accounts: row.accounts,
            readFrom: row.readFrom,
            note: row.ledgerDifferenceNote,
            recordedAt: row.recordedAt.toISOString(),
            recordedBy: { id: row.recordedByUserId, name: names.get(row.recordedByUserId) ?? null },
            lists: row.lists
                .map(({ datasetId, datasetHash, linesWithoutValue }, i) => ({ datasetId, label: called.get(datasetId)?.label ?? '', contentHash: datasetHash, total: totals[i]!, linesWithoutValue, deleted: called.get(datasetId)?.deleted ?? true }))
                .sort((a, b) => (a.label < b.label ? -1 : 1)),
            listTotal: sumOf(totals),
            difference: differenceOf(totals, balance),
        };
    });
}

/** The balances recorded for an audit, the newest first. */
export async function listLedgerBalances(ctx: RequestContext, query: { auditId: string }): Promise<{ balances: LedgerBalanceView[] }> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await db.audit.findFirst({ where: { id: query.auditId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        if (!audit) throw notFound('Audit not found');
        return { balances: await toViews(db, ctx, await AuditInventoryLedgerRepository.listForAudit(db, ctx, audit.id)) };
    });
}

/** Text as it is stored: no markup, in its one form. Refused rather than cut. */
function clean(text: string, max: number): string {
    const kept = canonicalText(sanitizePlainText(text));
    if (kept.length > max) throw badRequest('This text is too long.', { reason: 'TEXT_TOO_LONG' });
    return kept;
}

type Cleaned = { balance: string; accounts: string; readFrom: string; note: string | null };

/** Whether a record is what is asked for now. */
function isSame(stored: StoredBalance, ctx: RequestContext, input: RecordLedgerBalanceInput, cleaned: Cleaned): boolean {
    const lists = (ids: readonly string[]) => [...ids].sort().join();
    return (
        stored.recordedByUserId === ctx.userId &&
        stored.auditId === input.auditId &&
        stored.balance.toFixed() === cleaned.balance &&
        stored.accounts === cleaned.accounts &&
        stored.readFrom === cleaned.readFrom &&
        stored.ledgerDifferenceNote === cleaned.note &&
        lists(stored.lists.map(({ datasetId }) => datasetId)) === lists(input.datasetIds)
    );
}

/** The stock lists named, each of them of this audit and with a total. */
async function listsToAgree(db: PrismaTx, ctx: RequestContext, input: RecordLedgerBalanceInput): Promise<DatasetForInventory[]> {
    const lists = (await AuditInventoryReadRepository.listForAudit(db, ctx, input.auditId)).filter(({ id }) => input.datasetIds.includes(id));
    if (lists.length !== input.datasetIds.length) throw notFound('Stock list not found');
    if (lists.some(({ datasetKind }) => datasetKind !== 'STOCK_LIST')) throw badRequest('This is not a stock list.', { reason: 'NOT_A_STOCK_LIST' });
    if (lists.some(({ status, contentHash }) => status !== 'COMPLETE' || contentHash === null)) {
        throw new ConflictError('This stock list was not imported completely.', { reason: 'DATASET_NOT_COMPLETE' });
    }
    switch (whyNotOneBalance(lists.map((list) => ({ day: list.periodEnd.toISOString().slice(0, 10), currency: list.currency, total: list.valueTotal && list.valueTotal.toFixed(), contentHash: list.contentHash })))) {
        case 'LIST_TWICE':
            throw badRequest('Two of these are the same stock list, imported again. Choose it once.', { reason: 'LIST_TWICE' });
        case 'STOCK_VALUE_MISSING':
            throw badRequest('This stock list has no costs, so it has no total to agree with the accounts.', { reason: 'STOCK_VALUE_MISSING' });
        case 'LISTS_DIFFER':
            throw badRequest('One balance covers stock lists of the same day and the same currency only.', { reason: 'LISTS_DIFFER' });
        case null:
            return lists;
    }
}

/** Record the balance. The same request sent again answers with the first record. */
export async function recordLedgerBalance(ctx: RequestContext, input: RecordLedgerBalanceInput): Promise<LedgerBalanceView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const cleaned: Cleaned = {
        balance: fromMillionths(toMillionths(input.balance)),
        accounts: clean(input.accounts, LEDGER_TEXT_MAX),
        readFrom: clean(input.readFrom, LEDGER_TEXT_MAX),
        note: clean(input.note ?? '', LEDGER_NOTE_MAX) || null,
    };
    if (cleaned.accounts === '' || cleaned.readFrom === '') throw badRequest('Say which accounts and which trial balance this is from.', { reason: 'SOURCE_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        // Held to the end: the audit is not completed meanwhile, and two records take two numbers.
        const audit = await AuditRepository.lockStatus(db, ctx, input.auditId);
        if (!audit) throw notFound('Audit not found');
        const known = await AuditInventoryLedgerRepository.findByCommand(db, ctx, input.commandKey);
        if (known) {
            if (!isSame(known, ctx, input, cleaned)) throw new ConflictError('This was already used to record something else.', { reason: 'COMMAND_KEY_REUSED' });
            return (await toViews(db, ctx, [known]))[0]!;
        }
        if (isAuditReadOnly(audit.status)) {
            throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        }
        const lists = await listsToAgree(db, ctx, input);
        const last = await AuditInventoryLedgerRepository.lastOrdinal(db, ctx, input.auditId);
        if (last >= LEDGER_BALANCES_PER_AUDIT) throw new ConflictError('This audit already holds the most balances it can.', { reason: 'TOO_MANY_BALANCES' });
        const stored = await AuditInventoryLedgerRepository.add(
            db,
            ctx,
            {
                auditId: input.auditId,
                ordinal: last + 1,
                balanceOn: lists[0]!.periodEnd,
                currency: lists[0]!.currency!,
                balance: cleaned.balance,
                accounts: cleaned.accounts,
                readFrom: cleaned.readFrom,
                ledgerDifferenceNote: cleaned.note,
                commandKey: input.commandKey,
            },
            lists.map((list) => ({ datasetId: list.id, datasetHash: list.contentHash!, listTotal: list.valueTotal!, linesWithoutValue: list.valueMissingRows })),
        );
        const view = (await toViews(db, ctx, [stored]))[0]!;
        // As the page says it: a total with rows missing from it agrees with nothing yet.
        const missing = view.lists.reduce((sum, { linesWithoutValue }) => sum + linesWithoutValue, 0);
        await logEvent(db, ctx, {
            action: 'INVENTORY_LEDGER_BALANCE_RECORDED',
            entityType: 'AuditInventoryLedgerBalance',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_ledger_balance_recorded', auditId: input.auditId, number: stored.ordinal, lists: lists.length, agrees: missing === 0 && agreementOf(view.listTotal, view.balance) !== null, rowsWithoutValue: missing, explained: stored.ledgerDifferenceNote !== null },
        });
        return view;
    });
}
