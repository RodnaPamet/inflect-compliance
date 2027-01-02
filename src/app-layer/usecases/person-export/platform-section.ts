/**
 * The Platform's part of a one-person export (F4 step 3): what the Platform,
 * GRC and Audit tables of this workspace hold about the person a data subject
 * request names, read as its manifest says
 * (`src/lib/dsar-person-export/platform-manifest.ts`).
 *
 * Each workspace is the controller of its own records, so the export answers
 * for the workspace that recorded the request and no other: a person who
 * belongs to several asks each. Of the tables held across workspaces, only the
 * person's own account row is read.
 *
 * It reads and writes nothing else: preparing, sealing and releasing the
 * export is a later step. The caller is a person holding
 * `admin.compliance_dsar_manage`, never a key or an agent.
 *
 * @module app-layer/usecases/person-export/platform-section
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { collectPersonSection, type CollectedSection, type PersonIds } from '@/lib/dsar-person-export/collect';
import { PLATFORM_PERSON_EXPORT_MANIFEST } from '@/lib/dsar-person-export/platform-manifest';

/** A read of every table can take longer than a request's transaction allows. */
const SECTION_TX_TIMEOUT_MS = 60_000;

/** The person a request names, by kind, or nothing this workspace may read. */
export async function personIdsOfRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<PersonIds> {
    const request = await db.dataSubjectRequest.findFirst({
        where: {
            id: requestId,
            OR: [
                { recordedInTenantId: ctx.tenantId },
                { user: { tenantMemberships: { some: { tenantId: ctx.tenantId, status: 'ACTIVE', acceptedAt: { not: null } } } } },
            ],
        },
        select: { subjectKind: true, userId: true, employeeId: true, crmPersonId: true },
    });
    if (!request) throw notFound('Data-subject request not found.');
    switch (request.subjectKind) {
        case 'ACCOUNT':
            return request.userId ? { ACCOUNT: request.userId } : {};
        case 'EMPLOYEE':
            return request.employeeId ? { EMPLOYEE: request.employeeId } : {};
        case 'CRM_CONTACT':
            return request.crmPersonId ? { CRM_CONTACT: request.crmPersonId } : {};
    }
}

export async function readPlatformPersonSection(ctx: RequestContext, requestId: string): Promise<CollectedSection> {
    assertActingAsPerson(ctx, 'Exporting what is held about a person');
    if (!ctx.appPermissions?.admin?.compliance_dsar_manage) {
        throw forbidden('Not permitted to manage the data-subject-request register.');
    }
    return runInTenantContext(
        ctx,
        async (db) => {
            const person = await personIdsOfRequest(db, ctx, requestId);
            if (Object.keys(person).length === 0) throw notFound('The person this request names is no longer held.');
            return collectPersonSection(db, PLATFORM_PERSON_EXPORT_MANIFEST, person, {
                tenantId: ctx.tenantId,
                crossWorkspaceModels: ['User'],
            });
        },
        { timeout: SECTION_TX_TIMEOUT_MS },
    );
}
