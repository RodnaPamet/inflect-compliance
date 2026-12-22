'use client';

/**
 * The exact files of a return (Inflect Business P17), each with its checksum.
 * The person who files uploads these in НАП's portal; a copy changed on the
 * way no longer matches its checksum.
 */
import { Download } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { CopyText } from '@/components/ui/copy-text';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import type { TaxPackageWire } from '@/lib/erp/tax-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function PackageFiles({ made, mayDownload }: { made: TaxPackageWire; mayDownload: boolean }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    return (
        <div className="space-y-default" id="erp-tax-package-files">
            <InlineNotice variant="info">{t('erp.taxPackage.files.upload')}</InlineNotice>
            {!mayDownload && <p className="text-sm text-content-muted">{t('erp.taxPackage.files.restricted')}</p>}
            <ul className="space-y-compact text-sm">
                {made.files.map((file) => (
                    <ShadedRow as="li" key={file.id} className="space-y-tight">
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <span className="font-medium text-content-emphasis">{t(`erp.taxPackage.file.${file.fileKind}`)}</span>
                            {mayDownload && (
                                <a
                                    href={apiUrl(`/erp/tax/packages/${made.id}/files/${file.fileKind}`)}
                                    className="inline-flex items-center gap-tight font-medium text-content-info hover:underline"
                                    aria-label={t('erp.taxPackage.files.downloadAria', { file: t(`erp.taxPackage.file.${file.fileKind}`) })}
                                    id={`erp-tax-file-${file.fileKind}`}
                                >
                                    <Download className="size-4" aria-hidden="true" />
                                    {t('erp.taxPackage.files.download')}
                                </a>
                            )}
                        </div>
                        <p className="text-content-muted">
                            {t('erp.taxPackage.files.size', { records: file.recordCount, bytes: new Intl.NumberFormat(locale).format(file.byteLength) })}
                        </p>
                        <div className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
                            <span>{t('erp.taxPackage.files.checksum')}</span>
                            <CopyText value={file.fileSha256} label={t('erp.taxPackage.files.copyChecksum')}>
                                <span className="break-all font-mono">{file.fileSha256}</span>
                            </CopyText>
                        </div>
                    </ShadedRow>
                ))}
            </ul>
        </div>
    );
}
