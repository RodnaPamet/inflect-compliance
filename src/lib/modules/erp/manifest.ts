/**
 * The ERP module's manifest (Inflect Business P01.1). Reached only by grant
 * (`src/lib/modules/gate.ts`); see `manifest-types.ts` for what each list
 * holds and the test that keeps it equal to disk.
 */
import type { GrantedModuleManifest } from '../manifest-types';

export const ERP_MANIFEST: GrantedModuleManifest = {
    id: 'ERP',
    owner: 'ERP product lead',
    root: 'erp',
    home: 'erp',
    pages: ['erp', 'erp/accounting'],
    apis: [
        'erp/access',
        'erp/accounting',
        'erp/books',
        'erp/books/[bookId]',
        'erp/books/[bookId]/periods',
        'erp/books/[bookId]/policies',
        'erp/books/[bookId]/routes',
        'erp/books/[bookId]/sale-preview',
        'erp/customers',
        'erp/customers/[customerId]',
        'erp/customers/[customerId]/registrations',
        'erp/filings',
        'erp/filings/[filingId]/handoff',
        'erp/filings/[filingId]/outcome',
        'erp/imports',
        'erp/items',
        'erp/items/[itemId]',
        'erp/nap-authorities',
        'erp/nap-authorities/[authorityId]/activate',
        'erp/nap-authorities/[authorityId]/check',
        'erp/nap-authorities/[authorityId]/revoke',
        'erp/periods/[periodId]/close',
        'erp/policies/[policyId]/decision',
        'erp/record-mappings',
        'erp/record-mappings/[mappingId]/unlink',
        'erp/registrations/[registrationId]/end',
        'erp/routed-sources',
        'erp/routed-sources/[sourceId]/external-result',
        'erp/routed-sources/[sourceId]/review',
        'erp/suppliers',
        'erp/suppliers/[supplierId]',
        'erp/suppliers/[supplierId]/registrations',
        'erp/suppliers/[supplierId]/vendor',
        'erp/units',
    ],
    adminPages: [],
    adminApis: [],
    adminNavigation: [],
    orgPages: ['erp'],
    orgApis: [],
    navigation: [
        { href: 'erp', labelKey: 'erp.nav.home' },
        { href: 'erp/accounting', labelKey: 'erp.nav.accounting' },
    ],
    // The restricted keys (P02.1c; U20): no role carries them, OWNER and ADMIN
    // included; an OWNER grants them to a member (`RESTRICTED_PERMISSION_KEYS`).
    // The books' keys (P14): the reader, the records clerk, the accountant, the
    // approver and the keeper of the НАП authority register. The employment
    // records' keys (P22): HR's reader, keeper and approver, and the one that
    // shows a line manager their people's absence dates.
    permissions: [
        'erp.payroll_view',
        'erp.bank_view',
        'erp.treasury_view',
        'erp.medical_view',
        'erp_accounting.view',
        'erp_accounting.records_manage',
        'erp_accounting.accounting_manage',
        'erp_accounting.accounting_approve',
        'erp_accounting.filings_manage',
        'erp_hr.view',
        'erp_hr.manage',
        'erp_hr.approve',
        'erp_hr.team_view',
    ],
    jobs: [],
    search: [],
    taskPage: null,
};
