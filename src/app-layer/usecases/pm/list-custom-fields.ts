/**
 * The PM work-item list's custom-field conditions and sort (Islestone module
 * A5b; Islestone's `resolveListCustomFields` in `usecases/custom-field.ts`,
 * same licensor). A file of its own so the list usecase does not import the
 * field usecases, which import it.
 */
import type { CustomFieldType } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { parseCustomFieldCondition, type CustomFieldCondition } from '@/app-layer/domain/pm/custom-field';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { CUSTOM_FIELD_LIMITS, CUSTOM_FIELD_TYPE_SPECS } from '@/lib/pm/work-items/custom-fields';

export interface ResolvedListCustomFields {
    conditions: Array<{ field: { id: string; type: CustomFieldType }; condition: CustomFieldCondition }>;
    sortField: { id: string; type: CustomFieldType } | null;
}

/**
 * Resolve the list query's `cf.<fieldId>` conditions and a `cf:<fieldId>`
 * sort against the fields themselves: an unknown field is a 400 (never
 * "matches nothing"), an operator the type does not take is a 400, and a
 * field that cannot be sorted is a 400. Archived fields still filter (a saved
 * view keeps working); they are not offered in the views.
 */
export async function resolveListCustomFields(
    db: PrismaTx,
    ctx: RequestContext,
    raw: Readonly<Record<string, string>>,
    sortFieldId: string | null,
): Promise<ResolvedListCustomFields> {
    if (Object.keys(raw).length > CUSTOM_FIELD_LIMITS.conditionsPerQuery) {
        throw badRequest(`At most ${CUSTOM_FIELD_LIMITS.conditionsPerQuery} field filters in one query.`, { reason: 'TOO_MANY_FIELD_FILTERS' });
    }
    const ids = [...new Set([...Object.keys(raw), ...(sortFieldId ? [sortFieldId] : [])])];
    if (ids.length === 0) return { conditions: [], sortField: null };
    const fields = new Map((await CustomFieldRepository.getFields(db, ctx, ids)).map((f) => [f.id, f]));
    const conditions = Object.entries(raw).map(([fieldId, value]) => {
        const field = fields.get(fieldId);
        if (!field) throw badRequest(`Unknown field ${fieldId}.`, { reason: 'UNKNOWN_FIELD' });
        return { field: { id: field.id, type: field.type }, condition: parseCustomFieldCondition(field.type, value, ctx.userId) };
    });
    let sortField: { id: string; type: CustomFieldType } | null = null;
    if (sortFieldId) {
        const field = fields.get(sortFieldId);
        if (!field) throw badRequest(`Unknown field ${sortFieldId}.`, { reason: 'UNKNOWN_FIELD' });
        if (!CUSTOM_FIELD_TYPE_SPECS[field.type].sortable) throw badRequest(`A ${field.type} field cannot be sorted.`, { reason: 'FIELD_NOT_SORTABLE' });
        sortField = { id: field.id, type: field.type };
    }
    return { conditions, sortField };
}
