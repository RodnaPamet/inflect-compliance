/**
 * What a module answers about a person a data subject request names (F4).
 * The hook's interface a module implements, types only; Platform's registry
 * (`data-subject-hooks.ts`) imports each module's declared step through a SEAM.
 *
 * @module app-layer/usecases/data-subject-types
 */
import type { RequestContext } from '../types';
import type { PrismaTx } from '@/lib/db-context';

/** A contact as the register shows it: a name, or nothing the reader may see. */
export interface DataSubjectContact {
    id: string;
    /** Null when the reader may not see the record (a private one, no CRM key). */
    name: string | null;
}

export interface DataSubjectContactHook {
    /**
     * The contact a handler records a request for, read as the handler sees
     * it: null when the workspace has no such record, or the handler may not
     * see it. Refuses when the handler holds no read of the module.
     */
    findContactToRecord(db: PrismaTx, ctx: RequestContext, contactId: string): Promise<DataSubjectContact | null>;
    /** Names for the register's rows, by id, only where the reader may see the record. */
    describeContacts(db: PrismaTx, ctx: RequestContext, contactIds: readonly string[]): Promise<Map<string, DataSubjectContact>>;
}
