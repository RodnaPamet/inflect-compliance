'use client';

/**
 * A service to an EU business is reported without VAT only while the
 * customer's VAT number holds (ЗДДС чл. 21 ал. 2). This shows how the number
 * stands in VIES now, offers another check, and takes where other proof is
 * kept when VIES does not confirm it. The server asks the same again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { vatChecksPath, type VatChecksWire } from '@/lib/erp/checks/checks-ui';
import { PARTY_PARAM } from '@/lib/erp/parties-ui';
import type { TaxSourceRow } from '@/lib/erp/tax-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { AskVies } from '../_parties/VatChecks';
import { VatStandingText } from '../_shared/VatCheckLine';

export type NumberStandingWord = NonNullable<TaxSourceRow['numberStanding']>;

/** The checks of the number a document was issued with, read only while a line rests on it. */
export function useNumberCheck(source: TaxSourceRow, asked: boolean) {
    const read = useTenantSWR<VatChecksWire>(asked && source.customerId ? vatChecksPath('CUSTOMER', source.customerId) : null);
    const held = read.data?.standings.find((s) => s.standing.number === source.counterparty.vatNumber) ?? null;
    const word: NumberStandingWord = held
        ? held.standing.state === 'UNCHECKED' ? (held.standing.unanswered ? 'UNKNOWN' : 'NONE') : held.standing.state
        : (source.numberStanding ?? 'NONE');
    return { word, held, mayAsk: Boolean(read.data?.can.ask), refresh: () => void read.mutate() };
}

export function NumberProof({ source, bookId, check, value, onChange }: {
    source: TaxSourceRow;
    bookId: string;
    check: ReturnType<typeof useNumberCheck>;
    value: string;
    onChange: (next: string) => void;
}) {
    const t = useTranslations('modules');
    const href = useTenantHref();
    const [asked, setAsked] = useState(0);
    const confirmed = check.word === 'VALID';
    return (
        <section className="space-y-compact" id="erp-tax-classify-number" aria-label={t('erp.tax.number.title')}>
            <p className="text-sm">{t('erp.tax.number.heading', { number: source.counterparty.vatNumber ?? '—' })}</p>
            {check.held ? <VatStandingText standing={check.held.standing} /> : <p className="text-sm text-content-muted">{t(`erp.tax.number.standing.${check.word}`)}</p>}
            {!confirmed && (
                <InlineNotice variant="warning" id="erp-tax-classify-number-open">
                    {t('erp.tax.number.notConfirmed')}
                </InlineNotice>
            )}
            <div className="flex flex-wrap items-center gap-compact">
                {check.mayAsk && check.held && (
                    <AskVies
                        key={asked}
                        id="erp-tax-classify-number"
                        registrationId={check.held.registrationId}
                        bookId={bookId}
                        onDone={() => {
                            setAsked((n) => n + 1);
                            check.refresh();
                        }}
                    />
                )}
                {source.customerId && (
                    <a
                        href={href(`/erp/customers?${new URLSearchParams({ [PARTY_PARAM.CUSTOMER]: source.customerId })}`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-content-emphasis underline"
                        id="erp-tax-classify-number-record"
                    >
                        {t('erp.tax.number.openRecord')}
                    </a>
                )}
            </div>
            <FormField label={t('erp.tax.number.proof')} description={t('erp.tax.number.proofHint')} required={!confirmed}>
                <Input id="erp-tax-classify-proof" value={value} onChange={(e) => onChange(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
        </section>
    );
}
