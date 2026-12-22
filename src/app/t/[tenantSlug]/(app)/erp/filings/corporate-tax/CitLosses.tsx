'use client';

/** The losses of earlier years: what was open, what this year uses, what is left and until when (Inflect Business P19). */
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CitLossPlan, CitLossUse } from '@/lib/erp/cit/contract';
import { Fact, Section } from './fields';

export const CIT_LOSS_STATE_VARIANT: Readonly<Record<CitLossUse['state'], StatusBadgeVariant>> = {
    CARRIED: 'info', USED_UP: 'success', EXPIRED: 'neutral', RIGHT_LOST: 'neutral', ARISING: 'warning',
};
/** A frozen schedule may name a state this build does not know. */
const stateOf = (state: string): CitLossUse['state'] | 'generic' => (Object.hasOwn(CIT_LOSS_STATE_VARIANT, state) ? (state as CitLossUse['state']) : 'generic');

export function CitLosses({ losses, money, taxYear }: { losses: Pick<CitLossPlan, 'years' | 'deductedMinor' | 'capMinor'>; money: (minor: string) => string; taxYear: number }) {
    const t = useTranslations('modules.erp.corporateTax');
    return (
        <Section
            id="erp-cit-losses"
            title={t('losses.title')}
            description={losses.years.length > 0 ? t('losses.summary', { year: String(taxYear), deducted: money(losses.deductedMinor), cap: money(losses.capMinor) }) : undefined}
        >
            {losses.years.length === 0 ? (
                <InlineEmptyState title={t('losses.noLosses')} description={t('losses.noLossesHint')} />
            ) : (
                <ul className="space-y-compact">
                    {losses.years.map((l) => {
                        const state = stateOf(l.state);
                        return (
                            <ShadedRow as="li" key={l.year} className="space-y-compact">
                                <div className="flex flex-wrap items-center gap-compact text-sm">
                                    <span className="font-medium text-content-emphasis">{t('losses.of', { year: String(l.year) })}</span>
                                    <StatusBadge variant={state === 'generic' ? 'neutral' : CIT_LOSS_STATE_VARIANT[state]}>{t(`lossState.${state}`)}</StatusBadge>
                                </div>
                                <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                                    <Fact label={t('losses.opening')} value={money(l.openingMinor)} />
                                    <Fact label={t('losses.used')} value={money(l.usedMinor)} />
                                    <Fact label={t('losses.left')} value={money(l.leftMinor)} />
                                    <Fact label={t('losses.lastYear')} value={l.lastYear === null ? '—' : String(l.lastYear)} />
                                </dl>
                            </ShadedRow>
                        );
                    })}
                </ul>
            )}
        </Section>
    );
}
