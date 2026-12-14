/**
 * The CRM screens' lists of statuses, visibilities and disqualify reasons
 * (Inflect Business P03.2b) are the server's, value for value, so no screen
 * offers a value the API refuses, or leaves one out. The screens keep their
 * own copies because a client module may not import the usecases.
 */
import { CrmAccountStatus, CrmDealLostReason, CrmLeadStatus, CrmRecordVisibility, CrmStageKind } from '@prisma/client';
import { CRM_DISQUALIFY_REASONS, CRM_OPEN_LEAD_STATUSES } from '@/app-layer/usecases/crm/leads';
import {
    CRM_ACCOUNT_STATUSES,
    CRM_DISQUALIFY_REASON_VALUES,
    CRM_LEAD_STATUSES,
    type CrmVisibilityValue,
} from '@/app/t/[tenantSlug]/(app)/crm/_shared/crm-ui';
import { CRM_DEAL_LOST_REASONS } from '@/app-layer/usecases/crm/deal-moves';
import { CRM_DEAL_LOST_REASONS as SCREEN_LOST_REASONS, STAGE_KIND_VARIANT } from '@/app/t/[tenantSlug]/(app)/crm/deals/deal-ui';
import { CRM_TASK_STATUSES } from '@/app-layer/usecases/crm/tasks';
import { CRM_TASK_VIEW_VALUES } from '@/app-layer/schemas/crm/task.schemas';
import { TASK_BOARD_COLUMNS, TASK_STATUS_VARIANT, TASK_WHEN_VALUES } from '@/app/t/[tenantSlug]/(app)/crm/tasks/task-ui';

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

    it('deal lost reasons (P04.3)', () => {
        expect([...SCREEN_LOST_REASONS]).toEqual([...CRM_DEAL_LOST_REASONS]);
        expect([...SCREEN_LOST_REASONS]).toEqual(Object.values(CrmDealLostReason));
    });

    it('stage kinds (P04.3)', () => {
        expect(Object.keys(STAGE_KIND_VARIANT).sort()).toEqual(Object.values(CrmStageKind).sort());
    });

    it('task statuses and list views (P05.2)', () => {
        expect(Object.keys(TASK_STATUS_VARIANT).sort()).toEqual([...CRM_TASK_STATUSES].sort());
        // The board's columns are every status but cancelled, in working order.
        expect([...TASK_BOARD_COLUMNS]).toEqual(CRM_TASK_STATUSES.filter((s) => s !== 'CANCELLED'));
        for (const view of TASK_WHEN_VALUES) expect(CRM_TASK_VIEW_VALUES).toContain(view);
    });

    it('"open" leads are the new and the qualified, both lead statuses', () => {
        expect([...CRM_OPEN_LEAD_STATUSES].sort()).toEqual(['NEW', 'QUALIFIED']);
        for (const s of CRM_OPEN_LEAD_STATUSES) expect(CRM_LEAD_STATUSES).toContain(s);
    });
});
