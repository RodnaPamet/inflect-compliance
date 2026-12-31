/**
 * What a list shows of a work item beside its own columns, for a page of items in ONE
 * statement (load, H8): the project's key, the labels, the repeat, the custom-field values,
 * where the review stands, the live session of its agent and the number of its files.
 *
 * Read relation by relation this was eight statements a list, and a board asks for a list a
 * column. Each part is looked up item by item in the index that holds the item, never by
 * `= ANY`, which the planner may answer with a whole table (`ReviewRepository.glanceOf`). The
 * parts are the ones the relations read, in the same order and to the same number
 * (`tests/integration/pm-work-item-rows.test.ts` compares the two).
 *
 * A firm's name is sealed, so it comes through the client, and only for a page that names one.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { ITEM_VALUES_TAKE, type CustomFieldValueRow } from './CustomFieldRepository';
import { FirmRepository } from './FirmRepository';
import { glanceRound, glanceSql, type GlanceRow, type ReviewGlanceRound } from './ReviewRepository';

/** The labels a list's row carries at most: the most an item may have. */
export const ITEM_LABELS_TAKE = 20;

/** The columns this needs of a row. */
interface Item {
    id: string;
    projectId: string;
    delegateAgentId: string | null;
    waitingOnFirmId: string | null;
}

/** A value as JSON carries it: the number as text, so that none of its digits is lost, and the date as its day. */
type ValueInJson = Omit<CustomFieldValueRow, 'numberValue' | 'dateValue'> & { numberValue: string | null; dateValue: string | null };

interface BesideRow {
    id: string;
    keyPrefix: string;
    repeatId: string | null;
    labelIds: string[];
    fieldValues: ValueInJson[] | null;
    rounds: GlanceRow[] | null;
    agentStatus: LiveDelegateStatus | null;
    files: number;
}

export interface Beside {
    project: { keyPrefix: string };
    labels: Array<{ labelId: string }>;
    repeat: { id: string } | null;
    waitingOnFirm: { id: string; firmName: string } | null;
    customFieldValues?: CustomFieldValueRow[];
    reviewRounds: readonly ReviewGlanceRound[];
    /** The status of its agent's live session, and the live files of its own (0 while `PM_FILES` is closed). */
    glance: { agentStatus: LiveDelegateStatus | null; files: number };
}

const valueOf = (v: ValueInJson): CustomFieldValueRow => ({
    ...v,
    numberValue: v.numberValue === null ? null : new Prisma.Decimal(v.numberValue),
    dateValue: v.dateValue === null ? null : new Date(v.dateValue),
});

export class WorkItemBesideRepository {
    /** `rows` with what a list shows beside their columns; the custom-field values only when `values` asks for them. */
    static async of<T extends Item>(db: PrismaTx, ctx: RequestContext, rows: readonly T[], ask: { values: boolean }): Promise<Array<Omit<T, 'waitingOnFirmId'> & Beside>> {
        if (rows.length === 0) return [];
        const t = ctx.tenantId;
        const ids = rows.map((r) => r.id);
        // The live statuses stand here word for word as in "DelegateSession_live_item", which holds one row an item: given as
        // values they would read every session the item ever had.
        const found = await db.$queryRaw<BesideRow[]>`
            SELECT i."id", p."keyPrefix",
                   (SELECT r."id" FROM "pm"."WorkItemRecurrence" r WHERE r."tenantId" = ${t} AND r."sourceWorkItemId" = i."id") AS "repeatId",
                   ARRAY(SELECT l."labelId" FROM "pm"."WorkItemLabel" l
                          WHERE l."tenantId" = ${t} AND l."workItemId" = i."id"
                          ORDER BY l."labelId" LIMIT ${ITEM_LABELS_TAKE}) AS "labelIds",
                   CASE WHEN ${ask.values}
                        THEN (SELECT jsonb_agg(jsonb_build_object(
                                       'fieldId', c."fieldId", 'fieldType', c."fieldType", 'textValue', c."textValue", 'numberValue', c."numberValue"::text,
                                       'dateValue', c."dateValue", 'boolValue', c."boolValue", 'optionId', c."optionId", 'userId', c."userId") ORDER BY c."id")
                                FROM (SELECT v.* FROM "pm"."CustomFieldValue" v
                                       WHERE v."tenantId" = ${t} AND v."workItemId" = i."id"
                                       ORDER BY v."id" LIMIT ${ITEM_VALUES_TAKE}) c) END AS "fieldValues",
                   g."rounds",
                   CASE WHEN i."delegated"
                        THEN (SELECT s."status"::text FROM "pm"."DelegateSession" s
                               WHERE s."tenantId" = ${t} AND s."workItemId" = i."id" AND s."status" IN ('PENDING', 'ACTIVE', 'AWAITING_INPUT')
                               LIMIT 1) END AS "agentStatus",
                   CASE WHEN ${isPmFilesOpen()}
                        THEN (SELECT count(*)::int FROM "pm"."Attachment" a
                               WHERE a."tenantId" = ${t} AND a."workItemId" = i."id" AND a."parent" = 'WORK_ITEM' AND a."deletedAt" IS NULL)
                        ELSE 0 END AS "files"
              FROM unnest(${ids}::text[], ${rows.map((r) => r.projectId)}::text[], ${rows.map((r) => r.delegateAgentId !== null)}::boolean[]) AS i("id", "projectId", "delegated")
              JOIN "pm"."Project" p ON p."tenantId" = ${t} AND p."id" = i."projectId"
              LEFT JOIN (SELECT n."workItemId", jsonb_agg(to_jsonb(n) ORDER BY n."number" DESC) AS "rounds"
                           FROM (${glanceSql(t, ids)}) n
                          GROUP BY n."workItemId") g ON g."workItemId" = i."id"`;
        const besides = new Map(found.map((b) => [b.id, b]));
        const firmIds = rows.flatMap((r) => (r.waitingOnFirmId === null ? [] : [r.waitingOnFirmId]));
        const firmNames = await FirmRepository.namesOf(db, ctx, firmIds);
        return rows.flatMap(({ waitingOnFirmId, ...row }) => {
            const beside = besides.get(row.id);
            // The project went between the two statements: the item went with it.
            if (!beside) return [];
            const firmName = waitingOnFirmId === null ? undefined : firmNames.get(waitingOnFirmId);
            return [{
                ...row,
                project: { keyPrefix: beside.keyPrefix },
                labels: beside.labelIds.map((labelId) => ({ labelId })),
                repeat: beside.repeatId === null ? null : { id: beside.repeatId },
                waitingOnFirm: waitingOnFirmId !== null && firmName !== undefined ? { id: waitingOnFirmId, firmName } : null,
                ...(ask.values ? { customFieldValues: (beside.fieldValues ?? []).map(valueOf) } : {}),
                reviewRounds: (beside.rounds ?? []).map(glanceRound),
                glance: { agentStatus: beside.agentStatus, files: beside.files },
            }];
        });
    }
}
