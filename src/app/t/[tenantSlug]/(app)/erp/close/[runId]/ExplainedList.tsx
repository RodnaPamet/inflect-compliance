'use client';

/**
 * What a source knows of its own line that is no difference (Inflect Business
 * P26): goods that moved in the month and were valued in a later one, each by
 * its item, quantity and amount. The source names only the first ones and
 * says how many there are.
 */
import { useLocale, useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import type { CloseExplained } from '@/lib/erp/close/contract';
import { closeMoney } from '@/lib/erp/close/close-ui';

/** Every cause a line explains itself with (`erp.close.explained.<code>`). */
const CAUSES = ['STOCK_VALUED_LATER'] as const;

export function ExplainedList({ explained, itemCode, currency }: { explained: readonly CloseExplained[]; itemCode: string; currency: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    if (explained.length === 0) return null;
    const count = Math.max(...explained.map((e) => e.count));
    return (
        <div className="space-y-compact text-sm" data-testid={`erp-close-explained-${itemCode}`}>
            <p className="font-medium text-content-emphasis">{t('erp.close.explained.heading')}</p>
            <ul className="space-y-compact">
                {explained.map((e, at) => {
                    const facts = [e.quantity !== undefined && t('erp.close.explained.quantity', { quantity: e.quantity }), e.amountMinor !== undefined && closeMoney(e.amountMinor, currency, locale)];
                    return (
                        <ShadedRow as="li" key={`${e.code}:${e.ref ?? at}`} className="space-y-tight">
                            {e.ref && <p className="break-words text-content-emphasis">{e.ref}</p>}
                            <p className="tabular-nums text-content-default">{facts.filter(Boolean).join(' · ')}</p>
                            <p className="text-content-muted">{t(`erp.close.explained.${CAUSES.find((c) => c === e.code) ?? 'generic'}`)}</p>
                        </ShadedRow>
                    );
                })}
            </ul>
            {count > explained.length && <p className="text-content-muted">{t('erp.close.explained.more', { count })}</p>}
        </div>
    );
}
