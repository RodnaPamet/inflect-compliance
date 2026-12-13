/**
 * The CRM screens' lists of statuses, visibilities and disqualify reasons
 * (Inflect Business P03.2b) are the server's, value for value, so no screen
 * offers a value the API refuses, or leaves one out. The screens keep their
 * own copies because a client module may not import the usecases.
 */
import { CrmAccountStatus, CrmLeadStatus, CrmRecordVisibility } from '@prisma/client';
import { CRM_DISQUALIFY_REASONS, CRM_OPEN_LEAD_STATUSES } from '@/app-layer/usecases/crm/leads';
import {
    CRM_ACCOUNT_STATUSES,
    CRM_DISQUALIFY_REASON_VALUES,
    CRM_LEAD_STATUSES,
    type CrmVisibilityValue,
} from '@/app/t/[tenantSlug]/(app)/crm/_shared/crm-ui';

describe("the CRM screens' value lists are the server's", () => {
    it('account statuses', () => {
        expect([...CRM_ACCOUNT_STATUSES]).toEqual(Object.values(CrmAccountStatus));
    });

    it('lead statuses', () => {
        expect([...CRM_LEAD_STATUSES]).toEqual(Object.values(CrmLeadStatus));
    });

    it('visibilities', () => {
        const visibilities: readonly CrmVisibilityValue[] = ['TEAM', 'PRIVATE'];
        expect([...visibilities]).toEqual(Object.values(CrmRecordVisibility));
    });

    it('disqualify reasons', () => {
        expect([...CRM_DISQUALIFY_REASON_VALUES]).toEqual([...CRM_DISQUALIFY_REASONS]);
    });

    it('"open" leads are the new and the qualified, both lead statuses', () => {
        expect([...CRM_OPEN_LEAD_STATUSES].sort()).toEqual(['NEW', 'QUALIFIED']);
        for (const s of CRM_OPEN_LEAD_STATUSES) expect(CRM_LEAD_STATUSES).toContain(s);
    });
});
