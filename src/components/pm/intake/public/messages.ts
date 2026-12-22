/**
 * Every catalogue part the two public intake pages read, by `useTranslations`
 * namespace: the pages themselves, the form they render and the primitives
 * beneath it. The pages are shown in their workspace's language, so each gets
 * its own catalogue; `tests/unit/pm/intake-public-pages.test.ts` walks the
 * pages' imports and fails on a namespace missing here.
 */
export const PUBLIC_INTAKE_MESSAGE_PATHS = [
    'modules.pm.intake.publicForm',
    'modules.pm.intake.publicConfirm',
    'modules.pm.intake.form',
    'ui',
    'common.ui',
    'common.calendar',
] as const;
