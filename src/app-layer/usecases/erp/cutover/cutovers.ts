/**
 * Planning a company's move to ERP, and ending it (Inflect Business P27.3).
 *
 * A cutover names the day, the areas and the former system. Each area of a book
 * is in at most one live cutover (a partial unique behind the check here).
 * Planning stops nothing: the former system writes until a freeze.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { readHeldModulesById } from '@/lib/server/module-grants.server';
import { dateAsDay, dayAsDate, periodOfDay } from '@/lib/erp/books';
import { ERP_AREAS, ERP_LIVE_AREA_STATES, type ErpArea } from '@/lib/erp/cutover/areas';
import { ERP_CUTOVER_ABANDON_CODES, ERP_CUTOVER_CLOSED_CODE, cutoverDayRefusal, mayCloseAreas, type ErpCutoverAbandonCode } from '@/lib/erp/cutover/plan';
import { ERP_CUTOVER_SETUP_KINDS, byHandRefusal, type ErpCutoverSetupKind } from '@/lib/erp/cutover/setup-kinds';
import { cleanDay } from '../close/support';
import { assertErpCommandId, assertErpPerson, erpFingerprint } from '../policy';
import { lockTaxBook, oneOf } from '../tax-support';
import { isErpRehearsalInTx } from './authority';
import { closeCutoverTasksInTx, openLines, refreshLinesInTx } from './checklist';
import {
    CUTOVER_TX, afterAreaLeft, areaOf, areasOf, assertCutoverVersion, cutoverSelect, lockCutoverInTx, moveAreaInTx, moveAreasInTx, moveCutoverInTx,
    readCutoverBookInTx, type CutoverRow,
} from './support';
import { readUnsettledErpEffectsInTx } from './unsettled-effects';

export interface PlanErpCutoverInput {
    /** The first day ERP is the writer. The first of a month for sales and payroll. */
    cutoverDay: string;
    areas: readonly ErpArea[];
    /** Left out by a new company, which has nothing to bring over. */
    formerSystemLabel?: string | null;
    /** CRM hands its accepted sales to this book. Always so when sales move in a workspace that holds CRM. */
    withCrm: boolean;
    /** BY_HAND is the shorter checklist. Left out, it is the full one. */
    setupKind?: ErpCutoverSetupKind;
    commandId: string;
}

function cleanAreas(value: unknown): ErpArea[] {
    const asked = Array.isArray(value) ? value : [];
    const areas = ERP_AREAS.filter((a) => asked.includes(a));
    if (areas.length === 0 || areas.length !== asked.length) throw badRequest('Name one or more areas, each once.', { reason: 'ERP_FIELD_INVALID', field: 'areas' });
    return areas;
}

/** Why the shorter checklist does not fit the move. */
function byHandMisfit(move: Parameters<typeof byHandRefusal>[0]): ConflictError | null {
    switch (byHandRefusal(move)) {
        case 'ERP_CUTOVER_BY_HAND_AREAS':
            return new ConflictError('The shorter set-up covers sales and tax filings. Plan the other areas with the full checklist.', { reason: 'ERP_CUTOVER_BY_HAND_AREAS' });
        case 'ERP_CUTOVER_BY_HAND_FORMER':
            return new ConflictError('The shorter set-up brings nothing over from a former system. Plan this move with the full checklist.', { reason: 'ERP_CUTOVER_BY_HAND_FORMER' });
        case 'ERP_CUTOVER_BY_HAND_CRM':
            return new ConflictError('Sales come from CRM in this workspace, so they move with the full checklist. Tax filings alone can use the shorter one.', { reason: 'ERP_CUTOVER_BY_HAND_CRM' });
        default: return null;
    }
}

function cleanFormerSystem(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    const label = typeof value === 'string' ? sanitizePlainText(value).trim() : '';
    if (label.length < 1 || label.length > 80) throw badRequest('Name the former system in 1 to 80 characters.', { reason: 'ERP_FIELD_INVALID', field: 'formerSystemLabel' });
    return label;
}

export function cutoverHead(cutover: CutoverRow) {
    const { freezeJson: _figures, domains, ...rest } = cutover;
    return {
        ...rest, cutoverDay: dateAsDay(cutover.cutoverDay),
        areas: domains.map((d) => ({ ...d, nativeFrom: d.nativeFrom ? dateAsDay(d.nativeFrom) : null })),
    };
}

/** Plan a cutover and make its checklist, with a task for every line that is not met yet. */
export async function planErpCutover(ctx: RequestContext, bookId: string, input: PlanErpCutoverInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCutover', bookId);
    const createKey = assertErpCommandId(input.commandId);
    const cutoverDay = cleanDay(input.cutoverDay, 'cutoverDay');
    const areas = cleanAreas(input.areas);
    const formerSystemLabel = cleanFormerSystem(input.formerSystemLabel);
    const setupKind = oneOf(input.setupKind ?? 'FULL', ERP_CUTOVER_SETUP_KINDS, 'setupKind');
    const createFingerprint = erpFingerprint([bookId, cutoverDay, areas, formerSystemLabel, input.withCrm === true, ctx.userId, ...(setupKind === 'BY_HAND' ? [setupKind] : [])]);
    // Asked of the workspace, not of the person: somebody without a CRM seat plans too, and CRM could go on issuing elsewhere beside ERP.
    const withCrm = input.withCrm === true || (areas.includes('SALES') && (await readHeldModulesById(ctx.tenantId)).includes('CRM'));
    const misfit = setupKind === 'BY_HAND' ? byHandMisfit({ areas, formerSystem: formerSystemLabel !== null, withCrm }) : null;
    const out = await runInTenantContext(ctx, async (db) => {
        const book = await readCutoverBookInTx(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpCutover.findFirst({ where: { tenantId: ctx.tenantId, createKey }, select: { ...cutoverSelect, createFingerprint: true } });
        if (earlier) {
            const { createFingerprint: was, ...row } = earlier;
            if (was !== createFingerprint) throw new ConflictError('That command id was already used for another cutover.', { reason: 'ERP_CUTOVER_COMMAND_REUSED' });
            return { cutover: cutoverHead(row), open: [] as string[], replayed: true };
        }
        if (await isErpRehearsalInTx(db, ctx.tenantId)) {
            throw new ConflictError('A rehearsal never becomes the real books. Plan the cutover in the company\'s own workspace.', { reason: 'ERP_REHEARSAL_WORKSPACE' });
        }
        if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        if (misfit) throw misfit;
        if (cutoverDayRefusal(cutoverDay, areas)) {
            throw new ConflictError('Sales and payroll change over on the first day of a month, because a month has one sales ledger and one payroll.', { reason: 'ERP_CUTOVER_MONTH_START' });
        }
        const taken = await db.erpCutoverDomain.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, domain: { in: areas }, domainState: { in: [...ERP_LIVE_AREA_STATES] } }, select: { domain: true }, take: ERP_AREAS.length,
        });
        if (taken.length > 0) {
            throw new ConflictError('An area is already in a cutover of this book.', { reason: 'ERP_CUTOVER_AREA_TAKEN', areas: taken.map((t) => t.domain) });
        }
        const last = await db.erpCutover.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { cutoverNo: 'desc' }, select: { cutoverNo: true } });
        const { id } = await db.erpCutover.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, cutoverNo: (last?.cutoverNo ?? 0) + 1, cutoverDay: dayAsDate(cutoverDay), formerSystemLabel, withCrm, setupKind,
                createKey, createFingerprint, createdByUserId: ctx.userId as string,
            },
            select: { id: true },
        });
        await db.erpCutoverDomain.createMany({ data: areas.map((domain) => ({ tenantId: ctx.tenantId, cutoverId: id, bookId: book.id, domain })) });
        const cutover = await db.erpCutover.findUniqueOrThrow({ where: { id }, select: cutoverSelect });
        const { items } = await refreshLinesInTx(db, ctx, book, cutover, now);
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_PLANNED', entityType: 'ErpCutover', entityId: id,
            detailsJson: {
                category: 'custom', event: 'erp_cutover_planned', bookId: book.id, cutoverNo: cutover.cutoverNo, cutoverDay, areas, withCrm, setupKind,
                formerSystem: formerSystemLabel !== null, lines: items.length,
            },
        });
        return { cutover: cutoverHead(cutover), open: openLines(items), replayed: false };
    }, CUTOVER_TX);
    if (!out.replayed) await moduleTasksChanged(ctx);
    return out;
}

export function finishedRefusal(cutover: Pick<CutoverRow, 'cutoverStatus'>): ConflictError {
    return new ConflictError('This cutover is finished.', { reason: 'ERP_CUTOVER_FINISHED', cutoverStatus: cutover.cutoverStatus });
}

/** Give the plan up before ERP writes in any area. The former system goes on. */
export async function abandonErpCutover(ctx: RequestContext, cutoverId: string, input: { abandonCode: ErpCutoverAbandonCode; expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    const abandonCode = oneOf(input.abandonCode, ERP_CUTOVER_ABANDON_CODES, 'abandonCode');
    const out = await runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        if (cutover.cutoverStatus === 'ABANDONED' && cutover.endedByUserId === ctx.userId && cutover.endedCode === abandonCode) return { cutover: cutoverHead(cutover), replayed: true };
        if (cutover.cutoverStatus === 'ACTIVE') {
            throw new ConflictError('ERP already writes in an area. Take the areas back instead.', { reason: 'ERP_CUTOVER_ACTIVE' });
        }
        if (cutover.cutoverStatus !== 'PLANNED' && cutover.cutoverStatus !== 'FROZEN') throw finishedRefusal(cutover);
        assertCutoverVersion(cutover, input.expectedVersion);
        await moveAreasInTx(db, ctx, cutover.id, ['PLANNED', 'FROZEN'], 'ABANDONED');
        await moveCutoverInTx(db, ctx, cutover, { cutoverStatus: 'ABANDONED', endedByUserId: ctx.userId as string, endedAt: now, endedCode: abandonCode });
        await closeCutoverTasksInTx(db, ctx, cutover, now);
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_ABANDONED', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_cutover_abandoned', bookId: book.id, cutoverNo: cutover.cutoverNo, before: { cutoverStatus: cutover.cutoverStatus }, abandonCode },
        });
        return { cutover: cutoverHead(await db.erpCutover.findUniqueOrThrow({ where: { id: cutover.id }, select: cutoverSelect })), replayed: false };
    }, CUTOVER_TX);
    if (!out.replayed) await moduleTasksChanged(ctx);
    return out;
}

/**
 * Give up one area that waits while others already started. A cutover that runs
 * is never frozen again, so an area whose figures moved is planned again in a
 * new one.
 */
export async function abandonErpCutoverArea(ctx: RequestContext, cutoverId: string, input: { area: ErpArea; abandonCode: ErpCutoverAbandonCode; expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    const area = oneOf(input.area, ERP_AREAS, 'area');
    const abandonCode = oneOf(input.abandonCode, ERP_CUTOVER_ABANDON_CODES, 'abandonCode');
    return runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        const row = areaOf(cutover, area);
        if (row.domainState === 'ABANDONED') return { cutover: cutoverHead(cutover), replayed: true };
        if (cutover.cutoverStatus !== 'ACTIVE' || row.domainState !== 'FROZEN') {
            throw new ConflictError('Only an area still waiting in a cutover that already started is given up by itself.', { reason: 'ERP_CUTOVER_AREA_NOT_WAITING', area, domainState: row.domainState });
        }
        assertCutoverVersion(cutover, input.expectedVersion);
        await moveAreaInTx(db, ctx, row, { domainState: 'ABANDONED' });
        await moveCutoverInTx(db, ctx, cutover, afterAreaLeft(cutover, area, ctx, now));
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_AREA_ABANDONED', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_cutover_area_abandoned', bookId: book.id, cutoverNo: cutover.cutoverNo, area, abandonCode },
        });
        return { cutover: cutoverHead(await db.erpCutover.findUniqueOrThrow({ where: { id: cutover.id }, select: cutoverSelect })), replayed: false };
    });
}

/** Whether the cutover may be closed now: every area settled, one of them ERP's, and the first month closed in ERP. */
export async function closeRefusalInTx(db: PrismaTx, ctx: RequestContext, cutover: CutoverRow, now: Date): Promise<ConflictError | null> {
    if (cutover.cutoverStatus === 'PLANNED' || cutover.cutoverStatus === 'FROZEN') return new ConflictError('ERP has not started in any area yet.', { reason: 'ERP_CUTOVER_NOT_ACTIVE' });
    if (cutover.cutoverStatus !== 'ACTIVE') return finishedRefusal(cutover);
    if (!mayCloseAreas(cutover.domains.map((d) => d.domainState))) {
        return new ConflictError('An area still waits. Start it or give it up first.', { reason: 'ERP_CUTOVER_AREAS_OPEN', areas: cutover.domains.filter((d) => d.domainState === 'FROZEN').map((d) => d.domain) });
    }
    const periodCode = periodOfDay(dateAsDay(cutover.cutoverDay));
    const locked = await db.erpCloseRun.findFirst({ where: { tenantId: ctx.tenantId, bookId: cutover.bookId, periodCode, closeStatus: 'LOCKED' }, select: { id: true } });
    if (!locked) return new ConflictError('The first month in ERP is not closed yet.', { reason: 'ERP_CUTOVER_MONTH_NOT_CLOSED', periodCode });
    // One count and no kinds: a kind would already say that somebody was ill.
    const { effects, truncated } = await readUnsettledErpEffectsInTx(db, ctx.tenantId, { bookId: cutover.bookId, now });
    return effects.length === 0 && !truncated ? null
        : new ConflictError('Something ERP sent still has no answer. Find out what happened first.', { reason: 'ERP_CUTOVER_EFFECTS_OPEN', count: effects.length });
}

/** The move is over: the first month was closed in ERP. The areas stay with ERP. */
export async function closeErpCutover(ctx: RequestContext, cutoverId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    return runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        if (cutover.cutoverStatus === 'CLOSED' && cutover.endedByUserId === ctx.userId) return { cutover: cutoverHead(cutover), replayed: true };
        const refused = await closeRefusalInTx(db, ctx, cutover, now);
        if (refused) throw refused;
        assertCutoverVersion(cutover, input.expectedVersion);
        await moveCutoverInTx(db, ctx, cutover, { cutoverStatus: 'CLOSED', endedByUserId: ctx.userId as string, endedAt: now, endedCode: ERP_CUTOVER_CLOSED_CODE });
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_CLOSED', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_cutover_closed', bookId: book.id, cutoverNo: cutover.cutoverNo, areas: areasOf(cutover) },
        });
        return { cutover: cutoverHead(await db.erpCutover.findUniqueOrThrow({ where: { id: cutover.id }, select: cutoverSelect })), replayed: false };
    });
}
