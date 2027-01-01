'use client';

/**
 * The protocol a self-charged document is reported by. One issued in Inflect
 * is only shown, because the server takes its number and days from the
 * protocol itself. Without one, the bill it is issued from is linked, and a
 * protocol issued outside Inflect may still be typed in.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { TaxSourceRow } from '@/lib/erp/tax-ui';
import { DayField } from './fields';

export interface ProtocolDraft {
    number: string;
    day: string;
    taxPointDay: string;
}

export function ProtocolFields({ source, value, onChange }: { source: TaxSourceRow; value: ProtocolDraft; onChange: (patch: Partial<ProtocolDraft>) => void }) {
    const t = useTranslations('modules');
    const href = useTenantHref();
    if (source.protocol) {
        const { documentNumber, protocolDay, taxPointDay } = source.protocol;
        const facts = [
            [t('erp.tax.classify.protocolNumber'), documentNumber],
            [t('erp.tax.classify.taxPointDay'), formatDate(taxPointDay)],
            [t('erp.tax.classify.protocolDay'), formatDate(protocolDay)],
        ] as const;
        return (
            <div className="space-y-default" id="erp-tax-classify-protocol">
                <p className="text-sm text-content-muted">{t('erp.tax.classify.protocolIssued')}</p>
                <dl className="grid grid-cols-1 gap-compact md:grid-cols-3">
                    {facts.map(([label, text]) => (
                        <div key={label} className="space-y-tight">
                            <dt className="text-xs text-content-muted">{label}</dt>
                            <dd className="text-sm tabular-nums text-content-emphasis">{text}</dd>
                        </div>
                    ))}
                </dl>
            </div>
        );
    }
    const fromBill = source.sourceKind === 'SUPPLIER_BILL';
    return (
        <div className="space-y-default" id="erp-tax-classify-protocol">
            <p className="text-sm text-content-muted">
                {t(fromBill ? 'erp.tax.classify.protocolMissing' : 'erp.tax.classify.protocolHint')}{' '}
                {fromBill && (
                    <Link href={href(`/erp/bills/${source.sourceId}`)} prefetch={false} className="text-content-emphasis underline" id="erp-tax-classify-protocol-bill">
                        {t('erp.tax.classify.protocolBill')}
                    </Link>
                )}
            </p>
            <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                <FormField label={t('erp.tax.classify.protocolNumber')} required>
                    <Input
                        id="erp-tax-classify-protocol-number"
                        inputMode="numeric"
                        autoComplete="off"
                        value={value.number}
                        onChange={(e) => onChange({ number: e.target.value })}
                        maxLength={10}
                    />
                </FormField>
                <DayField
                    id="erp-tax-classify-tax-point"
                    label={t('erp.tax.classify.taxPointDay')}
                    value={value.taxPointDay}
                    onChange={(taxPointDay) => onChange({ taxPointDay })}
                />
                <DayField
                    id="erp-tax-classify-protocol-day"
                    label={t('erp.tax.classify.protocolDay')}
                    value={value.day}
                    onChange={(day) => onChange({ day })}
                    before={value.taxPointDay || source.taxPointDay}
                />
            </div>
        </div>
    );
}
