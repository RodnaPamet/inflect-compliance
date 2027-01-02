/**
 * Checks of a customer's or supplier's VAT number in VIES (Inflect Business
 * P30.1).
 *
 * The question is written before it leaves and settled with whatever came
 * back, so a check that was lost is seen as lost. Two VAT numbers leave: the
 * one asked about and the book's own, which is what makes VIES give a
 * consultation number, the proof that the question was asked.
 *
 * An answer that is not a plain yes or no is UNKNOWN and nothing else. No
 * answer of any kind blocks, holds or changes an invoice or a bill: each page
 * says what was known, from which day, and a person decides.
 *
 * While the look-up is off (`ERP_VIES_LOOKUP_ACTIVE`), a person asks on VIES's
 * own page and writes the answer down here (`TYPED`).
 *
 * @module usecases/erp/vat-checks
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_VIES_LOOKUP_ACTIVE } from '@/lib/erp/checks/lookup-brake';
import {
    readViesAnswer, traderNameDiffers, vatCheckStanding, viesNumberOf, type VatCheckOutcome, type VatCheckStanding, type ViesNumber, type ViesReading,
} from '@/lib/erp/checks/vies-answer';
import { askVies, VIES_TIMEOUT_MS } from '@/lib/erp/checks/vies-client';
import { isErpRehearsalInTx } from './cutover/authority';
import { assertErp, assertErpCommandId, assertErpPerson, holdsErpKey, isErpPerson, isErpRecordId } from './policy';
import { oneOf, readTaxBook, sofiaDay } from './tax-support';

const CHECKS_SHOWN = 50;
/** How long a question may still be out. After it, a check without an answer has none. */
const STILL_ASKING_MS = VIES_TIMEOUT_MS + 10_000;

const checkSelect = {
    id: true, partyKind: true, partyId: true, registrationId: true, viesCountryCode: true, checkedNumber: true, requesterCountryCode: true, requesterNumber: true,
    checkSource: true, outcome: true, serviceCode: true, consultationNumber: true, answeredOn: true, nameDiffers: true, requestedByUserId: true, requestedAt: true, settledAt: true,
} satisfies Prisma.ErpVatNumberCheckSelect;
type CheckRow = Prisma.ErpVatNumberCheckGetPayload<{ select: typeof checkSelect }>;

export function vatCheckView(row: CheckRow, now: Date = new Date()) {
    const lost = row.outcome === null && now.getTime() - row.requestedAt.getTime() > STILL_ASKING_MS;
    return {
        id: row.id, registrationId: row.registrationId, number: `${row.viesCountryCode}${row.checkedNumber}`,
        askedBy: row.requesterCountryCode ? `${row.requesterCountryCode}${row.requesterNumber}` : null,
        source: row.checkSource as 'VIES' | 'TYPED',
        outcome: (lost ? 'UNKNOWN' : row.outcome) as VatCheckOutcome | null,
        serviceCode: lost ? 'NO_ANSWER_RECORDED' : row.serviceCode,
        consultationNumber: row.consultationNumber, answeredOn: row.answeredOn ? dateAsDay(row.answeredOn) : null,
        nameDiffers: row.nameDiffers, requestedByUserId: row.requestedByUserId, requestedAt: row.requestedAt,
    };
}
export type ErpVatCheckView = ReturnType<typeof vatCheckView>;

/** What a record, an invoice or a bill says about a number. */
export interface ErpVatStanding {
    readonly number: string;
    readonly state: VatCheckStanding<CheckRow>['state'];
    readonly answer: ErpVatCheckView | null;
    readonly unanswered: ErpVatCheckView | null;
}

/**
 * How one number stands, now and at a moment that has passed (an invoice's
 * issue, a bill's approval). Checks are never changed, so the second answer
 * is the same whenever it is read.
 */
export async function vatStandingInTx(db: PrismaTx, tenantId: string, number: ViesNumber, at: Date | null): Promise<{ now: ErpVatStanding; then: ErpVatStanding | null }> {
    const where = { tenantId, viesCountryCode: number.country, checkedNumber: number.number };
    const read = (extra: Prisma.ErpVatNumberCheckWhereInput, first: Prisma.ErpVatNumberCheckOrderByWithRelationInput[] = []) =>
        db.erpVatNumberCheck.findMany({ where: { ...where, ...extra }, orderBy: [...first, { requestedAt: 'desc' }, { id: 'desc' }], take: CHECKS_SHOWN, select: checkSelect });
    const byDay = [{ answeredOn: 'desc' as const }];
    // The newest plain answer is asked for by itself: a long outage may leave more unanswered questions than one page holds.
    const answered: Prisma.ErpVatNumberCheckWhereInput = { outcome: { in: ['VALID', 'INVALID'] } };
    const view = (rows: CheckRow[], on: Date | null): ErpVatStanding => {
        const s = vatCheckStanding(rows, on);
        return { number: `${number.country}${number.number}`, state: s.state, answer: s.answer && vatCheckView(s.answer), unanswered: s.unanswered && vatCheckView(s.unanswered) };
    };
    const newest = [...await read({}), ...await read(answered, byDay)];
    const before = at === null ? null : [...await read({ requestedAt: { lte: at } }), ...await read({ ...answered, settledAt: { lte: at } }, byDay)];
    return { now: view(newest, null), then: before && view(before, at) };
}

/** How each of several numbers stands now, by the number as it is written: one read for a page of documents. */
export async function vatStandingsInTx(db: PrismaTx, tenantId: string, numbers: readonly ViesNumber[]): Promise<Map<string, ErpVatStanding['state'] | 'UNKNOWN'>> {
    const wanted = new Set(numbers.map((n) => `${n.country}${n.number}`));
    if (wanted.size === 0) return new Map();
    const countries = [...new Set(numbers.map((n) => n.country))];
    const written = [...new Set(numbers.map((n) => n.number))];
    const where = { tenantId, viesCountryCode: { in: countries }, checkedNumber: { in: written } };
    // One row a number, so the limit is every pair the two lists can make and cuts none.
    const page = { distinct: ['viesCountryCode' as const, 'checkedNumber' as const], take: countries.length * written.length, select: checkSelect };
    // The newest plain answer and the newest question of each number are all a standing rests on.
    const answers = await db.erpVatNumberCheck.findMany({ where: { ...where, outcome: { in: ['VALID', 'INVALID'] } }, orderBy: [{ answeredOn: 'desc' }, { requestedAt: 'desc' }, { id: 'desc' }], ...page });
    const questions = await db.erpVatNumberCheck.findMany({ where, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], ...page });
    const rows = new Map<string, CheckRow[]>();
    for (const row of [...answers, ...questions]) {
        const key = `${row.viesCountryCode}${row.checkedNumber}`;
        if (wanted.has(key)) rows.set(key, [...(rows.get(key) ?? []), row]);
    }
    return new Map([...rows].map(([key, checks]) => {
        const s = vatCheckStanding(checks);
        return [key, s.state === 'UNCHECKED' && s.unanswered ? 'UNKNOWN' : s.state];
    }));
}

/** The checks of one customer or supplier, newest first. */
export async function listErpVatChecks(ctx: RequestContext, query: { partyKind: 'CUSTOMER' | 'SUPPLIER'; partyId: string }) {
    await assertErp(ctx, 'view', 'ErpVatNumberCheck', query.partyId);
    if (!isErpRecordId(query.partyId)) throw notFound('Record not found.');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpVatNumberCheck.findMany({
            where: { tenantId: ctx.tenantId, partyKind: query.partyKind, partyId: query.partyId }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], take: CHECKS_SHOWN + 1,
            select: { ...checkSelect, viesAnswerText: true },
        });
        const party = query.partyKind === 'CUSTOMER' ? { customerId: query.partyId } : { supplierId: query.partyId };
        const live = await db.erpTaxRegistration.findMany({
            where: { tenantId: ctx.tenantId, ...party, registrationKind: 'VAT', validTo: null }, orderBy: [{ validFrom: 'desc' }, { id: 'asc' }], take: 5, select: { id: true, countryCode: true, registrationNumber: true },
        });
        const standings: Array<{ registrationId: string; standing: ErpVatStanding }> = [];
        for (const r of live) {
            const number = viesNumberOf(r.countryCode, r.registrationNumber);
            if (number) standings.push({ registrationId: r.id, standing: (await vatStandingInTx(db, ctx.tenantId, number, null)).now });
        }
        const mayWrite = isErpPerson(ctx) && holdsErpKey(ctx, 'records_manage');
        return {
            standings,
            checks: rows.slice(0, CHECKS_SHOWN).map((row) => ({ ...vatCheckView(row), trader: traderOf(row) })),
            truncated: rows.length > CHECKS_SHOWN,
            can: { ask: mayWrite && ERP_VIES_LOOKUP_ACTIVE, record: mayWrite },
        };
    });
}

/** The trader as VIES named it, read again from the stored answer. */
function traderOf(row: CheckRow & { viesAnswerText: string | null }): { name: string | null; address: string | null } | null {
    if (!row.viesAnswerText || row.outcome !== 'VALID') return null;
    const said = readViesAnswer(200, row.viesAnswerText, { country: row.viesCountryCode, number: row.checkedNumber }, row.requesterNumber !== null);
    return said.traderName || said.traderAddress ? { name: said.traderName, address: said.traderAddress } : null;
}

async function readNumberInTx(db: PrismaTx, ctx: RequestContext, registrationId: string) {
    if (!isErpRecordId(registrationId)) throw notFound('Registration not found.');
    const r = await db.erpTaxRegistration.findFirst({
        where: { tenantId: ctx.tenantId, id: registrationId },
        select: {
            id: true, registrationKind: true, countryCode: true, registrationNumber: true,
            customer: { select: { id: true, legalName: true } }, supplier: { select: { id: true, legalName: true } },
        },
    });
    const party = r?.customer ?? r?.supplier;
    if (!r || !party) throw notFound('Registration not found.');
    const number = r.registrationKind === 'VAT' ? viesNumberOf(r.countryCode, r.registrationNumber) : null;
    if (!number) {
        throw new ConflictError('VIES answers about VAT numbers of the EU only, written as their country writes them.', { reason: 'ERP_VAT_CHECK_NOT_EU' });
    }
    return { registrationId: r.id, number, partyKind: r.customer ? 'CUSTOMER' as const : 'SUPPLIER' as const, partyId: party.id, legalName: party.legalName };
}

/** Ask VIES now. Whatever it answers is kept, and the answer is the check. */
export async function askErpVatNumber(ctx: RequestContext, input: { registrationId: string; bookId: string; commandId: string }) {
    await assertErpPerson(ctx, 'records_manage', 'ErpVatNumberCheck', input.registrationId);
    const commandId = assertErpCommandId(input.commandId);
    if (!ERP_VIES_LOOKUP_ACTIVE) {
        throw new ConflictError('Asking VIES from here is switched off. Ask on its own page and write the answer down.', { reason: 'ERP_VIES_LOOKUP_OFF' });
    }
    const opened = await runInTenantContext(ctx, async (db) => {
        const about = await readNumberInTx(db, ctx, input.registrationId);
        const book = await readTaxBook(db, ctx, input.bookId);
        if (await isErpRehearsalInTx(db, ctx.tenantId)) {
            throw new ConflictError('A rehearsal workspace asks nobody outside. Write the answer down instead.', { reason: 'ERP_VAT_CHECK_REHEARSAL' });
        }
        // One question about a number at a time: VIES counts the questions of an address.
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`erp-vat-check:${ctx.tenantId}:${about.number.country}${about.number.number}`}))`;
        const same = await db.erpVatNumberCheck.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: checkSelect });
        if (same) {
            if (same.registrationId !== about.registrationId || same.checkSource !== 'VIES') throw commandReused();
            return { replay: same };
        }
        const out = await db.erpVatNumberCheck.findFirst({
            where: { tenantId: ctx.tenantId, viesCountryCode: about.number.country, checkedNumber: about.number.number, outcome: null, requestedAt: { gt: new Date(Date.now() - STILL_ASKING_MS) } },
            select: { id: true },
        });
        if (out) throw new ConflictError('This number is being asked about already. Wait for the answer.', { reason: 'ERP_VAT_CHECK_RUNNING' });
        const requester = book.vatNumber ? viesNumberOf('BG', book.vatNumber.replace(/^BG/, '')) : null;
        const row = await db.erpVatNumberCheck.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, partyKind: about.partyKind, partyId: about.partyId, registrationId: about.registrationId,
                viesCountryCode: about.number.country, checkedNumber: about.number.number, requesterCountryCode: requester?.country ?? null, requesterNumber: requester?.number ?? null,
                checkSource: 'VIES', requestedByUserId: ctx.userId as string, requestedAt: new Date(), commandId,
            },
            select: { id: true },
        });
        return { id: row.id, about, requester };
    });
    if ('replay' in opened && opened.replay) return { check: vatCheckView(opened.replay), replayed: true };
    const { id, about, requester } = opened as Exclude<typeof opened, { replay: CheckRow }>;

    // Outside every transaction: a member state may take its time.
    const { reading, text } = await askVies(about.number, requester);
    const settled = await runInTenantContext(ctx, async (db) => {
        const row = await db.erpVatNumberCheck.update({
            where: { id, tenantId: ctx.tenantId }, data: settlementOf(reading, text, about.legalName), select: checkSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_VAT_NUMBER_CHECKED', entityType: 'ErpVatNumberCheck', entityId: row.id, detailsJson: auditDetails(row, 'erp_vat_number_checked') });
        return row;
    });
    return { check: vatCheckView(settled), replayed: false };
}

function settlementOf(reading: ViesReading, text: string | null, legalName: string): Prisma.ErpVatNumberCheckUncheckedUpdateInput {
    return {
        outcome: reading.outcome, serviceCode: reading.serviceCode, consultationNumber: reading.consultationNumber,
        answeredOn: reading.outcome !== 'UNKNOWN' && reading.answeredOn ? dayAsDate(reading.answeredOn) : null,
        viesAnswerText: text || null, answerHash: text ? createHash('sha256').update(text, 'utf8').digest('hex') : null,
        nameDiffers: reading.outcome === 'VALID' ? traderNameDiffers(legalName, reading.traderName) : null, settledAt: new Date(),
    };
}

const commandReused = () => new ConflictError('That command was already used for another check.', { reason: 'ERP_COMMAND_REUSED' });

/** The audit row names the record and the outcome, never the number, the trader or the proof. */
const auditDetails = (row: CheckRow, event: string) => ({
    category: 'custom' as const, event, partyKind: row.partyKind, partyId: row.partyId, outcome: row.outcome, serviceCode: row.serviceCode,
    hasConsultationNumber: row.consultationNumber !== null, nameDiffers: row.nameDiffers,
});

/** Write down what VIES's own page said to a person. The consultation number is asked for: without it nobody can show the check was made. */
export async function recordErpVatCheck(
    ctx: RequestContext, input: { registrationId: string; bookId: string; outcome: string; consultationNumber: string; answeredOn: string; commandId: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'records_manage', 'ErpVatNumberCheck', input.registrationId);
    const commandId = assertErpCommandId(input.commandId);
    const outcome = oneOf(input.outcome, ['VALID', 'INVALID'] as const, 'outcome');
    const consultationNumber = typeof input.consultationNumber === 'string' ? input.consultationNumber.trim() : '';
    if (!/^[A-Za-z0-9+/=_-]{4,60}$/.test(consultationNumber)) {
        throw badRequest('A consultation number is the code VIES shows, 4 to 60 letters and digits.', { reason: 'ERP_FIELD_INVALID', field: 'consultationNumber' });
    }
    if (!isCalendarDay(input.answeredOn) || input.answeredOn > sofiaDay(now)) {
        throw badRequest('The day of the answer is YYYY-MM-DD and not in the future.', { reason: 'ERP_FIELD_INVALID', field: 'answeredOn' });
    }
    return runInTenantContext(ctx, async (db) => {
        const about = await readNumberInTx(db, ctx, input.registrationId);
        const book = await readTaxBook(db, ctx, input.bookId);
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`erp-vat-check:${ctx.tenantId}:${about.number.country}${about.number.number}`}))`;
        const same = await db.erpVatNumberCheck.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: checkSelect });
        if (same) {
            if (same.registrationId !== about.registrationId || same.checkSource !== 'TYPED' || same.outcome !== outcome || same.consultationNumber !== consultationNumber || !same.answeredOn || dateAsDay(same.answeredOn) !== input.answeredOn) throw commandReused();
            return { check: vatCheckView(same), replayed: true };
        }
        const requester = book.vatNumber ? viesNumberOf('BG', book.vatNumber.replace(/^BG/, '')) : null;
        const row = await db.erpVatNumberCheck.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, partyKind: about.partyKind, partyId: about.partyId, registrationId: about.registrationId,
                viesCountryCode: about.number.country, checkedNumber: about.number.number, requesterCountryCode: requester?.country ?? null, requesterNumber: requester?.number ?? null,
                checkSource: 'TYPED', outcome, consultationNumber, answeredOn: dayAsDate(input.answeredOn),
                requestedByUserId: ctx.userId as string, requestedAt: now, settledAt: now, commandId,
            },
            select: checkSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_VAT_CHECK_RECORDED', entityType: 'ErpVatNumberCheck', entityId: row.id, detailsJson: auditDetails(row, 'erp_vat_check_recorded') });
        return { check: vatCheckView(row), replayed: false };
    });
}
