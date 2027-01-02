'use client';

/**
 * What keeps a line from being signed (Inflect Business P18), each cause once:
 * the records it names, and where to go to clear it.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ERP_CLOSE_PENDING_CODES } from '@/lib/erp/close/codes';
import {
    CLOSE_BALANCE_KINDS,
    closeBlockerKey,
    closeBlockerPlace,
    closeCodeKey,
    closeMoney,
    groupBlockers,
    type CloseBlockerPlace,
    type CloseBlockerWire,
} from '@/lib/erp/close/close-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';

/** A record as a person names it: codes inside a reference are put into words. */
export function useBlockerRef() {
    const t = useTranslations('modules');
    return (code: string, ref: string): string => {
        const [head, ...rest] = ref.split(' ');
        if (code === 'ITEM_PENDING') return `${t(`erp.close.pendingCode.${closeCodeKey(ERP_CLOSE_PENDING_CODES, head)}`)} ${rest.join(' ')}`.trim();
        if (code === 'NOT_REMEASURED') return `${t(`erp.close.balanceKind.${closeCodeKey(CLOSE_BALANCE_KINDS, head)}`)} ${rest.join(' ')}`.trim();
        if (['DRAFT_JOURNAL', 'BANK_MATCH_NOT_APPROVED', 'BANK_UNMATCH_NOT_APPROVED', 'STOCK_NOT_POSTED'].includes(code) && /^\d{4}-\d{2}-\d{2}$/.test(ref)) return formatDate(ref);
        if (code === 'ADJUSTMENT_NOT_DECIDED') return t('erp.close.entries.name', { no: ref });
        return ref;
    };
}

export function BlockerList({
    blockers,
    bookId,
    periodCode,
    currency,
    onTab,
}: {
    blockers: readonly CloseBlockerWire[];
    bookId: string;
    periodCode: string;
    /** The month's own, for a cause that says an amount. */
    currency: string;
    onTab: (tab: 'balances' | 'entries') => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const refText = useBlockerRef();
    const { tenantSlug } = useTenantContext();
    const base = `/t/${tenantSlug}/erp`;
    const book = `book=${encodeURIComponent(bookId)}`;
    const href: Readonly<Record<Exclude<CloseBlockerPlace, 'balances' | 'entries'>, string>> = {
        journals: `${base}/journals?${book}&status=DRAFT&period=${periodCode}`,
        bills: `${base}/bills?${book}`,
        vat: `${base}/tax?${book}&period=${periodCode}`,
        assets: `${base}/assets?${book}`,
        bank: `${base}/bank?${book}`,
        bankMatches: `${base}/bank/matches?${book}`,
        payroll: `${base}/hr/payroll?${book}&period=${periodCode}`,
    };
    return (
        <ul className="space-y-compact text-sm">
            {groupBlockers(blockers).map(({ code, refs, count, amountMinor }) => {
                const place = closeBlockerPlace(code);
                const text = (code === 'VAT_NOT_CLAIMED' || code === 'VAT_YEAR_NOT_IN_COST') && amountMinor === undefined
                    ? t('erp.close.vatClaimNotKnown')
                    : t(`erp.close.blocker.${closeBlockerKey(code)}`, amountMinor === undefined ? undefined : { amount: closeMoney(amountMinor, currency, locale) });
                const named = refs.map((ref) => refText(code, ref));
                return (
                    <li key={code} data-testid={`erp-close-blocker-${closeBlockerKey(code)}`} className="space-y-tight">
                        <p className="text-content-default">{text}</p>
                        {named.length > 0 && (
                            <p className="break-words text-content-muted">
                                {count > named.length
                                    ? t('erp.close.blockerNamedMore', { names: named.join(', '), more: count - named.length })
                                    : t('erp.close.blockerNamed', { names: named.join(', ') })}
                            </p>
                        )}
                        {named.length === 0 && count > 1 && <p className="text-content-muted">{t('erp.close.blockerCount', { count })}</p>}
                        {(place === 'balances' || place === 'entries') && (
                            <Button variant="ghost" size="sm" onClick={() => onTab(place)}>
                                {t(`erp.close.place.${place}`)}
                            </Button>
                        )}
                        {place && place !== 'balances' && place !== 'entries' && (
                            <Link href={href[place]} prefetch={false} className="text-content-emphasis underline">
                                {t(`erp.close.place.${place}`)}
                            </Link>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
