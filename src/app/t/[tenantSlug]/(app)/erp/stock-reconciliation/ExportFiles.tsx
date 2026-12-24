'use client';

/**
 * The files of an export (Inflect Business P26): rows, totals and hash of
 * each, and of the list that names them all. Whoever receives a file works
 * its hash out again and compares. The links stand only once the server lets
 * the files be downloaded.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Download } from 'lucide-react';
import { CopyText } from '@/components/ui/copy-text';
import { ShadedRow } from '@/components/ui/shaded-row';
import { controlText, stockControlKey, stockExportFilePath, type StockExportWire } from '@/lib/erp/costing/check-ui';
import { fileSizeText } from '@/lib/erp/filing/packet-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { SheetSection } from '../_shared/RecordSheet';

const LINK = 'inline-flex min-h-11 items-center gap-tight whitespace-nowrap text-sm font-medium text-content-info hover:underline md:min-h-0';

export function ExportFiles({ item }: { item: StockExportWire }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const download = (kind: Parameters<typeof stockExportFilePath>[1]) =>
        item.can.download && (
            <a href={apiUrl(stockExportFilePath(item.id, kind))} className={LINK} id={`erp-stock-export-file-${kind}`}>
                <Download className="size-4" aria-hidden="true" />
                {t('erp.stockCheck.exports.download')}
            </a>
        );
    return (
        <SheetSection id="erp-stock-export-files" title={t('erp.stockCheck.exports.files')} hint={t(item.can.download ? 'erp.stockCheck.exports.filesDesc' : 'erp.stockCheck.exports.filesLocked')}>
            <ul className="space-y-compact">
                {item.files.map((f) => (
                    <ShadedRow as="li" key={f.kind} className="space-y-compact text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-compact">
                            <div className="min-w-0">
                                <p className="text-content-emphasis">{t(`erp.stockCheck.file.${f.kind}`)}</p>
                                <p className="break-all text-content-muted">
                                    {f.name} · {t('erp.stockCheck.exports.rows', { count: f.rows })} · {fileSizeText(f.byteLength, locale)}
                                </p>
                            </div>
                            {download(f.kind)}
                        </div>
                        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                            {Object.entries(f.controls).map(([name, value]) => (
                                <div key={name} className="flex flex-wrap justify-between gap-compact">
                                    <dt className="text-content-muted">{t(`erp.stockCheck.control.${stockControlKey(name)}`)}</dt>
                                    <dd className="tabular-nums text-content-default">{controlText(name, value, locale)}</dd>
                                </div>
                            ))}
                        </dl>
                        <CopyText value={f.sha256} label={t('erp.stockCheck.exports.copyHash')} className="break-all font-mono text-xs">
                            {f.sha256}
                        </CopyText>
                    </ShadedRow>
                ))}
                {item.manifestSha256 && (
                    <ShadedRow as="li" className="space-y-compact text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-compact">
                            <p className="min-w-0 text-content-emphasis">{t('erp.stockCheck.exports.manifestHash')}</p>
                            {download('manifest')}
                        </div>
                        <CopyText value={item.manifestSha256} label={t('erp.stockCheck.exports.copyHash')} className="break-all font-mono text-xs">
                            {item.manifestSha256}
                        </CopyText>
                    </ShadedRow>
                )}
            </ul>
        </SheetSection>
    );
}
