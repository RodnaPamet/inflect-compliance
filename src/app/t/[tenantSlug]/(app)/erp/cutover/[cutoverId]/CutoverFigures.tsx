'use client';

/** What was frozen (Inflect Business P27): the closing figures of ERP the people signed. */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { FIGURE_SECTIONS, figureFacts, type CutoverWire } from '@/lib/erp/cutover/cutover-ui';
import { Facts } from '../../_shared/RecordSheet';
import type { ClosePersonName } from '../../close/use-people';

export function CutoverFigures({ cutover, nameOf }: { cutover: CutoverWire; nameOf: ClosePersonName }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { figures } = cutover;
    const sections = useMemo(() => (figures ? FIGURE_SECTIONS.map((section) => ({ section, facts: figureFacts(section, figures[section]) })) : []), [figures]);
    if (!figures) return <EmptyState icon={BulletList} title={t('erp.cutover.figures.none')} description={t('erp.cutover.figures.noneDesc')} />;
    return (
        <div className="space-y-default">
            {cutover.frozenAt && (
                <InlineNotice variant="info" id="erp-cutover-frozen">
                    {t('erp.cutover.figures.frozen', { when: formatDateTime(cutover.frozenAt), who: nameOf(cutover.frozenByUserId, 'by') })}
                </InlineNotice>
            )}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {sections.map(({ section, facts }) => (
                    <Card key={section} className="space-y-default" data-testid={`erp-cutover-figures-${section}`}>
                        <Heading level={2}>{t(`erp.cutover.section.${section}`)}</Heading>
                        {facts.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('erp.cutover.figures.empty')}</p>
                        ) : (
                            <Facts
                                rows={facts.map((f) => [
                                    f.name ? `${t(`erp.cutover.figure.${f.label}`)} ${f.name}` : t(`erp.cutover.figure.${f.label}`),
                                    f.currency ? closeMoney(f.value, f.currency, locale) : f.value,
                                ] as const)}
                            />
                        )}
                    </Card>
                ))}
            </div>
            {cutover.freezeHash && (
                <p className="break-all text-xs text-content-muted" id="erp-cutover-hash">
                    {t('erp.cutover.figures.hash', { hash: cutover.freezeHash })}
                </p>
            )}
        </div>
    );
}
