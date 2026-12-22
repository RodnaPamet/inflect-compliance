/**
 * Is the PM module's text-search configuration installed, and does it stem as
 * pinned? (Islestone module A11a; Islestone's
 * `src/lib/search/configuration-check.ts`, sub-phase 2.7f, same licensor.)
 *
 * Islestone asks on every start and every probe. Here the answer matters only
 * to a deployment that uses the module (owner decision 841): while the release
 * flag names no workspace nothing is read at all, and while no live workspace
 * holds the module the check is `skipped`, so GRC, Audit, CRM and ERP never
 * depend on the Bulgarian dictionary.
 *
 * Asked by the app and the worker at startup in production
 * (`src/instrumentation.ts`, `scripts/worker.ts`), which refuse to start on a
 * `failed`, and by `/api/readyz` on every probe. One read: every fixture
 * through `to_tsvector`. A missing configuration or dictionary is `missing`
 * (the database refused the read); a dictionary that is not the pinned one is
 * `fixture_mismatch`. The driver's error is never returned: it can carry the
 * host and the role. When it cannot be read who holds the module the check is
 * `unknown`, which stops no process: the readiness probe reports the database.
 */
import { moduleNamesAnyWorkspace } from '@/lib/modules/tenant-modules';
import { judgeFixtureReadings, SEARCH_CONFIGURATION, SEARCH_CONFIGURATION_FIXTURES, type FixtureReading, type SearchConfigurationResult } from '@/lib/modules/pm/contract/search-configuration';

import type { StartupCheckOutcome } from './startup-encryption-check';

export type PmSearchCheck =
    | { status: 'skipped' | 'ok' | 'unknown' }
    | { status: 'failed'; reason: Exclude<SearchConfigurationResult, { ok: true }>['reason']; detail: string };

/** How long an answer to "does any workspace hold the module?" is kept: a probe runs every few seconds. */
export const HELD_ANSWER_MS = 60_000;

let held: { value: boolean; until: number } | null = null;

/** Forget the kept answer (tests). */
export function resetPmSearchCheck(): void {
    held = null;
}

async function anyWorkspaceHoldsPm(now: number): Promise<boolean> {
    if (!moduleNamesAnyWorkspace('PM')) return false;
    if (held && held.until > now) return held.value;
    const { listWorkspacesHoldingModule } = await import('@/lib/server/module-grants.server');
    const { tenantIds } = await listWorkspacesHoldingModule('PM');
    held = { value: tenantIds.length > 0, until: now + HELD_ANSWER_MS };
    return held.value;
}

/** Read the fixtures through the configuration. The one question of the database. */
export async function readSearchConfiguration(): Promise<SearchConfigurationResult> {
    const inputs = SEARCH_CONFIGURATION_FIXTURES.map(([input]) => input);
    let rows: FixtureReading[];
    try {
        const { default: prisma } = await import('@/lib/prisma');
        rows = await prisma.$queryRaw<FixtureReading[]>`
            SELECT f.input,
                   array_to_string(tsvector_to_array(to_tsvector(${SEARCH_CONFIGURATION}::regconfig, f.input)), ' ') AS got
              FROM unnest(${inputs}::text[]) AS f(input)`;
    } catch {
        return { ok: false, reason: 'missing', detail: `the text-search configuration ${SEARCH_CONFIGURATION} or its Bulgarian dictionary is not installed` };
    }
    return judgeFixtureReadings(rows);
}

export async function checkPmSearchConfiguration(now: number = Date.now()): Promise<PmSearchCheck> {
    try {
        if (!(await anyWorkspaceHoldsPm(now))) return { status: 'skipped' };
    } catch {
        return { status: 'unknown' };
    }
    const result = await readSearchConfiguration();
    return result.ok ? { status: 'ok' } : { status: 'failed', reason: result.reason, detail: result.detail };
}

/** The startup form: a production process refuses to start on a configuration that failed. */
export async function checkProductionPmSearch(env: Readonly<Record<string, string | undefined>>): Promise<StartupCheckOutcome> {
    if (env.NODE_ENV !== 'production') return { ok: true };
    const check = await checkPmSearchConfiguration();
    if (check.status !== 'failed') return { ok: true };
    return {
        ok: false,
        reason:
            `the PM module's search configuration ${SEARCH_CONFIGURATION} failed its check (${check.reason}: ${check.detail}). ` +
            'The database must run the repository\'s Postgres image with the Bulgarian dictionary (deploy/postgres/Dockerfile; VM apply, postgres-refresh) ' +
            'and be migrated to 20270116100000_pm_search_configuration; see docs/deployment.md, "`postgres`: the image carries pgvector".',
    };
}
