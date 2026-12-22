'use client';

/**
 * What a prepared SAF-T file holds (Inflect Business P19): what each part of
 * it adds up to beside what the books say, then how many records it carries.
 * It reads the packet as it was kept, so a part it does not know is left out
 * rather than guessed at.
 */
import { useLocale, useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { SAFT_COUNTS } from '@/lib/erp/saft/saft-ui';
import { Fact, Section } from './fields';
import { groupedTies, readSaftContent, tieFigure, type SaftTieWire } from './packet-content';

export function SaftPacketContent({ content, currency }: { content: unknown; currency: string }) {
    const t = useTranslations('modules.erp.saft');
    const locale = useLocale();
    const read = readSaftContent(content);
    if (!read) return <InlineEmptyState title={t('content.unread')} description={t('content.unreadDesc')} />;
    const differing = read.ties.filter((tie) => tie.file !== tie.books).length;
    const counts = SAFT_COUNTS.filter((c) => read.counts[c] !== undefined);
    const tieRow = (tie: SaftTieWire & { known: string | null }) => {
        const agrees = tie.file === tie.books;
        return (
            <ShadedRow as="li" key={tie.code} className="space-y-tight" data-testid={`erp-saft-tie-${tie.code}`}>
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <span className="min-w-0 font-medium text-content-emphasis">{tie.known ? t(`tie.${tie.known}` as Parameters<typeof t>[0]) : t('content.otherTie')}</span>
                    <StatusBadge variant={agrees ? 'success' : 'error'}>{t(agrees ? 'content.agrees' : 'content.differs')}</StatusBadge>
                </div>
                <dl className="grid grid-cols-2 gap-default tabular-nums">
                    <Fact label={t('content.inFile')} value={tieFigure(tie.code, tie.file, currency, locale)} />
                    <Fact label={t('content.inBooks')} value={tieFigure(tie.code, tie.books, currency, locale)} />
                </dl>
            </ShadedRow>
        );
    };
    return (
        <div className="space-y-section" id="erp-saft-content">
            {!read.fileWritten ? (
                <InlineNotice variant="warning">{t('content.fileMissing')}</InlineNotice>
            ) : read.ties.length > 0 ? (
                <InlineNotice variant={differing > 0 ? 'error' : 'success'}>{differing > 0 ? t('content.someDiffer', { count: differing }) : t('content.allAgree')}</InlineNotice>
            ) : null}
            {groupedTies(read.ties).map(({ section, ties }) => (
                <Section key={section} id={`erp-saft-section-${section}`} title={t(`section.${section}`)}>
                    <ul className="space-y-compact text-sm">{ties.map(tieRow)}</ul>
                </Section>
            ))}
            {counts.length > 0 && (
                <Section id="erp-saft-counts" title={t('content.counts')}>
                    <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                        {counts.map((c) => (
                            <Fact key={c} label={t(`count.${c}`)} value={<span className="tabular-nums">{new Intl.NumberFormat(locale).format(read.counts[c])}</span>} />
                        ))}
                    </dl>
                </Section>
            )}
            {read.validation && (
                <Section id="erp-saft-check" title={t('content.check')} description={t(`content.checkOf.${read.validation}`)}>
                    <p className="text-sm text-content-muted">{t('file.notConfirmed')}</p>
                </Section>
            )}
        </div>
    );
}
