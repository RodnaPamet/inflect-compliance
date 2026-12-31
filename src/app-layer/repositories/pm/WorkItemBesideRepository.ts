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
 *
 * An item's details ask for more, in one more statement (`detailsOf`): the names of its project,
 * state, type and labels, its parent and what it counts.
 */
import { Prisma, type WorkflowStateCategory } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { ITEM_VALUES_TAKE, type CustomFieldValueRow } from './CustomFieldRepository';
import { FirmRepository } from './FirmRepository';
import { glanceRound, glanceSql, type GlanceRow, type ReviewGlanceRound } from './ReviewRepository';

/** The labels a list's row carries at most. An item may have more: its details carry them. */
export const ITEM_LABELS_TAKE = 20;

/** The labels an item's details carry at most. What is built on them, a repeat's copy or a whole set written back, loses one that is left out. */
const DETAILS_LABELS_TAKE = 200;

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

/** What an item's details show beside what a list does. */
export interface Details {
    project: { id: string; name: string; keyPrefix: string; archivedAt: Date | null };
    state: { id: string; name: string; category: WorkflowStateCategory };
    type: { id: string; name: string; icon: string | null; color: string | null };
    labels: Array<{ labelId: string; label: { id: string; name: string; color: string | null } }>;
    /** Null for none, and for one that is deleted. */
    parent: { id: string; number: number; title: string; keyPrefix: string } | null;
    /** Its live sub-items, its live comments and its watchers. */
    counts: { subItems: number; comments: number; watchers: number };
}

interface DetailsRow {
    name: string;
    keyPrefix: string;
    archivedAt: Date | null;
    state: Details['state'];
    type: Details['type'];
    labels: Array<Details['labels'][number]['label']> | null;
    parent: Details['parent'];
    subItems: number;
    comments: number;
    watchers: number;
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

    /** What an item's details show beside {@link WorkItemBesideRepository.of}; null once its project is gone. */
    static async detailsOf(db: PrismaTx, ctx: RequestContext, item: { id: string; projectId: string; stateId: string; typeId: string; parentId: string | null }): Promise<Details | null> {
        const t = ctx.tenantId;
        const [row] = await db.$queryRaw<DetailsRow[]>`
            SELECT p."name", p."keyPrefix", p."archivedAt",
                   jsonb_build_object('id', s."id", 'name', s."name", 'category', s."category") AS "state",
                   jsonb_build_object('id', y."id", 'name', y."name", 'icon', y."icon", 'color', y."color") AS "type",
                   (SELECT jsonb_agg(jsonb_build_object('id', b."id", 'name', b."name", 'color', b."color") ORDER BY b."id")
                      FROM (SELECT l."labelId" FROM "pm"."WorkItemLabel" l
                             WHERE l."tenantId" = ${t} AND l."workItemId" = ${item.id}
                             ORDER BY l."labelId" LIMIT ${DETAILS_LABELS_TAKE}) n
                      JOIN "pm"."Label" b ON b."tenantId" = ${t} AND b."id" = n."labelId") AS "labels",
                   (SELECT jsonb_build_object('id', w."id", 'number', w."number", 'title', w."title", 'keyPrefix', q."keyPrefix")
                      FROM "pm"."WorkItem" w JOIN "pm"."Project" q ON q."tenantId" = ${t} AND q."id" = w."projectId"
                     WHERE w."tenantId" = ${t} AND w."id" = ${item.parentId} AND w."deletedAt" IS NULL) AS "parent",
                   (SELECT count(*)::int FROM "pm"."WorkItem" c
                     WHERE c."tenantId" = ${t} AND c."parentId" = ${item.id} AND c."deletedAt" IS NULL) AS "subItems",
                   (SELECT count(*)::int FROM "pm"."PmComment" c
                     WHERE c."tenantId" = ${t} AND c."workItemId" = ${item.id} AND c."deletedAt" IS NULL) AS "comments",
                   (SELECT count(*)::int FROM "pm"."WorkItemWatcher" c
                     WHERE c."tenantId" = ${t} AND c."workItemId" = ${item.id}) AS "watchers"
              FROM "pm"."Project" p
              JOIN "pm"."WorkflowState" s ON s."tenantId" = ${t} AND s."id" = ${item.stateId}
              JOIN "pm"."WorkItemType" y ON y."tenantId" = ${t} AND y."id" = ${item.typeId}
             WHERE p."tenantId" = ${t} AND p."id" = ${item.projectId}`;
        if (!row) return null;
        return {
            project: { id: item.projectId, name: row.name, keyPrefix: row.keyPrefix, archivedAt: row.archivedAt },
            state: row.state,
            type: row.type,
            labels: (row.labels ?? []).map((label) => ({ labelId: label.id, label })),
            parent: row.parent,
            counts: { subItems: row.subItems, comments: row.comments, watchers: row.watchers },
        };
    }
}
