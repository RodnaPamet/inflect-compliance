/**
 * CRM's owner export (Inflect Business P12.2a): what a workspace's owner takes
 * away when the organization's right to CRM lapses or ends.
 *
 * Data only, read by the Platform's export registry (`src/lib/modules/exports.ts`)
 * through a seam. The reads are CRM's own usecase, loaded when a page is asked
 * for, so a reader of the registry does not load the database client.
 */
import type { ModuleExporter } from '../export-types';

/** The kinds of `inflect-crm-export/1`, in the order a full export reads them. */
export const CRM_EXPORT_KINDS = ['accounts', 'people', 'account-people', 'leads', 'deals', 'quote-revisions'] as const;
export type CrmExportKind = (typeof CRM_EXPORT_KINDS)[number];

export const CRM_EXPORTER: ModuleExporter = {
    contract: 'inflect-crm-export/1',
    kinds: CRM_EXPORT_KINDS,
    readPage: async (db, scope, kind, cursor, take) => {
        const { readCrmExportPage } = await import('@/app-layer/usecases/crm/owner-export');
        return readCrmExportPage(db, scope, kind, cursor, take);
    },
};
