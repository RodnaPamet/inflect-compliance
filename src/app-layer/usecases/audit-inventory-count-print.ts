/**
 * THE PRINTED COUNT SHEET (Infleqt Audit 7b): what an auditor takes to the store
 * where a phone is of no use, and has signed there. Blind, as the screen is. It
 * can be printed of a completed audit too: it changes nothing.
 *
 * Fieldwork. Audit edition only.
 */
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, badRequest } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { canonicalText } from '@/lib/audit-datasets/kinds';
import { MEMO_ANSWERS, readMemo } from '@/lib/audit-inventory/count';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { renderCountSheets } from '@/lib/pdf/inventory-count-sheet';
import type { ReportWording } from '@/lib/pdf/wording';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { logEvent } from '../events/audit';
import type { InventoryPrintQuery } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';
import { getInventoryCountSheet } from './audit-inventory-counting';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export async function printInventoryCount(ctx: RequestContext, countId: string, query: InventoryPrintQuery, wording: ReportWording): Promise<{ pdf: Buffer; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { count, audit, places, placeRecords, lines } = await getInventoryCountSheet(ctx, countId);
    const asked = query.place === undefined ? null : canonicalText(query.place);
    if (asked !== null && asked !== '' && !places.includes(asked)) throw badRequest('Neither the list nor this count has this place.', { reason: 'PLACE_NOT_IN_LIST' });
    // Without a place asked for, those with something to count; a count without lines has a sheet for each place it named.
    const toCount = lines.filter(({ state }) => state !== 'WITHDRAWN');
    const withLines = places.filter((place) => toCount.some((line) => line.place === place));
    const chosen = asked !== null ? [asked] : withLines.length > 0 ? withLines : places.length > 0 ? places : [''];
    const recordOf = new Map(placeRecords.map((record) => [record.place, record]));

    const memo = await workspaceTranslator(wording.locale, 'auditInventoryCount.memo');
    const { client, firm } = await runInTenantContext(ctx, async (db) => {
        const tenant = await db.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { name: true, organization: { select: { name: true } } } });
        await logEvent(db, ctx, {
            action: 'INVENTORY_EXPORTED',
            entityType: 'AuditInventoryCount',
            entityId: count.id,
            detailsJson: { category: 'custom', event: 'inventory_exported', auditId: audit.id, what: 'COUNT_SHEET', number: count.number, sheets: chosen.length, empty: query.empty !== undefined },
        });
        return { client: tenant.name, firm: tenant.organization?.name ?? null };
    });
    const pdf = await renderCountSheets(
        {
            client,
            firm,
            memoTitle: memo('title'),
            audit: audit.title,
            number: count.number,
            label: count.label,
            day: { countedOn: count.countedOn, countMoment: count.countMoment },
            drawsFromList: count.drawsFromList,
            printedAt: new Date(),
            sheets: chosen.map((place) => {
                const record = recordOf.get(place);
                return {
                    place,
                    lines: query.empty ? [] : toCount.filter((line) => line.place === place),
                    lastReceiptNo: record?.lastReceiptNo ?? null,
                    lastIssueNo: record?.lastIssueNo ?? null,
                    countedByNames: record?.countedByNames ?? null,
                    attendedByNames: record?.attendedByNames ?? null,
                    memo: ((query.empty ? undefined : record?.memo) ?? readMemo(null)).map(({ question, answer, note }) => ({ question: memo(`question.${question}`), answers: MEMO_ANSWERS.map((one) => ({ text: memo(`answer.${one}`), chosen: answer === one })), note })),
                    day: record?.dayCorrected ?? null,
                };
            }),
        },
        wording,
    );
    return { pdf, fileName: `count-sheet-${count.number}.pdf` };
}
