/**
 * WHICH TEXTS A PAGE IS SENT.
 *
 * Every text of the product is about 2.5 MB in English and 3.9 MB in Bulgarian,
 * and the root layout wrote all of it into every page, the sign-in page
 * included. A workspace's and an organization's pages may read any of it, so
 * they still get it all. Every other page gets the parts named here.
 *
 * `tests/unit/public-page-catalogue.test.ts` walks the imports of every page
 * outside those two trees, and of the root's own providers, and fails on a
 * namespace missing here.
 *
 * The root layout is not rendered again when somebody moves from a small page
 * into the app without a page load, so `RequireFullCatalogue`, in the layouts
 * of `/t` and `/org`, loads the page again there.
 */

/** Every catalogue part the pages outside `/t` and `/org` read, by `useTranslations` namespace. */
export const PUBLIC_PAGE_MESSAGE_PATHS = [
    // The root's own: the palette, the shortcut list, toasts, the shared primitives and the error page.
    'commandPalette',
    'common',
    'errorPage',
    'nav',
    'panels.sessionExpired',
    'shortcuts',
    'toaster',
    'ui.combobox',
    // The pages.
    'account',
    'agentChecks',
    'audits.packs.itemStatus',
    'audits.workpaperReviews.procedureName',
    'auth',
    'external.auditShare',
    'external.trustCenter.gated',
    'external.vendorAssessment',
    'invite',
    'login',
    'mfa.phonePasskey',
    'modules.crm.bookingLink',
    'modules.pm.intake.form',
    'modules.pm.intake.publicConfirm',
    'modules.pm.intake.publicForm',
    'noTenant',
    'org.newTenant',
    'tasks.severityLabels',
    'tenants.newOrganization',
] as const;

/** A path that is not known gets every text: a page may be large, and never show a key for a sentence. */
export function needsFullCatalogue(pathname: string | null | undefined): boolean {
    return !pathname || /^\/(?:t|org)(?:\/|$)/.test(pathname);
}
