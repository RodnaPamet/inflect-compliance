/**
 * ERP's part of a one-person export (F4 step 5), reached only through
 * Platform's registry (`usecases/person-export/hooks.ts`) and ERP's declared
 * entry point `src/lib/modules/erp/person-export.ts`.
 *
 * It reads ERP's manifest (`src/lib/modules/erp/person-export-manifest.ts`):
 * the person's employment records, and through each employment the contract
 * versions, register filings, shifts, absences, leave, time lines, pay terms,
 * payslips, salary instructions, declaration records and sick documents.
 *
 * A CRM contact's individual customer records are found through the CRM
 * accounts the contact belongs to, which Platform passes in: an ERP customer
 * of kind PERSON mapped to one of those accounts, with its sales orders,
 * documents, open items, reminders and journal lines. An individual supplier
 * names no person ERP can match, and is not read.
 *
 * Pay and sickness are SEALED: each table of them names the restricted key a
 * reader must hold (`erp.payroll_view`, `erp.medical_view`), and the export
 * shows anybody without it the count alone. The reading here is whole; who
 * may see which part is decided when the export is released.
 *
 * @module app-layer/usecases/erp/person-export
 */
import type { PrismaTx } from '@/lib/db-context';
import { collectPersonSection, isSecretField, PERSON_EXPORT_ROW_CAP, type CollectedTable } from '@/lib/dsar-person-export/collect';
import { ERP_PERSON_EXPORT_MANIFEST } from '@/lib/modules/erp/person-export-manifest';
import type { ModulePersonExporter } from '../person-export/types';

/** The tables of pay and of the personal number: `erp.payroll_view`. */
export const ERP_PAY_TABLES: ReadonlySet<string> = new Set([
    'ErpBenefitChange',
    'ErpDeclarationRecord',
    'ErpEmployeeStatutoryRecord',
    'ErpEmploymentContractVersion',
    'ErpEmploymentSubmission',
    'ErpInsuredPersonDetail',
    'ErpPayComponent',
    'ErpPayTerms',
    'ErpPayslip',
    'ErpReliefStatement',
    'ErpSalaryInstruction',
    'ErpYearSettlement',
]);

/** The tables of sickness and its kind: `erp.medical_view`. */
export const ERP_MEDICAL_TABLES: ReadonlySet<string> = new Set(['ErpAbsence', 'ErpNoiCertificate', 'ErpSickDocument']);

/** The tables of an individual's trade with the company: `erp_accounting.view`. */
export const ERP_TRADE_TABLES: ReadonlySet<string> = new Set([
    'ErpCustomer',
    'ErpDueReminder',
    'ErpJournalLine',
    'ErpOpenItem',
    'ErpSalesDocument',
    'ErpSalesOrder',
]);

/** The individual customers mapped to the contact's CRM accounts, read as the person's own. */
async function individualCustomers(db: PrismaTx, tenantId: string, crmAccountIds: readonly string[]): Promise<CollectedTable | null> {
    if (crmAccountIds.length === 0) return null;
    const mappings = await db.erpCrmMapping.findMany({
        where: { tenantId, crmEntity: 'CRM_ACCOUNT', crmRecordId: { in: [...crmAccountIds] }, state: 'EFFECTIVE', customerId: { not: null } },
        select: { customerId: true },
        take: PERSON_EXPORT_ROW_CAP + 1,
    });
    const ids = [...new Set(mappings.map((m) => m.customerId).filter((id): id is string => id !== null))];
    if (ids.length === 0) return null;
    const rows = await db.erpCustomer.findMany({
        where: { tenantId, id: { in: ids }, partyKind: 'PERSON' },
        orderBy: { id: 'asc' },
        take: PERSON_EXPORT_ROW_CAP + 1,
    });
    const shown = rows.slice(0, PERSON_EXPORT_ROW_CAP).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !isSecretField(k))));
    return { model: 'ErpCustomer', column: 'id', use: 'SUBJECT', rows: shown, truncated: rows.length > PERSON_EXPORT_ROW_CAP || mappings.length > PERSON_EXPORT_ROW_CAP };
}

export const erpPersonExporter: ModulePersonExporter = {
    async read(db, tenantId, person, related) {
        const customers = await individualCustomers(db, tenantId, related.crmAccountIds ?? []);
        const throughIds = customers ? { ErpCustomer: customers.rows.map((r) => String(r.id)) } : undefined;
        const section = await collectPersonSection(db, ERP_PERSON_EXPORT_MANIFEST, person, { tenantId, ...(throughIds ? { throughIds } : {}) });
        const tables = customers ? [customers, ...section.tables] : section.tables;
        return {
            ...section,
            tables: tables.map((t) =>
                ERP_PAY_TABLES.has(t.model) ? { ...t, sealedBy: 'erp.payroll_view' }
                : ERP_MEDICAL_TABLES.has(t.model) ? { ...t, sealedBy: 'erp.medical_view' }
                : ERP_TRADE_TABLES.has(t.model) ? { ...t, sealedBy: 'erp_accounting.view' }
                : t,
            ),
        };
    },
};
