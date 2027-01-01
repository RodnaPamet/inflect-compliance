/**
 * ERP's owner export (Inflect Business P27): what a workspace's owner takes
 * away when the organization's right to ERP lapses or ends, or when the books
 * move elsewhere.
 *
 * Data only, read by the Platform's export registry (`src/lib/modules/exports.ts`)
 * through a seam. The reads are ERP's own usecase, loaded when a page is asked
 * for, so a reader of the registry does not load the database client.
 */
import type { ModuleExporter } from '../export-types';

/** The kinds of `inflect-erp-export/1`, in the order a full export reads them. */
export const ERP_EXPORT_KINDS = [
    'customers', 'suppliers', 'catalog-items', 'journals', 'journal-lines', 'sales-documents', 'supplier-bills', 'open-items', 'stock-movements',
] as const;
export type ErpExportKind = (typeof ERP_EXPORT_KINDS)[number];

export const ERP_EXPORTER: ModuleExporter = {
    contract: 'inflect-erp-export/1',
    kinds: ERP_EXPORT_KINDS,
    readPage: async (db, scope, kind, cursor, take) => {
        const { readErpExportPage } = await import('@/app-layer/usecases/erp/owner-export');
        return readErpExportPage(db, scope, kind, cursor, take);
    },
};
