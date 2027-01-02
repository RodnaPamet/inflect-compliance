'use client';

/**
 * What an approved corporate tax packet froze (Inflect Business P19), for the
 * packet's own page. The content is whatever that packet stored: a version
 * or shape this build does not know is said, never shown in part.
 */
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { CIT_LEFT_OUT, readCitContent } from '@/lib/erp/cit/cit-ui';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { AdvanceCheck, NextAdvances } from './CitAdvances';
import { CitLosses } from './CitLosses';
import { CitRows } from './CitRows';
import { ExpenseTaxes } from './ExpenseTaxes';
import { Fact, Section } from './fields';

export function CitPacketContent({ content, currency }: { content: unknown; currency: string }) {
    const t = useTranslations('modules.erp.corporateTax');
    const locale = useLocale();
    const made = readCitContent(content);
    if (!made) {
        return (
            <InlineNotice variant="warning" id="erp-cit-packet-unknown" title={t('packet.unknown')}>
                {t('packet.unknownHint')}
            </InlineNotice>
        );
    }
    const money = (minor: string) => closeMoney(minor, currency || made.currency, locale);
    const { computation, form } = made;
    const overpaid = computation.balanceMinor.startsWith('-');
    return (
        <div className="space-y-section" id="erp-cit-packet">
            <InlineNotice variant="info" title={t('packet.notice')}>
                {t('packet.noticeHint')}
            </InlineNotice>
            <Section id="erp-cit-packet-figures" title={t('packet.title', { year: String(made.taxYear) })} description={made.entity}>
                <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                    <Fact label={t('kpi.accounting')} value={money(computation.accountingResultMinor)} />
                    <Fact label={t('kpi.taxResult')} value={money(computation.taxResultMinor)} />
                    <Fact label={t('kpi.taxDue')} value={money(computation.taxDueMinor)} />
                    <Fact label={overpaid ? t('kpi.overpaid') : t('kpi.toPay')} value={money(overpaid ? computation.balanceMinor.slice(1) : computation.balanceMinor)} />
                </dl>
                <p className="text-sm text-content-muted">
                    {form.published
                        ? t('rules.published', { number: form.number, year: String(form.year) })
                        : t('rules.notPublished', { number: form.number, year: String(form.year), rowsOf: String(form.rowNumbersOf) })}
                </p>
            </Section>
            <Section id="erp-cit-rows" title={t('rows.title')} description={t('rows.LOCKED')}>
                <CitRows rows={computation.rows} money={money} />
            </Section>
            <CitLosses losses={computation.losses} money={money} taxYear={made.taxYear} />
            {computation.expenseTaxes && <ExpenseTaxes taxes={computation.expenseTaxes} money={money} />}
            <AdvanceCheck check={computation.advanceCheck} money={money} />
            {computation.nextAdvances && <NextAdvances next={computation.nextAdvances} money={money} nextYear={String(made.taxYear + 1)} />}
            {made.notIncluded.length > 0 && (
                <Section id="erp-cit-packet-left-out" title={t('packet.leftOut')} description={t('packet.leftOutHint')}>
                    <ul className="list-disc space-y-tight pl-5 text-sm text-content-default">
                        {made.notIncluded.map((code) => {
                            const known = CIT_LEFT_OUT.find((c) => c === code);
                            return <li key={code}>{known ? t(`notIncluded.${known}`) : t('notIncluded.generic', { code })}</li>;
                        })}
                    </ul>
                </Section>
            )}
        </div>
    );
}
