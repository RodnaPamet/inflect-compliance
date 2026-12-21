/**
 * The PM module's manifest: Islestone, the project-management module (owner
 * decision 798; `docs/inflect-business/islestone-module.md`). Reached only by
 * grant (`src/lib/modules/gate.ts`); see `manifest-types.ts` for what each list
 * holds and the test that keeps it equal to disk.
 *
 * Since F1 it holds its home and its access route; each later pull request of
 * the map adds its pages and routes here. The module runs its own work engine
 * (owner decision 799), so it never has a task page here.
 */
import type { GrantedModuleManifest } from '../manifest-types';
import { PM_ROLE_LAYER } from '../role-layers';
import { PM_PERMISSION_SCHEMA } from './contract/roles';

export const PM_MANIFEST: GrantedModuleManifest = {
    id: 'PM',
    owner: 'PM product lead',
    root: 'pm',
    home: 'pm',
    pages: ['pm', 'pm/cycles', 'pm/cycles/[cycleId]', 'pm/forms', 'pm/forms/[formId]', 'pm/intake', 'pm/projects', 'pm/projects/[projectKey]', 'pm/projects/[projectKey]/intake', 'pm/projects/[projectKey]/milestones', 'pm/projects/[projectKey]/milestones/[milestoneId]', 'pm/views', 'pm/work-items', 'pm/work-items/[workItemKey]'],
    apis: [
        'pm/access',
        'pm/change-notices',
        'pm/cycles',
        'pm/cycles/[cycleId]',
        'pm/cycles/[cycleId]/burn-up',
        'pm/labels',
        'pm/labels/[labelId]',
        'pm/members',
        'pm/projects',
        'pm/projects/[projectId]',
        'pm/projects/[projectId]/archive',
        'pm/projects/[projectId]/custom-fields',
        'pm/projects/[projectId]/custom-fields/[fieldId]',
        'pm/projects/[projectId]/custom-fields/[fieldId]/options',
        'pm/projects/[projectId]/custom-fields/[fieldId]/options/[optionId]',
        'pm/project-templates',
        'pm/project-templates/[templateId]',
        'pm/projects/[projectId]/item-templates',
        'pm/projects/[projectId]/intake',
        'pm/intake/forms',
        'pm/intake/forms/[formId]',
        'pm/intake/open-forms',
        'pm/intake/projects',
        'pm/intake/forms/[formId]/requests',
        'pm/intake/requests',
        'pm/intake/requests/count',
        'pm/intake/requests/[requestId]',
        'pm/intake/requests/[requestId]/accept',
        'pm/intake/requests/[requestId]/decline',
        'pm/intake/requests/[requestId]/merge',
        'pm/intake/requests/[requestId]/snooze',
        'pm/intake/requests/[requestId]/move',
        'pm/intake/requests/[requestId]/reopen',
        'pm/projects/[projectId]/item-templates/[templateId]',
        'pm/projects/[projectId]/milestones',
        'pm/projects/[projectId]/milestones/[milestoneId]',
        'pm/projects/[projectId]/restore',
        'pm/projects/[projectId]/type-fields',
        'pm/teams',
        'pm/teams/[teamId]',
        'pm/teams/[teamId]/cycle-schedule',
        'pm/teams/[teamId]/workflow-states',
        'pm/teams/[teamId]/workflow-states/[stateId]',
        'pm/views',
        'pm/views/[viewId]',
        'pm/work-item-types',
        'pm/work-item-types/[typeId]',
        'pm/work-item-types/[typeId]/fields',
        'pm/work-item-types/question-preset',
        'pm/work-items',
        'pm/work-items/[workItemId]',
        'pm/work-items/[workItemId]/activity',
        'pm/work-items/[workItemId]/answer',
        'pm/work-items/[workItemId]/assign',
        'pm/work-items/[workItemId]/comments',
        'pm/work-items/[workItemId]/comments/[commentId]',
        'pm/work-items/[workItemId]/custom-fields/[fieldId]',
        'pm/work-items/[workItemId]/cycle',
        'pm/work-items/[workItemId]/labels',
        'pm/work-items/[workItemId]/labels/[labelId]',
        'pm/work-items/[workItemId]/links',
        'pm/work-items/[workItemId]/links/[linkId]',
        'pm/work-items/[workItemId]/milestone',
        'pm/work-items/[workItemId]/recurrence',
        'pm/work-items/[workItemId]/move',
        'pm/work-items/[workItemId]/relations',
        'pm/work-items/[workItemId]/relations/[relationId]',
        'pm/work-items/[workItemId]/restore',
        'pm/work-items/[workItemId]/state',
        'pm/work-items/[workItemId]/sub-items',
        'pm/work-items/[workItemId]/waiting-on',
        'pm/work-items/[workItemId]/watchers',
        'pm/work-items/[workItemId]/watchers/[userId]',
        'pm/work-items/bulk/assign',
        'pm/work-items/bulk/delete',
        'pm/work-items/bulk/due',
        'pm/work-items/bulk/state',
        'pm/work-items/by-key/[key]',
        'pm/work-items/deleted',
    ],
    // The module's section of the admin console (A4a; decision 822): its own
    // Admins' pages, behind `pm_admin.view`. Its writes are the `pm/` config
    // routes above, which take `pm_admin.manage`.
    adminPages: ['admin/pm', 'admin/pm/intake', 'admin/pm/labels', 'admin/pm/project-templates', 'admin/pm/projects', 'admin/pm/teams', 'admin/pm/teams/[teamId]', 'admin/pm/work-item-types', 'admin/pm/work-item-types/[typeId]'],
    adminApis: [],
    adminNavigation: [
        { href: 'admin/pm', labelKey: 'pm.settings.nav.overview', permission: 'pm_admin.view' },
        { href: 'admin/pm/teams', labelKey: 'pm.settings.nav.teams', permission: 'pm_admin.view' },
        { href: 'admin/pm/work-item-types', labelKey: 'pm.settings.nav.workItemTypes', permission: 'pm_admin.view' },
        { href: 'admin/pm/labels', labelKey: 'pm.settings.nav.labels', permission: 'pm_admin.view' },
        { href: 'admin/pm/projects', labelKey: 'pm.settings.nav.projects', permission: 'pm_admin.view' },
        { href: 'admin/pm/project-templates', labelKey: 'pm.settings.nav.projectTemplates', permission: 'pm_admin.view' },
        { href: 'admin/pm/intake', labelKey: 'pm.settings.nav.intake', permission: 'pm_admin.view' },
    ],
    orgPages: ['pm'],
    orgApis: [],
    // Islestone's sidebar has groups (D4): an entry names its group's heading
    // (`sectionKey`) and the key that shows it (`permission`).
    navigation: [
        { href: 'pm', labelKey: 'pm.nav.home', permission: 'pm.view' },
        { href: 'pm/work-items', labelKey: 'pm.nav.workItems', permission: 'pm_work_items.view' },
        { href: 'pm/projects', labelKey: 'pm.nav.projects', permission: 'pm_projects.view' },
        { href: 'pm/cycles', labelKey: 'pm.nav.cycles', permission: 'pm_cycles.view' },
        { href: 'pm/views', labelKey: 'pm.nav.views', permission: 'pm_views.view' },
        { href: 'pm/intake', labelKey: 'pm.nav.intake', permission: 'pm_intake.view' },
        { href: 'pm/forms', labelKey: 'pm.nav.forms', permission: 'pm_projects.view' },
    ],
    // Every key of the module's domains (P4): they come from a person's role
    // in the module (`roleLayer`), never from an inflect role.
    permissions: Object.entries(PM_PERMISSION_SCHEMA).flatMap(([domain, actions]) =>
        actions.map((action) => `${domain}.${action}`),
    ),
    roleLayer: PM_ROLE_LAYER,
    jobs: ['pm-work-item-purge', 'pm-work-item-sortkey-rebalance', 'pm-cycle-rollover', 'pm-work-item-recurrence', 'pm-intake-snooze-wake', 'pm-intake-purge'],
    nightlyJobs: ['pm-work-item-purge', 'pm-work-item-sortkey-rebalance', 'pm-cycle-rollover', 'pm-work-item-recurrence', 'pm-intake-snooze-wake', 'pm-intake-purge'],
    search: [],
    taskPage: null,
};
