'use client';

/**
 * The advances of the year against the tax it turned out to owe, and what
 * next year's advances are, with the days they are declared and paid by
 * (Inflect Business P19).
 */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CIT_ADVANCE_PARTS } from '@/lib/erp/cit/cit-ui';
import { CIT_ADVANCE_REGIMES, type CitAdvanceCheck, type CitNextAdvances } from '@/lib/erp/cit/contract';
import { Fact, Section } from './fields';

const WHYS = ['NET_SALES', 'NEW_COMPANY', 'CHOSEN'] as const;

export function AdvanceCheck({ check, money }: { check: CitAdvanceCheck | null; money: (minor: string) => string }) {
    const t = useTranslations('modules.erp.corporateTax');
    if (!check) return null;
    const tooLow = !check.excessMinor.startsWith('-') && check.excessMinor !== '0';
    return (
        <Section id="erp-cit-advance-check" title={t('check.title')} description={t(tooLow ? 'check.tooLow' : 'check.enough')}>
            <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                <Fact label={t('check.tax')} value={money(check.taxMinor)} />
                <Fact label={t('check.determined')} value={money(check.determinedMinor)} />
                {tooLow && <Fact label={t('check.excess')} value={money(check.excessMinor)} />}
                {tooLow && <Fact label={t('check.interest')} value={t('check.days', { from: formatDate(check.interestFrom), to: formatDate(check.interestTo), count: check.interestDays })} />}
            </dl>
        </Section>
    );
}

export function NextAdvances({
    next,
    money,
    nextYear,
    onState,
}: {
    next: CitNextAdvances | null;
    money: (minor: string) => string;
    nextYear: string;
    /** Opens the figures next year's advances are worked out from, for whoever may state them. */
    onState?: () => void;
}) {
    const t = useTranslations('modules.erp.corporateTax');
    if (!next) {
        return (
            <Section
                id="erp-cit-next-advances"
                title={t('next.title', { year: nextYear })}
                action={
                    onState && (
                        <Button variant="secondary" size="sm" onClick={onState} id="erp-cit-next-advances-state">
                            {t('next.state')}
                        </Button>
                    )
                }
            >
                <InlineEmptyState title={t('next.noFigures')} description={t('next.noFiguresHint')} />
            </Section>
        );
    }
    const regime = CIT_ADVANCE_REGIMES.find((r) => r === next.regime);
    const why = WHYS.find((w) => w === next.why);
    const partName = (part: string) => {
        const known = CIT_ADVANCE_PARTS.find((p) => p === part);
        return known ? t(`part.${known}`) : part;
    };
    return (
        <Section id="erp-cit-next-advances" title={t('next.title', { year: String(next.year) })} description={[regime && t(`nextRegime.${regime}`), why && t(`next.why.${why}`)].filter(Boolean).join(' ')}>
            {next.regime !== 'NONE' && (
                <>
                    <dl className="grid grid-cols-2 gap-default md:grid-cols-3">
                        <Fact label={t('next.declare')} value={t('next.between', { from: formatDate(next.declareFrom), to: formatDate(next.declareBy) })} />
                        <Fact label={t('next.change')} value={formatDate(next.changeBy)} />
                    </dl>
                    <ul className="divide-y divide-border-subtle text-sm" aria-label={t('next.instalments')}>
                        {next.instalments.map((i) => (
                            <li key={i.part} className="flex flex-wrap items-baseline justify-between gap-compact py-2">
                                <span className="text-content-default">{partName(i.part)}</span>
                                <span className="text-content-muted">{t('next.payBy', { day: formatDate(i.dueDay) })}</span>
                                <span className="ml-auto whitespace-nowrap tabular-nums text-content-emphasis">{money(i.amountMinor)}</span>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </Section>
    );
}
