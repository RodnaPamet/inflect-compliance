/**
 * Which customer and which item a CRM account and product are in a connected
 * book (Inflect Business P07.2). Finance links an account to the book's
 * numeric customer id, and a product to the book's item id; one link is
 * effective per record and per external id on a connection (partial unique
 * indexes), and a link replaced or removed is RETIRED, never deleted.
 *
 * A link is CHECKED against the book before it is written: the customer is
 * read back by id (the item found in the book's list). A book that answers
 * "no such customer" refuses the link; one this deployment cannot reach
 * (a real provider) lets finance type the id, recorded as `TYPED`; one that
 * answers wrongly or not at all refuses it, so a typed id never hides a book
 * that is failing. The book is read before the transaction; nothing is
 * written to it.
 *
 * Every link names the effective link it replaces (`expectedLinkId`, null for
 * none): another link made meanwhile is 409 `CRM_ACCOUNTING_LINK_CHANGED`
 * with the current one. An external id another record holds is 409
 * `CRM_ACCOUNTING_EXTERNAL_TAKEN`: finance settles that one first. A command
 * id makes a retry answer the first result. Nothing is linked automatically:
 * the book's list carries suggestions (a verified company number, else a
 * name only one record shares), and a person chooses.
 *
 * An account is open to linking when the finance reviewer sees it, or when an
 * invoice intent names it (finance reads every intent, a private account's
 * included). Everything here is a finance reviewer's: a person holding
 * `crm.finance_review`, never a key.
 */
import type { CrmAccountingLinkState, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { companyIdentifierValue, nameKey } from '@/lib/crm/normalize';
import {
    isExternalCustomerId,
    isExternalItemId,
    type AccountingAdapter,
    type AccountingFailure,
    type AccountingResult,
} from '@/lib/crm/accounting/contract';
import { accountingAdapterFor } from '@/lib/crm/accounting/resolve';
import { assertCrmFinanceReviewer, isRecordId, visibleRecordWhere } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { sha256Of } from './invoice-intents';
import { pageSize } from './records';
import { assertConnectionInUse, readConnection, type ConnectionRow } from './accounting-connections';

export const CRM_ACCOUNTING_LINK_KINDS = ['CUSTOMER', 'ITEM'] as const;
export type CrmAccountingLinkKind = (typeof CRM_ACCOUNTING_LINK_KINDS)[number];

/** How a link's external id was checked when it was written. A CHECK holds the same list. */
export type CrmAccountingLinkBasis = 'PROVIDER_CHECKED' | 'TYPED';
/** Why a link was retired. A CHECK holds the same list. */
export type CrmAccountingRetireReason = 'REPLACED' | 'UNLINKED';

/** The most item pages read to find one item. */
const ITEM_PAGES_MAX = 20;

const linkColumns = {
    id: true,
    connectionId: true,
    linkBasis: true,
    state: true,
    linkedByUserId: true,
    linkedAt: true,
    retiredByUserId: true,
    retiredAt: true,
    retireReasonCode: true,
    retiredCommandId: true,
    commandId: true,
    commandFingerprint: true,
} as const;

const customerLinkSelect = { ...linkColumns, accountId: true, externalCustomerId: true } as const;
const itemLinkSelect = { ...linkColumns, productId: true, externalItemId: true } as const;

type CustomerLinkRow = Prisma.CrmAccountingCustomerLinkGetPayload<{ select: typeof customerLinkSelect }>;
type ItemLinkRow = Prisma.CrmAccountingItemLinkGetPayload<{ select: typeof itemLinkSelect }>;

/** A link of either kind, in one shape. */
interface LinkRow {
    id: string;
    kind: CrmAccountingLinkKind;
    connectionId: string;
    localId: string;
    externalId: string;
    linkBasis: string;
    state: CrmAccountingLinkState;
    linkedByUserId: string;
    linkedAt: Date;
    retiredByUserId: string | null;
    retiredAt: Date | null;
    retireReasonCode: string | null;
    retiredCommandId: string | null;
    commandId: string;
    commandFingerprint: string;
}

function fromCustomer(row: CustomerLinkRow): LinkRow {
    const { accountId, externalCustomerId, ...rest } = row;
    return { ...rest, kind: 'CUSTOMER', localId: accountId, externalId: externalCustomerId };
}

function fromItem(row: ItemLinkRow): LinkRow {
    const { productId, externalItemId, ...rest } = row;
    return { ...rest, kind: 'ITEM', localId: productId, externalId: externalItemId };
}

export interface CrmAccountingLinkView {
    id: string;
    kind: CrmAccountingLinkKind;
    connectionId: string;
    /** The account or product. */
    localId: string;
    /** Its name, when the reader may see it; null otherwise. */
    localLabel: string | null;
    externalId: string;
    linkBasis: CrmAccountingLinkBasis;
    state: CrmAccountingLinkState;
    linkedByUserId: string;
    linkedAt: Date;
    retiredByUserId: string | null;
    retiredAt: Date | null;
    retireReasonCode: CrmAccountingRetireReason | null;
}

function toLinkView(row: LinkRow, labels: ReadonlyMap<string, string>): CrmAccountingLinkView {
    return {
        id: row.id,
        kind: row.kind,
        connectionId: row.connectionId,
        localId: row.localId,
        localLabel: labels.get(row.localId) ?? null,
        externalId: row.externalId,
        linkBasis: row.linkBasis as CrmAccountingLinkBasis,
        state: row.state,
        linkedByUserId: row.linkedByUserId,
        linkedAt: row.linkedAt,
        retiredByUserId: row.retiredByUserId,
        retiredAt: row.retiredAt,
        retireReasonCode: row.retireReasonCode as CrmAccountingRetireReason | null,
    };
}

function kindField(value: unknown): CrmAccountingLinkKind {
    if (typeof value !== 'string' || !(CRM_ACCOUNTING_LINK_KINDS as readonly string[]).includes(value)) {
        throw badRequest('Choose customers or items.', { reason: 'CRM_ACCOUNTING_LINK_KIND', field: 'kind' });
    }
    return value as CrmAccountingLinkKind;
}

// ─── Who may be linked ──────────────────────────────────────────────────────

/**
 * Of these accounts, the ones open to the finance reviewer: seen by them, or
 * named by an invoice intent of the workspace, with their names.
 */
async function eligibleAccounts(db: PrismaTx, ctx: RequestContext, accountIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const ids = [...new Set(accountIds)];
    if (ids.length === 0) return names;
    const [seen, intents] = await Promise.all([
        db.crmAccount.findMany({
            where: { tenantId: ctx.tenantId, id: { in: ids }, ...visibleRecordWhere(ctx) },
            select: { id: true, name: true },
            take: ids.length,
        }),
        db.crmInvoiceIntent.findMany({
            where: { tenantId: ctx.tenantId, accountId: { in: ids } },
            select: { accountId: true },
            distinct: ['accountId'],
            take: ids.length,
        }),
    ]);
    for (const a of seen) names.set(a.id, a.name);
    const named = intents.map((i) => i.accountId).filter((id) => !names.has(id));
    if (named.length > 0) {
        const rows = await db.crmAccount.findMany({
            where: { tenantId: ctx.tenantId, id: { in: named } },
            select: { id: true, name: true },
            take: named.length,
        });
        for (const a of rows) names.set(a.id, a.name);
    }
    return names;
}

async function productNames(db: PrismaTx, ctx: RequestContext, productIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return new Map();
    const rows = await db.crmProduct.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } },
        select: { id: true, productName: true },
        take: ids.length,
    });
    return new Map(rows.map((p) => [p.id, p.productName]));
}

function labelsFor(db: PrismaTx, ctx: RequestContext, kind: CrmAccountingLinkKind, ids: readonly string[]): Promise<Map<string, string>> {
    return kind === 'CUSTOMER' ? eligibleAccounts(db, ctx, ids) : productNames(db, ctx, ids);
}

// ─── Reading links ──────────────────────────────────────────────────────────

export interface CrmAccountingLinkListInput {
    kind: string;
    /** Absent or false: effective links only. */
    includeRetired?: boolean;
    /** One account's or product's links. */
    localId?: string;
    limit?: number;
    cursor?: string;
}

/** A connection's links of one kind, newest first. */
export async function listCrmAccountingLinks(
    ctx: RequestContext,
    connectionId: string,
    input: CrmAccountingLinkListInput,
): Promise<{ links: CrmAccountingLinkView[]; nextCursor: string | null }> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection', connectionId);
    const kind = kindField(input.kind);
    const take = pageSize(input.limit);
    if (input.localId !== undefined && !isRecordId(input.localId)) return { links: [], nextCursor: null };
    if (input.cursor !== undefined && !isRecordId(input.cursor)) {
        throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    }
    return runInTenantContext(ctx, async (db) => {
        await readConnection(db, ctx, connectionId);
        const base = {
            tenantId: ctx.tenantId,
            connectionId,
            ...(input.includeRetired ? {} : { state: 'EFFECTIVE' as const }),
        };
        const page = { orderBy: [{ linkedAt: 'desc' as const }, { id: 'desc' as const }], take: take + 1, ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}) };
        const rows: LinkRow[] =
            kind === 'CUSTOMER'
                ? (
                      await db.crmAccountingCustomerLink.findMany({
                          where: { ...base, ...(input.localId ? { accountId: input.localId } : {}) },
                          ...page,
                          select: customerLinkSelect,
                      })
                  ).map(fromCustomer)
                : (
                      await db.crmAccountingItemLink.findMany({
                          where: { ...base, ...(input.localId ? { productId: input.localId } : {}) },
                          ...page,
                          select: itemLinkSelect,
                      })
                  ).map(fromItem);
        const more = rows.length > take;
        const shown = more ? rows.slice(0, take) : rows;
        const labels = await labelsFor(db, ctx, kind, shown.map((r) => r.localId));
        return { links: shown.map((r) => toLinkView(r, labels)), nextCursor: more ? shown[shown.length - 1].id : null };
    });
}

// ─── Linking ────────────────────────────────────────────────────────────────

export interface SetCrmAccountingLinkInput {
    kind: string;
    /** The account (customers) or product (items). */
    localId: string;
    /** The book's id, or null to remove the link. */
    externalId: string | null;
    /** The effective link this replaces or removes, or null when there is none. */
    expectedLinkId: string | null;
    commandId: string;
}

/** LINKED: written; UNLINKED: the link was retired; UNCHANGED: it already was so. */
export type CrmAccountingLinkOutcome = 'LINKED' | 'UNLINKED' | 'UNCHANGED';

export interface CrmAccountingLinkResult {
    outcome: CrmAccountingLinkOutcome;
    /** The effective link now, if any. */
    link: CrmAccountingLinkView | null;
    /** The link this command retired, if any. */
    retired: CrmAccountingLinkView | null;
    replayed: boolean;
}

const COMMAND_REUSED = () =>
    new ConflictError('That command id was used for another change.', { reason: 'CRM_ACCOUNTING_COMMAND_REUSED' });

function bookFailure(code: AccountingFailure): ConflictError {
    return new ConflictError('The accounting book did not answer about that id.', { reason: 'CRM_ACCOUNTING_BOOK_UNANSWERED', code });
}

/** Find an item in the book's list, page by page, up to a bound. */
async function findItem(adapter: AccountingAdapter, externalId: string): Promise<AccountingResult<boolean>> {
    for (let page = 1; page <= ITEM_PAGES_MAX; page++) {
        const answer = await adapter.listItems(page);
        if (!answer.ok) return answer;
        if (answer.value.records.some((i) => i.externalId === externalId)) return { ok: true, value: true };
        if (answer.value.nextPage === null) return { ok: true, value: false };
    }
    return { ok: false, code: 'TOO_LARGE' };
}

/** Check an external id in the book: PROVIDER_CHECKED, TYPED (not reachable from here), or a refusal. */
async function checkExternal(connection: ConnectionRow, kind: CrmAccountingLinkKind, externalId: string): Promise<CrmAccountingLinkBasis> {
    const adapter = accountingAdapterFor(connection);
    const answer: AccountingResult<boolean> =
        kind === 'CUSTOMER'
            ? await adapter.getCustomer(externalId).then((r) => (r.ok ? { ok: true as const, value: true } : r.code === 'NOT_FOUND' ? { ok: true as const, value: false } : r))
            : await findItem(adapter, externalId);
    if (answer.ok && answer.value) return 'PROVIDER_CHECKED';
    if (answer.ok) {
        throw new ConflictError(kind === 'CUSTOMER' ? 'The book has no customer with that id.' : 'The book has no item with that id.', {
            reason: 'CRM_ACCOUNTING_EXTERNAL_UNKNOWN',
        });
    }
    if (answer.code === 'NOT_REACHABLE') return 'TYPED';
    throw bookFailure(answer.code);
}

async function lockConnectionLinks(db: PrismaTx, ctx: RequestContext, connectionId: string): Promise<void> {
    await db.$executeRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        `crm-accounting-link:${ctx.tenantId}:${connectionId}`,
    );
}

async function linkByCommand(db: PrismaTx, ctx: RequestContext, commandId: string): Promise<LinkRow | null> {
    const [customer, item] = await Promise.all([
        db.crmAccountingCustomerLink.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: customerLinkSelect }),
        db.crmAccountingItemLink.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: itemLinkSelect }),
    ]);
    return customer ? fromCustomer(customer) : item ? fromItem(item) : null;
}

async function unlinkByCommand(db: PrismaTx, ctx: RequestContext, commandId: string): Promise<LinkRow | null> {
    const where = { tenantId: ctx.tenantId, retiredCommandId: commandId, retireReasonCode: 'UNLINKED' };
    const [customer, item] = await Promise.all([
        db.crmAccountingCustomerLink.findFirst({ where, select: customerLinkSelect }),
        db.crmAccountingItemLink.findFirst({ where, select: itemLinkSelect }),
    ]);
    return customer ? fromCustomer(customer) : item ? fromItem(item) : null;
}

async function effectiveFor(db: PrismaTx, ctx: RequestContext, connectionId: string, kind: CrmAccountingLinkKind, localId: string): Promise<LinkRow | null> {
    if (kind === 'CUSTOMER') {
        const row = await db.crmAccountingCustomerLink.findFirst({
            where: { tenantId: ctx.tenantId, connectionId, accountId: localId, state: 'EFFECTIVE' },
            select: customerLinkSelect,
        });
        return row ? fromCustomer(row) : null;
    }
    const row = await db.crmAccountingItemLink.findFirst({
        where: { tenantId: ctx.tenantId, connectionId, productId: localId, state: 'EFFECTIVE' },
        select: itemLinkSelect,
    });
    return row ? fromItem(row) : null;
}

async function holderOf(db: PrismaTx, ctx: RequestContext, connectionId: string, kind: CrmAccountingLinkKind, externalId: string): Promise<LinkRow | null> {
    if (kind === 'CUSTOMER') {
        const row = await db.crmAccountingCustomerLink.findFirst({
            where: { tenantId: ctx.tenantId, connectionId, externalCustomerId: externalId, state: 'EFFECTIVE' },
            select: customerLinkSelect,
        });
        return row ? fromCustomer(row) : null;
    }
    const row = await db.crmAccountingItemLink.findFirst({
        where: { tenantId: ctx.tenantId, connectionId, externalItemId: externalId, state: 'EFFECTIVE' },
        select: itemLinkSelect,
    });
    return row ? fromItem(row) : null;
}

async function readLink(db: PrismaTx, ctx: RequestContext, kind: CrmAccountingLinkKind, linkId: string): Promise<LinkRow> {
    const row =
        kind === 'CUSTOMER'
            ? await db.crmAccountingCustomerLink.findFirst({ where: { tenantId: ctx.tenantId, id: linkId }, select: customerLinkSelect }).then((r) => (r ? fromCustomer(r) : null))
            : await db.crmAccountingItemLink.findFirst({ where: { tenantId: ctx.tenantId, id: linkId }, select: itemLinkSelect }).then((r) => (r ? fromItem(r) : null));
    if (!row) throw notFound('Link not found.', { reason: 'CRM_ACCOUNTING_LINK_NOT_FOUND' });
    return row;
}

async function retire(db: PrismaTx, ctx: RequestContext, link: LinkRow, reason: CrmAccountingRetireReason, commandId: string, now: Date): Promise<void> {
    const where = { tenantId: ctx.tenantId, id: link.id, state: 'EFFECTIVE' as const };
    const data = {
        state: 'RETIRED' as const,
        retiredByUserId: ctx.userId as string,
        retiredAt: now,
        retireReasonCode: reason,
        retiredCommandId: commandId,
    };
    const moved =
        link.kind === 'CUSTOMER'
            ? await db.crmAccountingCustomerLink.updateMany({ where, data })
            : await db.crmAccountingItemLink.updateMany({ where, data });
    if (moved.count !== 1) {
        throw new ConflictError('The link was changed meanwhile.', { reason: 'CRM_ACCOUNTING_LINK_CHANGED' });
    }
}

/**
 * Finance links an account or product to the book's id, replaces its link,
 * or removes it (`externalId: null`). The book is asked first, outside the
 * transaction; the link is then written against the effective link named.
 */
export async function setCrmAccountingLink(
    ctx: RequestContext,
    connectionId: string,
    input: SetCrmAccountingLinkInput,
): Promise<CrmAccountingLinkResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection', connectionId);
    const kind = kindField(input.kind);
    if (typeof input.commandId !== 'string' || !CRM_COMMAND_KEY.test(input.commandId)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    const commandId = input.commandId;
    const notFoundLocal = () =>
        kind === 'CUSTOMER'
            ? notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' })
            : notFound('Product not found.', { reason: 'CRM_PRODUCT_NOT_FOUND' });
    if (!isRecordId(input.localId)) throw notFoundLocal();
    const localId = input.localId;
    const externalId = input.externalId;
    if (externalId !== null && !(kind === 'CUSTOMER' ? isExternalCustomerId(externalId) : isExternalItemId(externalId))) {
        throw badRequest(kind === 'CUSTOMER' ? 'A customer id in the book is digits.' : 'That is not an item id.', {
            reason: 'CRM_ACCOUNTING_EXTERNAL_ID_INVALID',
            field: 'externalId',
        });
    }
    const expectedLinkId = input.expectedLinkId;
    if (expectedLinkId !== null && !isRecordId(expectedLinkId)) {
        throw badRequest('That is not a link id.', { reason: 'CRM_ACCOUNTING_LINK_ID_INVALID', field: 'expectedLinkId' });
    }
    const fingerprint = sha256Of({ scope: 'accounting-link', userId: ctx.userId ?? null, connectionId, kind, localId, externalId, expectedLinkId });

    const replay = async (db: PrismaTx): Promise<CrmAccountingLinkResult | null> => {
        const linked = await linkByCommand(db, ctx, commandId);
        if (linked) {
            if (linked.commandFingerprint !== fingerprint || linked.linkedByUserId !== ctx.userId) throw COMMAND_REUSED();
            const retiredRow = expectedLinkId ? await readLink(db, ctx, kind, expectedLinkId) : null;
            const labels = await labelsFor(db, ctx, kind, [localId]);
            return {
                outcome: 'LINKED',
                link: toLinkView(linked, labels),
                retired: retiredRow && retiredRow.retiredCommandId === commandId ? toLinkView(retiredRow, labels) : null,
                replayed: true,
            };
        }
        const unlinked = await unlinkByCommand(db, ctx, commandId);
        if (unlinked) {
            if (externalId !== null || unlinked.kind !== kind || unlinked.id !== expectedLinkId || unlinked.connectionId !== connectionId
                || unlinked.retiredByUserId !== ctx.userId) {
                throw COMMAND_REUSED();
            }
            const labels = await labelsFor(db, ctx, kind, [localId]);
            return { outcome: 'UNLINKED', link: null, retired: toLinkView(unlinked, labels), replayed: true };
        }
        return null;
    };

    // Read the connection, the record and any replay before asking the book.
    const connection = await runInTenantContext(ctx, async (db) => {
        const row = await readConnection(db, ctx, connectionId);
        const earlier = await replay(db);
        if (earlier) return { row, earlier };
        assertConnectionInUse(row);
        const open = kind === 'CUSTOMER' ? await eligibleAccounts(db, ctx, [localId]) : await productNames(db, ctx, [localId]);
        if (!open.has(localId)) throw notFoundLocal();
        return { row, earlier: null };
    });
    if (connection.earlier) return connection.earlier;
    const basis = externalId === null ? null : await checkExternal(connection.row, kind, externalId);

    return runInTenantContext(ctx, async (db): Promise<CrmAccountingLinkResult> => {
        await lockConnectionLinks(db, ctx, connectionId);
        const raced = await replay(db);
        if (raced) return raced;
        assertConnectionInUse(await readConnection(db, ctx, connectionId));
        const labels = await labelsFor(db, ctx, kind, [localId]);
        const current = await effectiveFor(db, ctx, connectionId, kind, localId);
        if ((current?.id ?? null) !== expectedLinkId) {
            throw new ConflictError('The link was changed meanwhile. Reload it and try again.', {
                reason: 'CRM_ACCOUNTING_LINK_CHANGED',
                current: current ? toLinkView(current, labels) : null,
            });
        }
        const now = new Date();
        if (externalId === null) {
            if (!current) return { outcome: 'UNCHANGED', link: null, retired: null, replayed: false };
            await retire(db, ctx, current, 'UNLINKED', commandId, now);
            const retiredRow = await readLink(db, ctx, kind, current.id);
            await logEvent(db, ctx, {
                action: 'CRM_ACCOUNTING_LINK_REMOVED',
                entityType: kind === 'CUSTOMER' ? 'CrmAccountingCustomerLink' : 'CrmAccountingItemLink',
                entityId: current.id,
                details: 'Accounting link removed',
                detailsJson: { category: 'custom', event: 'crm_accounting_link_removed', kind, connectionId },
            });
            return { outcome: 'UNLINKED', link: null, retired: toLinkView(retiredRow, labels), replayed: false };
        }
        if (current && current.externalId === externalId) {
            return { outcome: 'UNCHANGED', link: toLinkView(current, labels), retired: null, replayed: false };
        }
        const holder = await holderOf(db, ctx, connectionId, kind, externalId);
        if (holder) {
            throw new ConflictError('Another record is linked to that id in the book.', {
                reason: 'CRM_ACCOUNTING_EXTERNAL_TAKEN',
                heldByLinkId: holder.id,
            });
        }
        if (current) await retire(db, ctx, current, 'REPLACED', commandId, now);
        const common = {
            tenantId: ctx.tenantId,
            connectionId,
            linkBasis: basis as CrmAccountingLinkBasis,
            linkedByUserId: ctx.userId as string,
            linkedAt: now,
            commandId,
            commandFingerprint: fingerprint,
        };
        const created: LinkRow =
            kind === 'CUSTOMER'
                ? fromCustomer(await db.crmAccountingCustomerLink.create({ data: { ...common, accountId: localId, externalCustomerId: externalId }, select: customerLinkSelect }))
                : fromItem(await db.crmAccountingItemLink.create({ data: { ...common, productId: localId, externalItemId: externalId }, select: itemLinkSelect }));
        const retiredRow = current ? await readLink(db, ctx, kind, current.id) : null;
        await logEvent(db, ctx, {
            action: 'CRM_ACCOUNTING_LINK_SET',
            entityType: kind === 'CUSTOMER' ? 'CrmAccountingCustomerLink' : 'CrmAccountingItemLink',
            entityId: created.id,
            details: current ? 'Accounting link replaced' : 'Accounting link added',
            detailsJson: { category: 'custom', event: 'crm_accounting_link_set', kind, connectionId, linkBasis: basis, replaced: current !== null },
        });
        return {
            outcome: 'LINKED',
            link: toLinkView(created, labels),
            retired: retiredRow ? toLinkView(retiredRow, labels) : null,
            replayed: false,
        };
    });
}

// ─── The book's own records ─────────────────────────────────────────────────

export interface CrmAccountingProviderRecord {
    externalId: string;
    /** The book's name or description for it (from the book, never stored). */
    label: string | null;
    /** A customer's company number, as the book holds it. */
    companyNumber: string | null;
    /** An item's unit. */
    unitLabel: string | null;
    /** The effective link holding this id, if any. */
    linked: { linkId: string; localId: string; localLabel: string | null } | null;
    /** A record that looks like this one, for a person to confirm; never linked by itself. */
    suggestion: { localId: string; localLabel: string; basis: 'COMPANY_NUMBER' | 'NAME' } | null;
}

export interface CrmAccountingProviderRecordPage {
    kind: CrmAccountingLinkKind;
    /** Why the book could not be read, or null. A failure is never an empty book. */
    failure: AccountingFailure | null;
    records: CrmAccountingProviderRecord[];
    page: number;
    nextPage: number | null;
    lastPage: number | null;
}

/** Pick the one local record a key points at, or none when several do. */
function uniqueBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T> {
    const seen = new Map<string, T | null>();
    for (const row of rows) {
        const key = keyOf(row);
        seen.set(key, seen.has(key) ? null : row);
    }
    const unique = new Map<string, T>();
    for (const [key, row] of seen) if (row) unique.set(key, row);
    return unique;
}

/** One page of the book's customers or items, with what each is linked to and a suggestion. */
export async function listCrmAccountingProviderRecords(
    ctx: RequestContext,
    connectionId: string,
    input: { kind: string; page?: number },
): Promise<CrmAccountingProviderRecordPage> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection', connectionId);
    const kind = kindField(input.kind);
    const page = input.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > 10_000) {
        throw badRequest('That is not a page of the book.', { reason: 'CRM_ACCOUNTING_PAGE_INVALID', field: 'page' });
    }
    const connection = await runInTenantContext(ctx, (db) => readConnection(db, ctx, connectionId));
    assertConnectionInUse(connection);
    const adapter = accountingAdapterFor(connection);
    const answer = kind === 'CUSTOMER' ? await adapter.listCustomers(page) : await adapter.listItems(page);
    if (!answer.ok) return { kind, failure: answer.code, records: [], page, nextPage: null, lastPage: null };
    const book = answer.value.records.map((r) =>
        'displayName' in r
            ? { externalId: r.externalId, label: r.displayName, companyNumber: r.companyNumber, unitLabel: null }
            : { externalId: r.externalId, label: r.description, companyNumber: null, unitLabel: r.unitLabel },
    );
    const externalIds = book.map((r) => r.externalId);

    return runInTenantContext(ctx, async (db) => {
        const holders: LinkRow[] =
            kind === 'CUSTOMER'
                ? (
                      await db.crmAccountingCustomerLink.findMany({
                          where: { tenantId: ctx.tenantId, connectionId, state: 'EFFECTIVE', externalCustomerId: { in: externalIds } },
                          select: customerLinkSelect,
                          take: externalIds.length,
                      })
                  ).map(fromCustomer)
                : (
                      await db.crmAccountingItemLink.findMany({
                          where: { tenantId: ctx.tenantId, connectionId, state: 'EFFECTIVE', externalItemId: { in: externalIds } },
                          select: itemLinkSelect,
                          take: externalIds.length,
                      })
                  ).map(fromItem);
        const byExternal = new Map(holders.map((h) => [h.externalId, h]));
        const nameKeys = [...new Set(book.map((r) => nameKey(r.label)).filter(Boolean))];

        // Candidates by company number (verified) and by name, among records open to finance.
        const byNumber = new Map<string, { id: string }>();
        const byName = new Map<string, { id: string }>();
        if (kind === 'CUSTOMER') {
            const numbers = [...new Set(book.map((r) => companyIdentifierValue('BG', r.companyNumber)).filter((n): n is string => !!n))];
            const [identified, named] = await Promise.all([
                numbers.length === 0
                    ? Promise.resolve([])
                    : db.crmIdentifier.findMany({
                          where: { tenantId: ctx.tenantId, kind: 'COMPANY_NUMBER', jurisdiction: 'BG', verified: true, value: { in: numbers } },
                          select: { accountId: true, value: true },
                          take: numbers.length * 2,
                      }),
                nameKeys.length === 0
                    ? Promise.resolve([])
                    : db.crmAccount.findMany({
                          where: { tenantId: ctx.tenantId, nameKey: { in: nameKeys } },
                          select: { id: true, nameKey: true },
                          take: nameKeys.length * 3,
                      }),
            ]);
            for (const [value, row] of uniqueBy(identified, (r) => r.value)) byNumber.set(value, { id: row.accountId });
            for (const [key, row] of uniqueBy(named, (r) => r.nameKey)) byName.set(key, { id: row.id });
        } else if (nameKeys.length > 0) {
            const named = await db.crmProduct.findMany({
                where: { tenantId: ctx.tenantId, productNameKey: { in: nameKeys } },
                select: { id: true, productNameKey: true },
                take: nameKeys.length * 3,
            });
            for (const [key, row] of uniqueBy(named, (r) => r.productNameKey)) byName.set(key, { id: row.id });
        }
        const candidateIds = [...new Set([...[...byNumber.values()].map((v) => v.id), ...[...byName.values()].map((v) => v.id)])];
        // A candidate already linked on this connection, to any id, is not suggested again.
        const linkedLocal = new Set<string>(
            candidateIds.length === 0
                ? []
                : kind === 'CUSTOMER'
                  ? (
                        await db.crmAccountingCustomerLink.findMany({
                            where: { tenantId: ctx.tenantId, connectionId, state: 'EFFECTIVE', accountId: { in: candidateIds } },
                            select: { accountId: true },
                            take: candidateIds.length,
                        })
                    ).map((l) => l.accountId)
                  : (
                        await db.crmAccountingItemLink.findMany({
                            where: { tenantId: ctx.tenantId, connectionId, state: 'EFFECTIVE', productId: { in: candidateIds } },
                            select: { productId: true },
                            take: candidateIds.length,
                        })
                    ).map((l) => l.productId),
        );
        const labels = await labelsFor(db, ctx, kind, [...holders.map((h) => h.localId), ...candidateIds]);

        const records = book.map((r): CrmAccountingProviderRecord => {
            const holder = byExternal.get(r.externalId) ?? null;
            let suggestion: CrmAccountingProviderRecord['suggestion'] = null;
            if (!holder) {
                const normalised = companyIdentifierValue('BG', r.companyNumber);
                const number = normalised ? byNumber.get(normalised) : undefined;
                const name = byName.get(nameKey(r.label));
                const pick = number ? { id: number.id, basis: 'COMPANY_NUMBER' as const } : name ? { id: name.id, basis: 'NAME' as const } : null;
                // Only a record open to finance and not already linked on this connection is suggested.
                if (pick && labels.has(pick.id) && !linkedLocal.has(pick.id)) {
                    suggestion = { localId: pick.id, localLabel: labels.get(pick.id)!, basis: pick.basis };
                }
            }
            return {
                ...r,
                linked: holder ? { linkId: holder.id, localId: holder.localId, localLabel: labels.get(holder.localId) ?? null } : null,
                suggestion,
            };
        });
        return { kind, failure: null, records, page: answer.value.page, nextPage: answer.value.nextPage, lastPage: answer.value.lastPage };
    });
}
