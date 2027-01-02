/**
 * CRM's part of the data subject register (F4 step 1): the contact a request
 * names. Reached only through Platform's registry
 * (`usecases/data-subject-hooks.ts`), through CRM's declared entry point
 * `src/lib/modules/crm/data-subjects.ts`.
 *
 * Recording a request reads the contact as the handler sees it, so a handler
 * records a request only for a contact they may open; the export (a later
 * step) reads every record. The register shows a name only to a reader who
 * may see the record, and "a CRM contact" to anybody else.
 *
 * @module app-layer/usecases/crm/data-subjects
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { DataSubjectContact, DataSubjectContactHook } from '../data-subject-types';
import { assertCrm, holdsCrmKey, visiblePersonWhere } from './policy';

async function findContactToRecord(db: PrismaTx, ctx: RequestContext, contactId: string): Promise<DataSubjectContact | null> {
    await assertCrm(ctx, 'view', 'CrmPerson', contactId);
    const person = await db.crmPerson.findFirst({
        where: { id: contactId, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
        select: { id: true, fullName: true },
    });
    return person ? { id: person.id, name: person.fullName } : null;
}

async function describeContacts(db: PrismaTx, ctx: RequestContext, contactIds: readonly string[]): Promise<Map<string, DataSubjectContact>> {
    const out = new Map<string, DataSubjectContact>();
    for (const id of contactIds) out.set(id, { id, name: null });
    // `crm.view` is off wherever the workspace does not hold CRM (`withHeldModules`).
    if (contactIds.length === 0 || !holdsCrmKey(ctx, 'view')) return out;
    const people = await db.crmPerson.findMany({
        where: { id: { in: [...contactIds] }, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
        select: { id: true, fullName: true },
        take: contactIds.length,
    });
    for (const p of people) out.set(p.id, { id: p.id, name: p.fullName });
    return out;
}

export const crmDataSubjects: DataSubjectContactHook = { findContactToRecord, describeContacts };
