'use client';

/**
 * A status report's sections as they read (Islestone module 7.4b): the person's
 * text, or its editor in a draft, over what the figures say. The strings are
 * `reportDocument`'s, the same the PDF draws; the items are links.
 */
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';

import { ItemLine, ItemLink, Quiet, StatusSection } from '@/components/pm/status/StatusParts';
import { StatusBadge } from '@/components/ui/status-badge';
import { reportDocument, type ReportBlock, type ReportSection } from '@/lib/pm/status/report-document';
import type { StatusReportData, StatusReportSectionKey } from '@/lib/pm/status/report-types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

const BADGE = { raised: 'warning', clear: 'success', unknown: 'neutral' } as const;

function Block({ block, sectionTitle }: { block: ReportBlock; sectionTitle: string }) {
    const title = block.title;
    return (
        <div className="space-y-tight">
            {title && (
                <div className="flex flex-wrap items-center gap-tight">
                    <Heading level={3}>{title}</Heading>
                    {block.reading && (
                        <StatusBadge variant={BADGE[block.reading.state]} tone="solid" size="sm">
                            {block.reading.label}
                        </StatusBadge>
                    )}
                </div>
            )}
            {block.says.map((sentence) => (
                <Quiet key={sentence}>{sentence}</Quiet>
            ))}
            {block.lines.length > 0 && (
                <ul aria-label={title ?? sectionTitle}>
                    {block.lines.map(({ item, note, beside }) => (
                        <ItemLine key={item.workItemId} item={item} note={note}>
                            {beside && (
                                <div className="text-xs text-content-muted">
                                    <p>{beside.label}</p>
                                    {beside.items.length > 0 && (
                                        <ul className="space-y-tight pl-4" aria-label={`${item.key}: ${beside.label}`}>
                                            {beside.items.map((i) => (
                                                <li key={i.workItemId}>
                                                    <ItemLink item={i} />
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    {beside.more.map((more) => (
                                        <p key={more}>{more}</p>
                                    ))}
                                </div>
                            )}
                        </ItemLine>
                    ))}
                </ul>
            )}
            {block.more && <p className="text-xs text-content-muted">{block.more}</p>}
        </div>
    );
}

function Figures({ figures }: Pick<ReportSection, 'figures'>) {
    return (
        <dl className="grid grid-cols-2 gap-default md:grid-cols-3 xl:grid-cols-6">
            {figures.map(({ key, label, value }) => (
                <div key={key} className="rounded-lg border border-border-subtle p-3">
                    <dt className="text-xs text-content-muted">{label}</dt>
                    <dd className="text-2xl font-semibold tabular-nums text-content-emphasis" data-testid={`pm-report-figure-${key}`}>
                        {value}
                    </dd>
                </div>
            ))}
        </dl>
    );
}

export function ReportSections({ report, editor }: { report: StatusReportData; /** A draft's editor of one section's text; absent where the text is read. */ editor?: (key: StatusReportSectionKey, title: string) => ReactNode }) {
    const words = useTranslations('modules.pm');
    const t = useTranslations('modules.pm.statusReports');
    const sections = useMemo(() => reportDocument(report.sections, report.facts, (key, values) => words(key, values), (ymd) => formatDate(ymd)), [report, words]);
    return (
        <div className="space-y-default">
            {sections.map((s) => (
                <StatusSection key={s.key} title={s.title} level={2} count={s.count ?? null} testId={`pm-report-section-${s.key}`}>
                    {editor ? (
                        editor(s.key, s.title)
                    ) : s.text ? (
                        <>
                            <p className="whitespace-pre-wrap wrap-anywhere text-sm text-content-default">{s.text}</p>
                            {s.drafted && <p className="text-xs text-content-muted">{s.drafted}</p>}
                        </>
                    ) : (
                        s.blocks.length === 0 && <Quiet>{t('report.nothingWritten')}</Quiet>
                    )}
                    {s.figures.length > 0 && <Figures figures={s.figures} />}
                    {s.blocks.map((block, i) => (
                        <Block key={i} block={block} sectionTitle={s.title} />
                    ))}
                </StatusSection>
            ))}
        </div>
    );
}
