/**
 * ERP's part of a one-person export (F4 step 5), reached only through
 * Platform's registry (`usecases/person-export-hooks.ts`) and ERP's declared
 * entry point `src/lib/modules/erp/person-export.ts`.
 *
 * It reads ERP's manifest (`src/lib/modules/erp/person-export-manifest.ts`):
 * the person's employment records, and through each employment the contract
 * versions, register filings, shifts, absences, leave, time lines, pay terms,
 * payslips, salary instructions, declaration records and sick documents.
 *
 * Pay and sickness are SEALED: each table of them names the restricted key a
 * reader must hold (`erp.payroll_view`, `erp.medical_view`), and the export
 * shows anybody without it the count alone. The reading here is whole; who
 * may see which part is decided when the export is released.
 *
 * @module app-layer/usecases/erp/person-export
 */
import { collectPersonSection } from '@/lib/dsar-person-export/collect';
import { ERP_PERSON_EXPORT_MANIFEST } from '@/lib/modules/erp/person-export-manifest';
import type { ModulePersonExporter } from '../person-export-types';

/** The tables of pay and of the personal number: `erp.payroll_view`. */
export const ERP_PAY_TABLES: ReadonlySet<string> = new Set([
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
]);

/** The tables of sickness and its kind: `erp.medical_view`. */
export const ERP_MEDICAL_TABLES: ReadonlySet<string> = new Set(['ErpAbsence', 'ErpNoiCertificate', 'ErpSickDocument']);

export const erpPersonExporter: ModulePersonExporter = {
    async read(db, tenantId, person) {
        const section = await collectPersonSection(db, ERP_PERSON_EXPORT_MANIFEST, person, { tenantId });
        return {
            ...section,
            tables: section.tables.map((t) =>
                ERP_PAY_TABLES.has(t.model) ? { ...t, sealedBy: 'erp.payroll_view' }
                : ERP_MEDICAL_TABLES.has(t.model) ? { ...t, sealedBy: 'erp.medical_view' }
                : t,
            ),
        };
    },
};
