'use client';

/**
 * The PM module's settings, AI use (Islestone module 8.1c): how much AI the module used
 * in this workspace, month by month, by kind and by project, and what the plan includes
 * where it includes an amount. It is read and never set here: a budget for a project's
 * agents stands on the project's own page, which each name leads to. What is not in the
 * numbers is said under them, so that nobody takes them for the whole of the workspace.
 */
import { formatDateLong, formatMonthYear } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { TextLink } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { AI_USE_PROJECTS, type AiUseData, type AiUseLimit, type AiUseMonth } from '@/lib/pm/ai-use/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

const startOf = (month: string) => `${month}-01T00:00:00.000Z`;
/** A month inside a sentence: Bulgarian writes its name in lower case there. */
const monthInText = (month: string) => formatMonthYear(startOf(month)).replace(/^[А-Я]/, (first) => first.toLowerCase());

export function AiUseSettings({ back }: { back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.aiUse');
    const { data, error } = useTenantSWR<AiUseData>('/pm/ai-use');
    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-ai-use">
            {error && !data && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {data && (
                <>
                    <Limit limit={data.limit} />
                    {data.months.map((month, i) => (
                        <Month key={month.month} month={month} current={i === 0} />
                    ))}
                    <Card as="section" aria-labelledby="pm-ai-use-left-out" className="space-y-tight">
                        <Heading level={2} id="pm-ai-use-left-out">
                            {t('leftOut.title')}
                        </Heading>
                        <ul className="list-disc space-y-tight pl-5 text-sm text-content-muted">
                            <li>{t('leftOut.assistant')}</li>
                            <li>{t('leftOut.otherRuns')}</li>
                            <li>{t('leftOut.earlier', { month: monthInText(data.months.at(-1)!.month) })}</li>
                        </ul>
                    </Card>
                </>
            )}
        </DashboardLayout>
    );
}

function Limit({ limit }: { limit: AiUseLimit | null }) {
    const t = useTranslations('modules.pm.aiUse');
    const date = limit && formatDateLong(limit.renewsAt);
    return (
        <Card as="section" aria-labelledby="pm-ai-use-limit" className="space-y-tight">
            <Heading level={2} id="pm-ai-use-limit">
                {t('limit.title')}
            </Heading>
            <p className="text-sm">{limit ? t('limit.used', { used: limit.used, allowance: limit.allowance }) : t('limit.unlimited')}</p>
            {limit?.standing === 'NEAR' && <p className="text-sm text-content-emphasis">{t('limit.near', { date: date! })}</p>}
            {limit?.standing === 'USED_UP' && <p className="text-sm text-content-emphasis">{t('limit.usedUp', { date: date! })}</p>}
            <p className="text-sm text-content-muted">{t('limit.budgets')}</p>
        </Card>
    );
}

/** One line of a month: what, and how much. On a phone the amount goes under the name. */
const Line = ({ what, amount }: { what: ReactNode; amount: ReactNode }) => (
    <div className="flex flex-wrap items-baseline justify-between gap-x-default">
        <dt className="min-w-0 wrap-anywhere">{what}</dt>
        <dd className="text-content-muted tabular-nums">{amount}</dd>
    </div>
);

function Month({ month: { month, tokens, runs, answers, projects, otherProjects }, current }: { month: AiUseMonth; current: boolean }) {
    const t = useTranslations('modules.pm.aiUse');
    const tenantHref = useTenantHref();
    const id = `pm-ai-use-${month}`;
    const name = formatMonthYear(startOf(month));
    const unused = runs.count === 0 && answers.count === 0;
    return (
        <Card as="section" aria-labelledby={id} className="space-y-default">
            <div>
                <Heading level={2} id={id}>
                    {current ? t('month.soFar', { month: name }) : name}
                </Heading>
                <p className="text-sm text-content-emphasis">{unused ? t('month.unused') : t('month.total', { tokens })}</p>
            </div>
            {!unused && (
                <dl className="space-y-tight text-sm">
                    <Line what={t('month.runs')} amount={t('month.runsAmount', { tokens: runs.tokens, count: runs.count })} />
                    <Line what={t('month.answers')} amount={t('month.answersAmount', { tokens: answers.tokens, count: answers.count })} />
                </dl>
            )}
            {runs.count > 0 && (
                <div className="space-y-tight">
                    <Heading level={3} id={`${id}-projects`}>
                        {t('month.byProject')}
                    </Heading>
                    <dl aria-labelledby={`${id}-projects`} className="space-y-tight text-sm">
                        {projects.map((p) => (
                            <Line
                                key={p.id}
                                what={
                                    <ProjectName isPrivate={p.isPrivate}>
                                        <TextLink href={tenantHref(`/pm/projects/${encodeURIComponent(p.keyPrefix)}`)}>{p.name}</TextLink>
                                    </ProjectName>
                                }
                                amount={t('month.runsAmount', { tokens: p.tokens, count: p.count })}
                            />
                        ))}
                        {otherProjects && <Line what={t('month.otherProjects')} amount={t('month.runsAmount', { tokens: otherProjects.tokens, count: otherProjects.count })} />}
                    </dl>
                    {otherProjects && <p className="text-xs text-content-muted">{t('month.otherProjectsHint', { most: AI_USE_PROJECTS })}</p>}
                </div>
            )}
        </Card>
    );
}
