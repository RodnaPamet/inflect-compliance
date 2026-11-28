/**
 * Every catalogue part the shared pack page reads, by `useTranslations`
 * namespace: the page itself, its item statuses and severities, the reliance
 * block and the procedure names it shows, the loading skeleton, the combobox
 * and the popover beneath it. `tests/unit/shared-audit-pack-language.test.ts`
 * walks the page's imports and fails on a namespace missing here.
 */
export const SHARED_PACK_MESSAGE_PATHS = [
    'external.auditShare',
    'audits.packs.itemStatus',
    'tasks.severityLabels',
    'ui',
    'common.ui',
    'common.skeleton',
    'agentChecks',
    'audits.workpaperReviews.procedureName',
] as const;
