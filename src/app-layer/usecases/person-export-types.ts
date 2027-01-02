/**
 * What a module answers for a one-person export (F4): its part of the export,
 * read in a read-only transaction that holds the module. The hook's interface
 * a module implements, types only; Platform's registry
 * (`person-export-hooks.ts`) imports each module's declared exporter through a
 * SEAM.
 *
 * @module app-layer/usecases/person-export-types
 */
import type { PrismaTx } from '@/lib/db-context';
import type { CollectedSection, PersonIds } from '@/lib/dsar-person-export/collect';

/**
 * What another module's part found that this one reads through: the CRM
 * accounts the contact belongs to, by which ERP finds an individual customer.
 * Passed by Platform; a module never reads another's tables.
 */
export interface RelatedRecords {
    crmAccountIds?: readonly string[];
}

export interface ModulePersonExporter {
    /** Read what the module holds about the person, in the workspace `tenantId`. */
    read(db: PrismaTx, tenantId: string, person: PersonIds, related: RelatedRecords): Promise<CollectedSection>;
}
