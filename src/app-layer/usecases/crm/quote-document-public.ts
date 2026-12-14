/**
 * CRM quote customer links, the public side (Inflect Business P06.3a): the
 * customer opens `/api/crm-quote-document/<token>` and receives the stored
 * offer the link names.
 *
 * THE WORKSPACE IS THIS MODULE'S OUTPUT. The caller is nobody: no session, no
 * key, no workspace. The token's SHA-256 is the only thing that names the
 * link, read by its unique key with the global client (a few columns, never
 * a caller-shaped filter). Everything afterwards runs inside the link's
 * workspace:
 *
 *   - the link must be unrevoked and unexpired, and the workspace not deleted
 *     and holding CRM now;
 *   - the link's CREATOR must still be an ACTIVE member who may read CRM, and
 *     the revision is read AS THEM, under the deal's visibility, so removing
 *     the creator, taking their CRM read, or making the account private to
 *     somebody else ends every link they made;
 *   - the revision must still be an offer that stands (approved or presented,
 *     not past its last day, not replaced) or the accepted one;
 *   - the stored bytes must check out against the document and file record.
 *
 * Every refusal is the same 404, so a token tells its holder nothing about
 * why. An open is counted on the link (a conditional update that the
 * database refuses on a revoked or expired link) and audited by the system
 * principal `system:crm-quote-document`, never as the creator.
 */
import type { CrmQuoteDocumentLocale } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import { buildSystemContext, resolveMemberContext } from '@/app-layer/context-system';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { notFound } from '@/lib/errors/types';
import { readHeldModules } from '@/lib/server/module-grants.server';
import { holdsCrmKey } from './policy';
import { readRevision, viewOf } from './quote-decisions';
import {
    CRM_QUOTE_LINK_TOKEN,
    LINKABLE_REVISION_STATUSES,
    loadStoredDocumentBytes,
    quoteDocumentFileName,
    sha256Hex,
} from './quote-documents';
import { utcToday } from './quote-values';

export const CRM_QUOTE_DOCUMENT_PRINCIPAL = 'system:crm-quote-document';

export interface PublicQuoteDocument {
    bytes: Buffer;
    fileName: string;
}

function linkNotFound() {
    return notFound('This link does not open a document.', { reason: 'CRM_QUOTE_LINK_NOT_FOUND' });
}

/** Open a customer link. Every refusal is the same 404. */
export async function openCrmQuoteDocumentLink(token: string): Promise<PublicQuoteDocument> {
    if (typeof token !== 'string' || !CRM_QUOTE_LINK_TOKEN.test(token)) throw linkNotFound();
    const link = await prisma.crmQuoteDocumentLink.findUnique({
        where: { tokenHash: sha256Hex(token) },
        select: {
            id: true,
            tenantId: true,
            revisionId: true,
            documentId: true,
            createdByUserId: true,
            expiresAt: true,
            revokedAt: true,
            tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true } },
        },
    });
    const now = new Date();
    if (!link || link.revokedAt || link.expiresAt.getTime() <= now.getTime() || link.tenant.deletedAt) throw linkNotFound();
    const heldModules = await readHeldModules(link.tenant);
    if (!heldModules.includes('CRM')) throw linkNotFound();

    // The creator's own reach decides what the link may still open.
    const creator = await resolveMemberContext({ tenantId: link.tenantId, userId: link.createdByUserId, job: 'crm-quote-document' });
    if (!creator || !holdsCrmKey(creator, 'view')) throw linkNotFound();

    const opened = await runInTenantContext(creator, async (db) => {
        const row = await readRevision(db, creator, link.revisionId).catch(() => null);
        if (!row) return null;
        const view = viewOf(creator, row, utcToday());
        if (!LINKABLE_REVISION_STATUSES.has(view.effectiveStatus)) return null;
        if (view.effectiveStatus !== 'ACCEPTED' && row.revisionNumber !== row.quote.latestRevision) return null;
        const document = await db.crmQuoteDocument.findFirst({
            where: { id: link.documentId, tenantId: link.tenantId, revisionId: row.id, contentHash: row.contentHash },
            select: {
                id: true,
                locale: true,
                contentHash: true,
                sha256: true,
                sizeBytes: true,
                fileRecord: { select: { pathKey: true, sha256: true, storageProvider: true, scanStatus: true } },
            },
        });
        if (!document) return null;
        return { row, document };
    });
    if (!opened) throw linkNotFound();

    let bytes: Buffer;
    try {
        bytes = await loadStoredDocumentBytes(opened.document);
    } catch {
        throw linkNotFound();
    }

    const system: RequestContext = {
        ...buildSystemContext({
            tenantId: link.tenantId,
            tenantSlug: link.tenant.slug,
            job: 'crm-quote-document',
            principal: CRM_QUOTE_DOCUMENT_PRINCIPAL,
            heldModules,
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
        }),
        actorType: 'SYSTEM',
    };
    const counted = await runInTenantContext(system, async (db) => {
        const moved = await db.crmQuoteDocumentLink.updateMany({
            where: { id: link.id, tenantId: link.tenantId, revokedAt: null, expiresAt: { gt: now } },
            data: { openCount: { increment: 1 }, lastOpenedAt: now },
        });
        if (moved.count !== 1) return false;
        await logEvent(db, system, {
            action: 'CRM_QUOTE_DOCUMENT_OPENED',
            entityType: 'CrmQuoteDocumentLink',
            entityId: link.id,
            details: 'Quote customer link opened',
            detailsJson: {
                category: 'custom',
                event: 'crm_quote_document_opened',
                revisionId: link.revisionId,
                documentId: link.documentId,
            },
        });
        return true;
    });
    if (!counted) throw linkNotFound();

    const locale = (opened.document.locale as CrmQuoteDocumentLocale) === 'BG' ? 'bg' : 'en';
    return {
        bytes,
        fileName: quoteDocumentFileName(opened.row.quote.quoteNumber, opened.row.revisionNumber, locale, false),
    };
}
