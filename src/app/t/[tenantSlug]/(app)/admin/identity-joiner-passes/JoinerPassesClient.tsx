'use client';

/**
 * The joiner pass report: what the pass would have created, and for whom.
 *
 * ═══ THE DECISIONS ARE THE ARTEFACT ═══
 *
 * A pass row on its own says a run happened. The seven-day window exists to
 * answer a narrower question — WHICH identity would this person have been given
 * — and only the per-starter decisions answer it. So the pass list is a way to
 * reach a pass, and the decision table under it is the thing an operator came
 * to read.
 *
 * ═══ `intendedAddress` IS RENDERED, AND THAT IS DELIBERATE ═══
 *
 * The usecase sets out why it may be: it is derived by this product from
 * `Employee.workEmail`, a plain RLS-scoped column the personnel page already
 * renders, not a directory-sourced identifier. Dropping it would leave "a report
 * that names decisions and no identities", which is the report not doing its
 * job. `reason` is scrubbed at the source and rendered as it arrives.
 *
 * ═══ EVERY FIELD IS NARROWED DEFENSIVELY ═══
 *
 * `resultJson` is a Json column read back verbatim, so a row written by an older
 * build carries fewer fields and one from a future build may carry more. Each
 * read degrades to a thinner render rather than a thrown page — the same
 * discipline `LeaverPassesClient` applies to its own result.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Button } from '@/components/ui/button';
import { apiErrorMessage } from '@/lib/api-error';
import { WRITABLE_IDENTITY_PROVIDERS } from '@/app-layer/integrations/identity-writable-providers';
import { LADDER, type IdentityWriteMode } from '@/lib/identity/write-ladder';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { DepartmentMapSection } from './DepartmentMapSection';
import { DataTable, createColumns } from '@/components/ui/table';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { InlineNotice } from '@/components/ui/inline-notice';

/** One per-starter decision, as `recordPlan` persists it. */
interface JoinerDecision {
    employeeId: string;
    outcome: string;
    reason?: string | null;
    intendedAddress?: string | null;
    rosterAddress?: string | null;
}

/** The `resultJson` payload. Every field optional — it crosses a version boundary. */
interface JoinerResult {
    mode?: string;
    starters?: number;
    wouldCreate?: number;
    created?: number;
    decisions?: JoinerDecision[];
    refusal?: string | null;
    detail?: string | null;
}

interface JoinerPassRow {
    id: string;
    provider: string;
    status: string;
    executedAt: string;
    completedAt: string | null;
    resultJson: JoinerResult | null;
}

const STATUS_VARIANT: Record<string, StatusBadgeVariant> = {
    PASSED: 'success',
    // A pass that acted and created fewer accounts than it planned (#5317).
    PARTIAL: 'warning',
    NOT_APPLICABLE: 'warning',
    ERROR: 'error',
};

/**
 * Codes this page words (#4876). A code outside a list still renders, as
 * itself, so a newer build's value is unlabelled rather than hidden.
 */
const STATUS_CODES = ['PASSED', 'PARTIAL', 'NOT_APPLICABLE', 'ERROR'] as const;
const REFUSAL_CODES = ['MODE_DISABLED', 'MODE_ABOVE_CLAMP', 'NO_STARTERS', 'NO_DEPARTMENT_MAP', 'NO_DEFAULT_GROUP', 'BATCH_OVER_CAP'] as const;
const OUTCOME_CODES = [
    'PLANNED',
    'CREATED',
    'ALREADY_PROVISIONED',
    'ACCOUNT_OBSERVED',
    'NOT_IN_WINDOW',
    'REFUSED_NO_START_DATE',
    'START_DATE_UNPARSEABLE',
    'REFUSED_SOURCE_MANUAL',
    'REFUSED_IDENTIFIER_UNSTABLE',
    'REFUSED_NAME_UNDERIVABLE',
    'REFUSED_IDENTITY_DIVERGES',
] as const;
const PROVIDER_CODES = ['okta', 'google-workspace', 'entra-id', 'active-directory'] as const;

function known<T extends string>(list: readonly T[], value: string | null | undefined): value is T {
    return typeof value === 'string' && (list as readonly string[]).includes(value);
}

/**
 * An outcome's tone.
 *
 * PLANNED is `info`, not `success`: at DRY_RUN nothing was created, and a green
 * badge over a plan would say the opposite of what the seven-day window is for.
 */
const OUTCOME_VARIANT: Record<string, StatusBadgeVariant> = {
    PLANNED: 'info',
    CREATED: 'success',
    // A starter held back for a reason someone must look at (#4876). They read
    // the same grey as "already has an account" before, which is the opposite.
    REFUSED_NO_START_DATE: 'warning',
    START_DATE_UNPARSEABLE: 'warning',
    REFUSED_SOURCE_MANUAL: 'warning',
    REFUSED_IDENTIFIER_UNSTABLE: 'warning',
    REFUSED_NAME_UNDERIVABLE: 'warning',
    REFUSED_IDENTITY_DIVERGES: 'error',
};

export function JoinerPassesClient() {
    const t = useTranslations('admin');
    const tenantHref = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const { data, error, isLoading, mutate } = useTenantSWR<{
        passes: JoinerPassRow[];
        starters?: Record<string, string>;
    }>('/admin/identity-joiner-passes');
    const starters = useMemo(() => data?.starters ?? {}, [data]);

    const providerLabel = useCallback(
        (p: string) => (known(PROVIDER_CODES, p) ? t(`identityAccounts.providerLabels.${p}`) : p),
        [t],
    );

    // RUN NOW (#4876), as for leavers: the route existed and nothing called it.
    const [running, setRunning] = useState(false);
    const [runMessage, setRunMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const runNow = async (provider: string) => {
        setRunning(true);
        setRunMessage(null);
        try {
            const res = await fetch(apiUrl('/admin/identity-joiner-passes/run'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ provider }),
            });
            const body = await res.json().catch(() => null);
            if (!res.ok) {
                setRunMessage({ ok: false, text: apiErrorMessage(body, t('joinerPasses.runFailed')) });
                return;
            }
            setRunMessage({ ok: true, text: t('joinerPasses.runQueued', { provider: providerLabel(provider) }) });
            void mutate();
        } catch {
            setRunMessage({ ok: false, text: t('joinerPasses.runFailed') });
        } finally {
            setRunning(false);
        }
    };

    const rows = useMemo(() => data?.passes ?? [], [data]);
    const selected = useMemo(() => rows.find((r) => r.id === selectedId) ?? null, [rows, selectedId]);
    const decisions = useMemo(() => selected?.resultJson?.decisions ?? [], [selected]);

    const passCols = useMemo(
        () =>
            createColumns<JoinerPassRow>([
                {
                    accessorKey: 'provider',
                    header: t('integrations.colProvider'),
                    cell: ({ row }) => <StatusBadge variant="info">{providerLabel(row.original.provider)}</StatusBadge>,
                },
                {
                    id: 'status',
                    accessorKey: 'status',
                    header: t('integrations.colStatus'),
                    cell: ({ row }) => (
                        <StatusBadge variant={STATUS_VARIANT[row.original.status] ?? 'neutral'}>
                            {known(STATUS_CODES, row.original.status)
                                ? t(`joinerPasses.statusLabel.${row.original.status}`)
                                : row.original.status}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'mode',
                    header: t('joinerPasses.colMode'),
                    // The rung the pass ran at. Absent on a row from before the
                    // field existed, which renders as a dash rather than a
                    // guess.
                    cell: ({ row }) => {
                        const mode = row.original.resultJson?.mode;
                        return (
                            <span className="text-sm text-content-muted">
                                {mode && (LADDER as readonly string[]).includes(mode)
                                    ? t(`writeLadder.mode.${mode as IdentityWriteMode}`)
                                    : (mode ?? '—')}
                            </span>
                        );
                    },
                },
                {
                    id: 'starters',
                    header: t('joinerPasses.colStarters'),
                    cell: ({ row }) => (
                        <span className="tabular-nums">{row.original.resultJson?.starters ?? 0}</span>
                    ),
                },
                {
                    id: 'wouldCreate',
                    header: t('joinerPasses.colWouldCreate'),
                    // BOTH numbers, because they answer different questions and
                    // at DRY_RUN the second is always zero. Showing only one
                    // would make a plan indistinguishable from a run.
                    cell: ({ row }) => (
                        <span className="tabular-nums">
                            {row.original.resultJson?.wouldCreate ?? 0}
                            {' / '}
                            {row.original.resultJson?.created ?? 0}
                        </span>
                    ),
                },
                {
                    accessorKey: 'executedAt',
                    header: t('joinerPasses.colRan'),
                    cell: ({ row }) => (
                        <span className="text-content-muted tabular-nums">
                            {formatDateTime(row.original.executedAt)}
                        </span>
                    ),
                },
            ]),
        [t, providerLabel],
    );

    const decisionCols = useMemo(
        () =>
            createColumns<JoinerDecision>([
                {
                    id: 'starter',
                    header: t('joinerPasses.colStarter'),
                    // WHO (#4876). The id was the row key and never shown, so an
                    // intended address could not be judged against the person.
                    cell: ({ row }) => {
                        const name = starters[row.original.employeeId];
                        return name ? (
                            <span className="font-medium text-content-emphasis">{name}</span>
                        ) : (
                            <span className="text-content-subtle">{t('joinerPasses.starterUnknown')}</span>
                        );
                    },
                },
                {
                    id: 'outcome',
                    accessorKey: 'outcome',
                    header: t('joinerPasses.colOutcome'),
                    cell: ({ row }) => (
                        <StatusBadge variant={OUTCOME_VARIANT[row.original.outcome] ?? 'neutral'}>
                            {known(OUTCOME_CODES, row.original.outcome)
                                ? t(`joinerPasses.outcomeLabel.${row.original.outcome}`)
                                : row.original.outcome}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'address',
                    header: t('joinerPasses.colIntendedAddress'),
                    // THE FIELD THE WINDOW EXISTS FOR: which identity this
                    // person would have been given. Derived by this product
                    // from a column the personnel page already renders.
                    cell: ({ row }) => (
                        <span className="font-mono text-sm">{row.original.intendedAddress ?? '—'}</span>
                    ),
                },
                {
                    id: 'roster',
                    header: t('joinerPasses.colRosterAddress'),
                    // Carried only where the two addresses DISAGREEING is the
                    // decision, so it is empty on every other row by design.
                    cell: ({ row }) => (
                        <span className="font-mono text-sm text-content-muted">
                            {row.original.rosterAddress ?? '—'}
                        </span>
                    ),
                },
                {
                    id: 'reason',
                    header: t('joinerPasses.colReason'),
                    cell: ({ row }) => (
                        <span className="text-sm text-content-muted">{row.original.reason ?? '—'}</span>
                    ),
                },
            ]),
        [t, starters],
    );

    return (
        <div className="space-y-section">
            <BackAffordance />
            <PageBreadcrumbs
                items={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('crumb.admin'), href: tenantHref('/admin') },
                    { label: t('crumb.integrations'), href: tenantHref('/admin/integrations') },
                    { label: t('joinerPasses.breadcrumb') },
                ]}
            />
            <Heading level={1}>{t('joinerPasses.title')}</Heading>
            <p className="text-sm text-content-muted">{t('joinerPasses.intro')}</p>
            {runMessage && (
                <InlineNotice variant={runMessage.ok ? 'success' : 'error'} onDismiss={() => setRunMessage(null)}>
                    {runMessage.text}
                </InlineNotice>
            )}

            <div className="flex flex-wrap items-center gap-tight" id="joiner-pass-run">
                {WRITABLE_IDENTITY_PROVIDERS.map((provider) => (
                    <Button
                        key={provider}
                        variant="secondary"
                        size="sm"
                        disabled={running}
                        onClick={() => void runNow(provider)}
                    >
                        {t('joinerPasses.runNow', { provider: providerLabel(provider) })}
                    </Button>
                ))}
            </div>

            <Card>
                {error ? (
                    <InlineNotice variant="error">{t('joinerPasses.loadFailed')}</InlineNotice>
                ) : (
                    <DataTable
                        data-testid="joiner-passes-table"
                        data={rows}
                        columns={passCols}
                        getRowId={(r) => r.id}
                        selectionEnabled={false}
                        onRowClick={(row) => setSelectedId(row.original.id)}
                        emptyState={isLoading ? t('joinerPasses.loading') : t('joinerPasses.empty')}
                    />
                )}
            </Card>

            {selected && (
                <Card>
                    <Heading level={2}>{t('joinerPasses.decisionsTitle')}</Heading>
                    {selected.resultJson?.refusal && (
                        // A refusal is the pass's ANSWER, not an error. Rendered
                        // as a notice so it reads as the outcome it is.
                        <InlineNotice variant="warning">
                            <span className="font-medium">
                                {known(REFUSAL_CODES, selected.resultJson.refusal)
                                    ? t(`joinerPasses.refusalLabel.${selected.resultJson.refusal}`)
                                    : selected.resultJson.refusal}
                            </span>
                            {selected.resultJson.detail ? ` — ${selected.resultJson.detail}` : ''}
                        </InlineNotice>
                    )}
                    <DataTable
                        data-testid="joiner-pass-decisions-table"
                        data={decisions}
                        columns={decisionCols}
                        getRowId={(d) => d.employeeId}
                        selectionEnabled={false}
                        emptyState={t('joinerPasses.noDecisions')}
                    />
                </Card>
            )}

            {/* What a pass plans with: the department → group map and its fallback. */}
            <DepartmentMapSection />
        </div>
    );
}
