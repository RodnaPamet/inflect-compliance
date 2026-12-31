'use client';

/**
 * The Automations page's Analytics tab (Islestone module A35e; Islestone's
 * `AutomationAnalyticsView.tsx`, sub-phase 5.1b, same licensor): executions a
 * day by status, drawn on the shared chart platform with the same figures as a
 * table, the rates over finished executions, the busiest and slowest rules and
 * the commonest reasons, over 7, 30 or 90 days. The chart is loaded after the page.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { FiguresTable } from '@/components/pm/analytics/ChartSection';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { AUTOMATION_ANALYTICS_WINDOWS, type AutomationAnalyticsData } from '@/lib/pm/automation/types';
import { Heading } from '@inflect/ui/components/ui/typography';

import { AutomationsTabs, useReasonWords } from './automation-parts';
import { useAutomationAnalytics } from './use-automations';

const ExecutionsChart = dynamic(() => import('./ExecutionsChart').then((m) => m.ExecutionsChart), { ssr: false });

const percent = (v: number | null): string => (v === null ? '—' : `${v}%`);

export function AutomationAnalyticsView({ back }: { back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.automations');
    const [days, setDays] = useState<number>(30);
    const { data, error, isLoading } = useAutomationAnalytics(days);
    return (
        <DashboardLayout header={{ title: t('analytics.title'), description: t('analytics.description'), back }} data-testid="pm-automation-analytics">
            <AutomationsTabs />
            <div className="flex flex-wrap items-center gap-default">
                <ToggleGroup
                    ariaLabel={t('analytics.window')}
                    size="sm"
                    options={AUTOMATION_ANALYTICS_WINDOWS.map((d) => ({ value: String(d), label: t('analytics.days', { days: d }) }))}
                    selected={String(days)}
                    selectAction={(v) => setDays(Number(v))}
                />
                {data?.truncated && <p className="text-sm text-content-warning">{t('analytics.truncated')}</p>}
            </div>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('analytics.loadFailed')}
                </p>
            )}
            {data && <Figures data={data} />}
            <ExecutionsChart data={data} loading={isLoading && !data} failed={!!error} />
            {data && <RuleTables data={data} />}
        </DashboardLayout>
    );
}

function Figures({ data }: { data: AutomationAnalyticsData }) {
    const t = useTranslations('modules.pm.automations');
    const figures = [
        { key: 'rules', value: data.totalRules },
        { key: 'on', value: data.enabledRules },
        { key: 'held', value: data.heldRules },
        { key: 'executions', value: data.totalExecutions },
        { key: 'successRate', value: percent(data.successRate) },
        { key: 'failureRate', value: percent(data.failureRate) },
    ] as const;
    return (
        <section aria-labelledby="pm-automation-figures" className="space-y-default">
            <Heading level={2} id="pm-automation-figures">
                {t('analytics.figures.heading')}
            </Heading>
            <dl className="grid grid-cols-2 gap-default sm:grid-cols-3 lg:grid-cols-6" data-testid="pm-automation-figures">
                {figures.map((f) => (
                    <div key={f.key} className="rounded-md border border-border-subtle p-3">
                        <dt className="text-xs text-content-muted">{t(`analytics.figures.${f.key}`)}</dt>
                        <dd className="text-lg font-semibold text-content-emphasis">{f.value}</dd>
                    </div>
                ))}
            </dl>
            <p className="text-xs text-content-muted">{t('analytics.figures.ratesHint', { count: data.finishedExecutions })}</p>
        </section>
    );
}

function RuleTables({ data }: { data: AutomationAnalyticsData }) {
    const t = useTranslations('modules.pm.automations');
    const reasonWords = useReasonWords();
    const nameOf = (r: { name: string | null }) => r.name ?? t('analytics.tables.ruleGone');
    const tables = [
        {
            key: 'top',
            columns: [t('analytics.tables.rule'), t('analytics.tables.executions'), t('analytics.tables.failed'), t('analytics.tables.successRate')],
            rows: data.topRules.map((r) => [nameOf(r), r.count, r.failed, percent(r.successRate)] as const),
        },
        {
            key: 'slowest',
            columns: [t('analytics.tables.rule'), t('analytics.tables.average'), t('analytics.tables.finished')],
            rows: data.slowestRules.map((r) => [nameOf(r), t('analytics.tables.seconds', { seconds: Math.round(r.averageMs / 100) / 10 }), r.finished] as const),
        },
        { key: 'reasons', columns: [t('analytics.tables.code'), t('analytics.tables.count')], rows: data.reasons.map((r) => [reasonWords(r.code), r.count] as const) },
    ] as const;
    return (
        <div className="grid gap-section lg:grid-cols-3">
            {tables.map((table) => (
                <section key={table.key} aria-labelledby={`pm-automation-${table.key}`} className="space-y-default">
                    <Heading level={2} id={`pm-automation-${table.key}`}>
                        {t(`analytics.tables.${table.key}`)}
                    </Heading>
                    {table.rows.length === 0 ? <p className="text-sm text-content-muted">{t('analytics.tables.empty')}</p> : <FiguresTable caption={t(`analytics.tables.${table.key}`)} columns={table.columns} rows={table.rows} />}
                </section>
            ))}
        </div>
    );
}
