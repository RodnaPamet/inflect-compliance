/**
 * The opening balances and the open items of a migration pack, as one OPENING
 * journal (Inflect Business P27.1).
 *
 * The three kinds are loaded together, because a receivable or payable account
 * enters as its open items. The journal is a draft that a second person posts,
 * so the rows are LOADED only then (`migration-refresh.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { amountsAsText, isOpeningKind, openedByAccount, type MigrationKind, type MigrationManifest } from '@/lib/erp/cutover/migration';
import { canonicalJson } from '@/lib/canonical-json';
import { minorAsText } from '@/lib/erp/ledger';
import { importErpOpening } from '../../journals';
import { lockTaxBook } from '../../tax-support';
import {
    PACK_TX, WAITS_FOR_APPROVAL, heldFor, markRowsInTx, movePart, packStatusRefusal, planOpeningInTx, readPack, readPackRows, readParts, readTargets, settingsOf,
} from '../migration-support';

/** The kinds the plan is worked out from: the opening itself, and what must agree with it to the cent. */
const PLAN_KINDS: readonly MigrationKind[] = ['OPENING_BALANCES', 'OPEN_RECEIVABLES', 'OPEN_PAYABLES', 'STOCK_LAYERS', 'ASSETS', 'BANK_CUTOFFS'];

const notProven = (details: Record<string, unknown>) => new ConflictError(
    'The opening no longer comes to what was signed. An account or an asset class changed since.', { reason: 'ERP_MIGRATION_NOT_PROVEN', ...details },
);

export async function loadOpening(ctx: RequestContext, packId: string): Promise<void> {
    const planned = await runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus !== 'SIGNED') throw packStatusRefusal(pack, 'SIGNED');
        const parts = await readParts(db, ctx, packId);
        const mine = parts.filter((p) => isOpeningKind(p.rowKind as MigrationKind));
        const journalId = mine.find((p) => p.targetId)?.targetId ?? null;
        const journal = journalId ? await db.erpJournal.findFirst({ where: { id: journalId, tenantId: ctx.tenantId }, select: { status: true } }) : null;
        if (journal && journal.status !== 'DISCARDED') return null;
        const rows = await readPackRows(db, ctx, parts.filter((p) => PLAN_KINDS.includes(p.rowKind as MigrationKind)));
        const { plan } = await planOpeningInTx(db, ctx, pack, rows, settingsOf(pack));
        const signed = pack.manifestJson as unknown as MigrationManifest;
        if (plan.findings.length > 0) throw notProven({ findings: plan.findings.slice(0, 100) });
        if (canonicalJson(amountsAsText(openedByAccount(plan))) !== canonicalJson(signed.opening)) throw notProven({});
        const [customers, suppliers] = await Promise.all([
            readTargets(db, ctx, pack.bookId, 'CUSTOMERS', (rows.OPEN_RECEIVABLES ?? []).map((r) => r.content.partySourceId)),
            readTargets(db, ctx, pack.bookId, 'SUPPLIERS', (rows.OPEN_PAYABLES ?? []).map((r) => r.content.partySourceId)),
        ]);
        const lost = [
            ...(rows.OPEN_RECEIVABLES ?? []).filter((r) => !customers.has(r.content.partySourceId)),
            ...(rows.OPEN_PAYABLES ?? []).filter((r) => !suppliers.has(r.content.partySourceId)),
        ];
        return { pack, plan, customers, suppliers, lost, rows };
    }, PACK_TX);
    if (planned === null) return;
    const { pack, plan, customers, suppliers, lost, rows } = planned;
    const items = [...(rows.OPEN_RECEIVABLES ?? []), ...(rows.OPEN_PAYABLES ?? [])];

    if (lost.length > 0) {
        await runInTenantContext(ctx, async (db) => {
            await lockTaxBook(db, pack.bookId);
            for (const part of (await readParts(db, ctx, packId)).filter((p) => isOpeningKind(p.rowKind as MigrationKind))) {
                const held = lost.filter((r) => r.partId === part.id);
                if (held.length === 0) continue;
                await markRowsInTx(db, ctx, part.id, held.map((r) => heldFor(r, 'ERP_MIGRATION_PARTY_NOT_LOADED')));
                if (part.partStatus === 'STAGED') await movePart(db, ctx, part, { partStatus: 'LOADING' });
            }
        }, PACK_TX);
        return;
    }

    const memo = `Migration pack ${pack.packNo}`;
    const view = await importErpOpening(ctx, pack.bookId, {
        entryDate: dateAsDay(pack.cutoverDay), memo,
        lines: plan.lines.map((l) => ({
            accountCode: l.accountCode, side: l.side, amount: minorAsText(l.amountMinor),
            ...(l.balance?.costCenter ? { costCenter: l.balance.costCenter } : {}), ...(l.balance?.project ? { project: l.balance.project } : {}),
            ...(l.balance?.department ? { department: l.balance.department } : {}),
            ...(l.item && l.rowKind === 'OPEN_RECEIVABLES' ? { customerId: customers.get(l.item.partySourceId) } : {}),
            ...(l.item && l.rowKind === 'OPEN_PAYABLES' ? { supplierId: suppliers.get(l.item.partySourceId) } : {}),
            ...(l.item ? { documentRef: l.item.documentRef } : {}),
            ...(l.rowKind === null ? { memo: 'Cents from converting line by line' } : {}),
        })),
        controlTotals: Object.fromEntries([...plan.controlMinor].map(([code, minor]) => [code, minorAsText(minor)])),
    });
    await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, pack.bookId);
        if ((await readPack(db, ctx, packId)).packStatus !== 'SIGNED') return;
        for (const part of (await readParts(db, ctx, packId)).filter((p) => isOpeningKind(p.rowKind as MigrationKind))) {
            if (part.partStatus !== 'STAGED' && part.partStatus !== 'LOADING') continue;
            if (part.targetId !== view.id) await movePart(db, ctx, part, { partStatus: 'LOADING', targetId: view.id });
            await markRowsInTx(db, ctx, part.id, items.filter((r) => r.partId === part.id && r.rowStatus === 'HELD').map((r) => heldFor(r, WAITS_FOR_APPROVAL)));
        }
    }, PACK_TX);
}
