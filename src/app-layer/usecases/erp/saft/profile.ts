/**
 * What a SAF-T file has to say that no ERP record holds: the company's own
 * address, contact person, accounts at the bank and place in a group, and the
 * address and identifying number of each customer and supplier (Inflect
 * Business P19).
 *
 * Each save is a new revision, encrypted, and a packet keeps the revisions it
 * was built from. The audit row names the record and the revision only: a
 * contact person, an address or a personal number is never in it.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    checkSaftParty, checkSaftProfile, maskedIdentifier, type Checked, type SaftPartyDetails, type SaftProfile,
} from '@/lib/erp/saft/profile-rules';
import type { SaftPartyKind, SaftPartyListItem } from '@/lib/erp/saft/contract';
import { erpNameKey } from '@/lib/erp/normalize';
import { assertErp, assertErpPerson, erpPageSize, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { escapeLike } from '@/lib/db/like-text';

const PARTY_KINDS = ['CUSTOMER', 'SUPPLIER'] as const;

/** Markup out of every text before it is checked, so what is checked is what is stored. */
function cleaned(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return sanitizePlainText(value.slice(0, 1_000));
    if (typeof value !== 'object' || value === null || depth > 4) return typeof value === 'object' ? null : value;
    if (Array.isArray(value)) return value.slice(0, 200).map((v) => cleaned(v, depth + 1));
    return Object.fromEntries(Object.entries(value).slice(0, 50).map(([k, v]) => [k, cleaned(v, depth + 1)]));
}

function valueOf<T>(checked: Checked<T>): T {
    if (checked.ok) return checked.value;
    const { field, code, max } = checked.problem;
    if (code === 'REQUIRED') throw badRequest('This detail is required.', { reason: 'ERP_FIELD_INVALID', field, code });
    if (code === 'TOO_LONG') throw badRequest('This detail is too long for the file.', { reason: 'ERP_FIELD_INVALID', field, code, max });
    throw badRequest('This detail is not valid.', { reason: 'ERP_FIELD_INVALID', field, code });
}

const stale = (revision: number) => new ConflictError('The details changed since they were read. Read them again and repeat the change.', { reason: 'ERP_STALE_VERSION', revision });

/** What was stored, or null when it is not even JSON: a row this build cannot read must not stop the page that repairs it. */
function parsed(json: string): unknown {
    try {
        return JSON.parse(json);
    } catch {
        return null;
    }
}

const mayEdit = (ctx: RequestContext) => ({ edit: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') });

// ─── The company ───────────────────────────────────────────────────────

const profileSelect = { id: true, revision: true, saftProfileJson: true, createdAt: true } as const;

export interface StoredProfile {
    readonly id: string;
    readonly revision: number;
    readonly createdAt: Date;
    /** Null when what is stored no longer reads under these rules. The revision still counts: the next save follows it. */
    readonly profile: SaftProfile | null;
    readonly json: string;
}

export async function newestSaftProfileInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<StoredProfile | null> {
    const row = await db.erpSaftProfile.findFirst({ where: { tenantId, bookId }, orderBy: { revision: 'desc' }, select: profileSelect });
    if (!row) return null;
    const read = checkSaftProfile(parsed(row.saftProfileJson));
    return { id: row.id, revision: row.revision, createdAt: row.createdAt, profile: read.ok ? read.value : null, json: row.saftProfileJson };
}

const profileView = <P extends SaftProfile | null>(row: { revision: number; createdAt: Date; profile: P }) => ({ revision: row.revision, savedAt: row.createdAt.toISOString(), profile: row.profile });

export async function getErpSaftProfile(ctx: RequestContext, input: { bookId: string }) {
    await assertErp(ctx, 'view', 'ErpSaftProfile', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const row = await newestSaftProfileInTx(db, ctx.tenantId, book.id);
        return {
            book: { id: book.id, taxpayerId: book.taxpayerId, vatNumber: book.vatNumber, entityLabel: book.entityLabel },
            details: row ? profileView(row) : null, can: mayEdit(ctx),
        };
    });
}

export async function saveErpSaftProfile(ctx: RequestContext, input: { bookId: string; expectedRevision: number; profile: unknown }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSaftProfile', input.bookId);
    const profile = valueOf(checkSaftProfile(cleaned(input.profile)));
    const saftProfileJson = JSON.stringify(profile);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await newestSaftProfileInTx(db, ctx.tenantId, book.id);
        if (last?.profile && last.json === saftProfileJson) return { ...profileView({ ...last, profile: last.profile }), replayed: true };
        if ((last?.revision ?? 0) !== input.expectedRevision) throw stale(last?.revision ?? 0);
        const row = await db.erpSaftProfile.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, revision: input.expectedRevision + 1, saftProfileJson, changedByUserId: ctx.userId as string }, select: profileSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SAFT_PROFILE_SAVED', entityType: 'ErpSaftProfile', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_saft_profile_saved', bookId: book.id, revision: row.revision },
        });
        return { ...profileView({ ...row, profile }), replayed: false };
    });
}

// ─── A customer or a supplier ──────────────────────────────────────────

export interface StoredParty {
    readonly revision: number;
    /** Null when what is stored no longer reads, or its number no longer fits the record's country. */
    readonly details: SaftPartyDetails | null;
    readonly json: string;
}

/**
 * The newest details of each named party. A stored row is read back through
 * the same check; one whose record has moved to another country since has no
 * details, so the file asks for it again rather than printing a stale number,
 * and keeps its revision, so a person can save over it.
 */
export async function newestSaftPartiesInTx(
    db: PrismaTx, tenantId: string, bookId: string, partyKind: SaftPartyKind, parties: ReadonlyArray<{ readonly id: string; readonly countryCode: string }>,
): Promise<Map<string, StoredParty>> {
    if (parties.length === 0) return new Map();
    const rows = await db.erpSaftParty.findMany({
        where: { tenantId, bookId, partyKind, partyId: { in: parties.map((p) => p.id) } },
        distinct: ['partyId'], orderBy: [{ partyId: 'asc' }, { revision: 'desc' }], select: { partyId: true, revision: true, saftPartyJson: true }, take: parties.length,
    });
    const countryOf = new Map(parties.map((p) => [p.id, p.countryCode]));
    const found = new Map<string, StoredParty>();
    for (const row of rows) {
        const read = checkSaftParty(countryOf.get(row.partyId) ?? '', parsed(row.saftPartyJson));
        found.set(row.partyId, { revision: row.revision, details: read.ok ? read.value : null, json: row.saftPartyJson });
    }
    return found;
}

async function readParty(db: PrismaTx, ctx: RequestContext, partyKind: SaftPartyKind, partyId: string) {
    if (!isErpRecordId(partyId)) throw notFound('Customer or supplier not found.');
    const where = { id: partyId, tenantId: ctx.tenantId };
    const row = partyKind === 'CUSTOMER'
        ? await db.erpCustomer.findFirst({ where, select: { id: true, legalName: true, countryCode: true } })
        : await db.erpSupplier.findFirst({ where, select: { id: true, legalName: true, countryCode: true } });
    if (!row) throw notFound('Customer or supplier not found.');
    return row;
}

const partyView = (party: { id: string; legalName: string; countryCode: string }, stored: StoredParty | null) => ({
    partyId: party.id, legalName: party.legalName, countryCode: party.countryCode, revision: stored?.revision ?? 0,
    details: stored?.details ? { ...stored.details, identifier: maskedIdentifier(stored.details.identifier) } : null,
});

export async function getErpSaftParty(ctx: RequestContext, input: { bookId: string; partyKind: string; partyId: string }) {
    await assertErp(ctx, 'view', 'ErpSaftParty', input.partyId);
    const partyKind = oneOf(input.partyKind, PARTY_KINDS, 'partyKind');
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const party = await readParty(db, ctx, partyKind, input.partyId);
        const stored = (await newestSaftPartiesInTx(db, ctx.tenantId, book.id, partyKind, [party])).get(party.id) ?? null;
        return { ...partyView(party, stored), can: mayEdit(ctx) };
    });
}

const PARTY_STATES = ['MISSING', 'SET'] as const;
/** Records one answer looks through for those of one state. Past it the page is short and says where to go on. */
const LOOKED_THROUGH_MAX = 1_000;
const LOOK_AT_ONCE = 100;

/**
 * Everybody the book may have to name, with whether the file's details are
 * there. Names are searched by the key the records keep for it. Whether the
 * details are there is known only once they are decrypted and checked, so
 * that choice reads on, a batch at a time, until the page is full.
 */
export async function listErpSaftParties(
    ctx: RequestContext, input: { bookId: string; partyKind: string; search?: string; state?: string; cursor?: string; limit?: number },
): Promise<{ items: SaftPartyListItem[]; nextCursor: string | null; can: { edit: boolean } }> {
    await assertErp(ctx, 'view', 'ErpSaftParty', input.bookId);
    const partyKind = oneOf(input.partyKind, PARTY_KINDS, 'partyKind');
    const wanted = input.state === undefined ? null : oneOf(input.state, PARTY_STATES, 'state');
    const key = input.search ? erpNameKey(input.search) : '';
    const take = erpPageSize(input.limit);
    if (input.cursor !== undefined && !isErpRecordId(input.cursor)) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const items: SaftPartyListItem[] = [];
        let after = input.cursor ?? null;
        let more = true;
        const batch = wanted ? LOOK_AT_ONCE : take;
        for (let looked = 0; more && items.length < take && looked < LOOKED_THROUGH_MAX; looked += batch) { // guardrail-allow: n+1 — at most ten batches, and one when every state is asked for
            const args = {
                where: { tenantId: ctx.tenantId, ...(key ? { legalNameKey: { contains: escapeLike(key) } } : {}), ...(after ? { id: { gt: after } } : {}) },
                orderBy: { id: 'asc' as const }, take: batch + 1, select: { id: true, legalName: true, countryCode: true },
            };
            const rows = partyKind === 'CUSTOMER' ? await db.erpCustomer.findMany(args) : await db.erpSupplier.findMany(args);
            const page = rows.slice(0, batch);
            const stored = await newestSaftPartiesInTx(db, ctx.tenantId, book.id, partyKind, page);
            more = rows.length > batch;
            for (const [i, p] of page.entries()) {
                const details = stored.get(p.id);
                const complete = Boolean(details?.details);
                after = p.id;
                if (!wanted || (wanted === 'SET') === complete) items.push({ partyId: p.id, legalName: p.legalName, countryCode: p.countryCode, revision: details?.revision ?? 0, complete });
                if (items.length === take) {
                    more = more || i < page.length - 1;
                    break;
                }
            }
        }
        return { items, nextCursor: more ? after : null, can: mayEdit(ctx) };
    });
}

export async function saveErpSaftParty(ctx: RequestContext, input: { bookId: string; partyKind: string; partyId: string; expectedRevision: number; details: unknown }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSaftParty', input.partyId);
    const partyKind = oneOf(input.partyKind, PARTY_KINDS, 'partyKind');
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const party = await readParty(db, ctx, partyKind, input.partyId);
        await lockTaxBook(db, book.id);
        const last = (await newestSaftPartiesInTx(db, ctx.tenantId, book.id, partyKind, [party])).get(party.id) ?? null;
        const revision = last?.revision ?? 0;
        const details = valueOf(checkSaftParty(party.countryCode, keepingPersonNumber(cleaned(input.details), last)));
        const saftPartyJson = JSON.stringify(details);
        if (last?.details && last.json === saftPartyJson) return { ...partyView(party, last), replayed: true };
        if (revision !== input.expectedRevision) throw stale(revision);
        const row = await db.erpSaftParty.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, partyKind, partyId: party.id, revision: revision + 1, saftPartyJson, changedByUserId: ctx.userId as string },
            select: { id: true, revision: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_SAFT_PARTY_SAVED', entityType: 'ErpSaftParty', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_saft_party_saved', bookId: book.id, partyKind, partyId: party.id, revision: row.revision },
        });
        return { ...partyView(party, { revision: row.revision, details, json: saftPartyJson }), replayed: false };
    });
}

/** A page is shown a personal number by its last four digits. Sent back unchanged, it means the stored one. */
function keepingPersonNumber(details: unknown, last: StoredParty | null): unknown {
    const stored = last?.details?.identifier;
    if (stored?.kind !== 'PERSON_BG' || typeof details !== 'object' || details === null) return details;
    const sent = (details as { identifier?: { kind?: unknown; value?: unknown } }).identifier;
    return sent?.kind === 'PERSON_BG' && sent.value === maskedIdentifier(stored).value ? { ...details, identifier: stored } : details;
}
