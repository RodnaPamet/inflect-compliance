'use client';

/** One worksheet of the activity report (Inflect Business P35.1): what stands in its way, and every figure by the survey's own code, to type into the agency's system. */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { statementCodeKey, statementLabel, statementThousands } from '@/lib/erp/statements/statements-ui';
import { ACTIVITY_FINDINGS, activityReportPath, type ActivityHeadWire, type ActivityReportWire } from '@/lib/erp/year-end/year-end-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { DialogProps } from './YearEndDialogs';

const SECTIONS = ['ASSETS', 'FUNDING', 'EXPENSES', 'INCOME'] as const;
type Figure = NonNullable<ActivityReportWire['content']>['figures'][number];

function FigureTable({ figures, year }: { figures: readonly Figure[]; year: number }) {
    const t = useTranslations('modules.erp.yearEnd');
    const locale = useLocale();
    return (
        <ul className="divide-y divide-border-subtle text-sm">
            <li className="grid grid-cols-[minmax(0,1fr)_5rem_5rem] gap-compact py-2 text-xs text-content-muted">
                <span>{t('activity.thousands')}</span>
                <span className="text-right">{year}</span>
                <span className="text-right">{year - 1}</span>
            </li>
            {figures.map((f) => (
                <li key={f.code} className="grid grid-cols-[minmax(0,1fr)_5rem_5rem] items-baseline gap-compact py-2" data-testid={`erp-year-end-code-${f.code}`}>
                    <span className="min-w-0 break-words text-content-default">
                        <span className="font-mono text-content-emphasis">{f.code}</span> {statementLabel(f.label, locale)}
                        {f.from === 'NOT_STATED' && <span className="block text-xs text-content-muted">{t('activity.notStated')}</span>}
                    </span>
                    <span className="text-right tabular-nums text-content-emphasis">{statementThousands(f.now, locale)}</span>
                    <span className="text-right tabular-nums text-content-muted">{statementThousands(f.before, locale)}</span>
                </li>
            ))}
        </ul>
    );
}

export function ActivitySheet({ bookId, row, onClose }: DialogProps & { row: ActivityHeadWire }) {
    const t = useTranslations('modules.erp.yearEnd');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [all, setAll] = useState(false);
    const path = activityReportPath(bookId, row.id);
    const { data, error } = useTenantSWR<ActivityReportWire>(path);
    const title = t('activity.worksheetNo', { number: row.revision });
    const content = data?.content ?? null;
    const shown = (content?.figures ?? []).filter((f) => all || f.now !== '0' || f.before !== '0');
    const columnWord = (column: string | undefined) => String(column === 'before' ? row.fiscalYear - 1 : row.fiscalYear);
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('activity.sheetDesc')} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-year-end-worksheet">
                    {error && <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>}
                    {!data && !error && <SkeletonCard lines={6} />}
                    {data?.integrity === 'ALTERED' && <InlineNotice variant="error">{t('activity.altered')}</InlineNotice>}
                    {data && data.findings.length > 0 && (
                        <section className="space-y-compact">
                            <Heading level={3}>{t('activity.findings')}</Heading>
                            <ul className="space-y-compact text-sm">
                                {data.findings.map((f, i) => (
                                    <li key={i} className="space-y-tight">
                                        <StatusBadge variant={f.severity === 'BLOCKER' ? 'error' : 'warning'}>{t(f.severity === 'BLOCKER' ? 'activity.stops' : 'activity.look')}</StatusBadge>
                                        <p className="break-words text-content-default">
                                            {t(`finding.${statementCodeKey(ACTIVITY_FINDINGS, f.code)}`, {
                                                code: f.subject ?? '', year: columnWord(f.values?.column), total: f.values?.total ?? '', stated: f.values?.stated ?? '', left: f.values?.left ?? '',
                                                right: f.values?.right ?? '', balance: f.values?.balance ?? '', income: f.values?.income ?? '',
                                            })}
                                        </p>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                    {content && (
                        <>
                            <div className="flex flex-wrap items-center gap-default">
                                <a href={apiUrl(`${path}/file?lang=${locale.startsWith('bg') ? 'bg' : 'en'}`)} className="text-sm font-medium text-content-info hover:underline" id="erp-year-end-worksheet-file">
                                    {t('activity.file')}
                                </a>
                                <Button variant="ghost" size="sm" id="erp-year-end-worksheet-all" aria-pressed={all} onClick={() => setAll((v) => !v)}>
                                    {t(all ? 'activity.filledOnly' : 'activity.showAll')}
                                </Button>
                            </div>
                            {content.priorYear === 'NONE' && <p className="text-sm text-content-muted">{t('activity.priorEmptyHint')}</p>}
                            {SECTIONS.map((section) => {
                                const own = shown.filter((f) => f.section === section);
                                return own.length === 0 ? null : (
                                    <section key={section} className="space-y-compact">
                                        <Heading level={3}>{t(`activity.section.${section}`)}</Heading>
                                        <FigureTable figures={own} year={content.fiscalYear} />
                                    </section>
                                );
                            })}
                            <section className="space-y-compact">
                                <Heading level={3}>{t('activity.leftOut')}</Heading>
                                <p className="text-sm text-content-muted">{t('activity.leftOutDesc')}</p>
                                <ul className="list-disc space-y-tight pl-5 text-sm text-content-default">
                                    {content.notIncluded.map((n) => (
                                        <li key={statementLabel(n, 'en')}>{statementLabel(n, locale)}</li>
                                    ))}
                                </ul>
                            </section>
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
