/**
 * ERP's owner export (#6956): what a workspace's owner takes away when the organization's
 * right to ERP lapses or ends, contract `inflect-erp-export/2`.
 *
 * Data only, read by the Platform's export registry (`src/lib/modules/exports.ts`) through a
 * seam. The reads are ERP's own usecase, loaded when a page is asked for, so a reader of the
 * registry does not load the database client.
 *
 * ERP keeps some seventy sorts of record. A kind is an area of them, and each row names its
 * sort (`record`), so an owner chooses among areas a page of ERP shows and not among tables.
 * `documents` holds the records that have files: a supplier's bill, and a stock export for an auditor.
 * What a sort holds is in `src/lib/erp/export/shapes.ts`, and every model and column that is
 * in none of them is in `src/lib/erp/export/left-out.ts` with the reason why.
 */
import type { RestrictedPermissionKey } from '@/lib/permissions';

import type { ModuleExporter } from '../export-types';

/** The kinds of `inflect-erp-export/2`, in the order a full export reads them. */
export const ERP_EXPORT_KINDS = [
    'members',
    'parties-and-items',
    'books',
    'sales',
    'purchasing',
    'documents',
    'stock',
    'stock-value',
    'assets',
    'tax',
    'filings',
    'closing',
    'cutover',
    'bank',
    'payments',
    'payroll-payments',
    'employment',
    'absence',
    'payroll',
    'payslips',
    'declarations',
    'sick-pay',
    'salary-accounts',
] as const;
export type ErpExportKind = (typeof ERP_EXPORT_KINDS)[number];

/**
 * The kinds that hold what no role shows, the Owner's included (U20): each asks whoever
 * exports for every key that a page of ERP would ask for any of its columns. So a kind is
 * handed out whole or not at all, and no row of it has holes. An entry of the books that says
 * what people earn is in `payroll`, and so is the monthly SAF-T file, which holds every entry.
 */
export const ERP_EXPORT_NEEDS = {
    bank: ['erp.bank_view'],
    payments: ['erp.treasury_view'],
    'payroll-payments': ['erp.treasury_view', 'erp.payroll_view'],
    employment: ['erp.payroll_view'],
    absence: ['erp.payroll_view', 'erp.medical_view'],
    payroll: ['erp.payroll_view'],
    payslips: ['erp.payroll_view', 'erp.medical_view'],
    declarations: ['erp.payroll_view'],
    'sick-pay': ['erp.payroll_view', 'erp.medical_view', 'erp.bank_view'],
    'salary-accounts': ['erp.payroll_view', 'erp.bank_view'],
} as const satisfies Partial<Record<ErpExportKind, readonly RestrictedPermissionKey[]>>;

export const ERP_EXPORTER: ModuleExporter = {
    contract: 'inflect-erp-export/2',
    kinds: ERP_EXPORT_KINDS,
    needs: ERP_EXPORT_NEEDS,
    readPage: async (db, scope, kind, cursor, take) => {
        const { readErpExportPage } = await import('@/app-layer/usecases/erp/owner-export');
        return readErpExportPage(db, scope, kind, cursor, take);
    },
    files: {
        kind: 'documents' satisfies ErpExportKind,
        isOpen: async () => true,
        find: async (db, scope, fileId) => {
            const { findErpExportFile } = await import('@/app-layer/usecases/erp/owner-export');
            return findErpExportFile(db, scope, fileId);
        },
    },
};
