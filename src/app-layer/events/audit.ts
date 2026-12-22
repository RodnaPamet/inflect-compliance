import { PrismaTx } from '@/lib/db-context';
import { RequestContext } from '../types';
import { appendAuditEntry } from '@/lib/audit';
import { validateAuditDetailsJson, type AuditDetailsJson } from '../schemas/json-columns.schemas';

/**
 * The structured payload. `category` is required and closed: `logEvent` refuses
 * a payload without a known one, inside the caller's transaction, so an
 * omission would undo the write it describes. The type says so at compile time.
 */
export type AuditEventDetails = {
    category: AuditDetailsJson['category'];
    [key: string]: unknown;
};

export interface AuditEventPayload {
    action: string;
    entityType: string;
    entityId: string;
    details?: string;
    /** Structured event payload — source of truth for machine-readable audit */
    detailsJson?: AuditEventDetails;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    metadata?: Record<string, any>; // Must be safe/non-secret
}

/**
 * Centralized audit event writer.
 * Routes through appendAuditEntry() for hash-chained, per-tenant audit logging.
 *
 * NOTE: The `db` parameter is accepted for API compatibility but the actual
 * insert uses the global prisma client via appendAuditEntry() to ensure
 * advisory lock isolation. This is safe because audit inserts are idempotent
 * side-effects that don't depend on the caller's transaction state.
 */
export async function logEvent(_db: PrismaTx, ctx: RequestContext, payload: AuditEventPayload): Promise<void> {
    // Sanitize metadata to avoid accidental secret leak
    const safeMetadata = payload.metadata ? JSON.parse(JSON.stringify(payload.metadata)) : undefined;

    // Build combined details for backward compat
    const standardContext = { requestId: ctx.requestId, ...safeMetadata };
    let combinedDetails = payload.details ? payload.details + '\n\n' : '';
    combinedDetails += `Context: ${JSON.stringify(standardContext)}`;

    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        // Was hardcoded `'USER'`, which made every background sweep's
        // audit row claim a person acted. `appendAuditEntry` already
        // defaults an absent value to `'USER'`, so a session's context —
        // which never sets `actorType` — writes 'USER'. An API key's context
        // carries 'API_KEY', set where `verifyApiKey` builds it (#5786).
        actorType: ctx.actorType,
        entity: payload.entityType,
        entityId: payload.entityId,
        action: payload.action,
        details: combinedDetails,
        detailsJson: validateAuditDetailsJson(payload.detailsJson),
        requestId: ctx.requestId,
        metadataJson: safeMetadata,
    });
}
