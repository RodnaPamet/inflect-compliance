'use client';

/** The documents behind one box (Inflect Business P17), from the decisions the package froze. */
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { taxMoney, type TaxBoxWire, type TaxPackageWire } from '@/lib/erp/tax-ui';

export function BoxSheet({ made, box, onClose }: { made: TaxPackageWire; box: string; onClose: () => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const read = useTenantSWR<TaxBoxWire>(`/erp/tax/packages/${made.id}/boxes/${box}`);
    const title = t('erp.taxPackage.boxTitle', { box });
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t(`erp.taxPackage.box.${box}`)} />
            <Sheet.Body>
                {read.error ? (
                    <InlineNotice variant="error">{t('erp.taxPackage.boxFailed')}</InlineNotice>
                ) : !read.data ? (
                    <p className="text-sm text-content-muted">{t('erp.tax.loading')}</p>
                ) : (
                    <div className="space-y-default" id="erp-tax-box-documents">
                        <p className="text-sm text-content-default">
                            {t('erp.taxPackage.boxSum', { count: read.data.rows.length, amount: taxMoney(read.data.amountMinor, made.currency, locale) })}
                        </p>
                        <ul className="space-y-compact text-sm">
                            {read.data.rows.map((row) => (
                                <ShadedRow as="li" key={row.entryId} className="flex flex-wrap items-baseline justify-between gap-compact">
                                    <span className="min-w-0 break-words text-content-default">
                                        <span className="font-mono text-content-emphasis">{row.documentNumber ?? t('erp.taxPackage.aDocument')}</span>
                                        {row.counterpartyName && ` ${row.counterpartyName}`}
                                        {row.documentDay && <span className="text-content-muted"> · {formatDate(row.documentDay)}</span>}
                                    </span>
                                    <span className="tabular-nums text-content-emphasis">{taxMoney(row.amountMinor, made.currency, locale)}</span>
                                </ShadedRow>
                            ))}
                        </ul>
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
