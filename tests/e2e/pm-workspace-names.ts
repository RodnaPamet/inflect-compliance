/**
 * The workspaces the PM module's browser tests make for themselves (Islestone
 * module HN).
 *
 * A workspace holds the module only while the release flag names its slug, and
 * the flag is read by a server that is already running when a test starts. So
 * the slugs are decided beforehand: `.env.e2e.example` names every one of these
 * in `MODULE_PREVIEW_PM_TENANTS`, and a test takes the first that is free
 * (`openPmWorkspace`). A slug is free again once the run's teardown has removed
 * its workspace.
 *
 * As many as the module's mutating tests times their three attempts, and some
 * over. A test that adds to them raises it, here and in the file;
 * `tests/integration/pm-seeded-workspace.test.ts` holds the two equal.
 */
export const PM_E2E_WORKSPACE_SLUGS: readonly string[] = Array.from({ length: 16 }, (_, i) => `pm-e2e-${String(i + 1).padStart(2, '0')}`);
