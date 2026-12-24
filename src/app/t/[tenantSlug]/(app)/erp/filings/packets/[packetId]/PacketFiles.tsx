'use client';

/**
 * The files of a packet (Inflect Business P19): what a person uploads at the
 * НАП portal. Each keeps the bytes the packet froze, and the server checks
 * them again before every download. Each file's own checksum is what the
 * person who uploads or signs it compares; the packet's is what was approved.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Download } from 'lucide-react';
import { CopyText } from '@/components/ui/copy-text';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { filingFilePath, type FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { fileSizeText } from '@/lib/erp/filing/packet-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function PacketFiles({ packet, mayDownload }: { packet: FilingPacketWire; mayDownload: boolean }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    if (packet.packetStatus === 'BUILDING' || packet.files.length === 0) {
        return <InlineEmptyState title={t('erp.filings.packet.noFiles')} description={t('erp.filings.packet.noFilesHint')} />;
    }
    return (
        <div className="space-y-default" id="erp-packet-files">
            <p className="text-sm text-content-muted">{t('erp.filings.packet.filesHint')}</p>
            {!mayDownload && <InlineNotice variant="info">{t('erp.filings.refusal.ERP_FILING_FILES_RESTRICTED')}</InlineNotice>}
            <ul className="space-y-compact">
                {packet.files.map((file) => {
                    const name = t(`erp.filings.file.${file.partKind}`);
                    return (
                        <ShadedRow as="li" key={file.partKind} padding="none">
                            <div className="flex flex-wrap items-center gap-x-default gap-y-tight p-3 text-sm">
                                {mayDownload ? (
                                    <a
                                        href={apiUrl(filingFilePath(packet.id, file.partKind))}
                                        className="inline-flex items-center gap-tight font-medium text-content-info hover:underline"
                                        aria-label={t('erp.filings.packet.download', { name })}
                                        id={`erp-packet-file-${file.partKind}`}
                                    >
                                        <Download className="h-4 w-4" aria-hidden="true" />
                                        {name}
                                    </a>
                                ) : (
                                    <span className="font-medium text-content-emphasis">{name}</span>
                                )}
                                <span className="text-content-muted">{fileSizeText(file.byteLength, locale)}</span>
                                <span className="text-content-muted">{t('erp.filings.packet.records', { count: file.recordCount })}</span>
                            </div>
                            {file.sha256 && (
                                <div className="flex flex-wrap items-center gap-x-compact px-3 pb-3 text-xs">
                                    <span className="text-content-muted">{t('erp.filings.packet.fileHash')}</span>
                                    <CopyText value={file.sha256} label={t('erp.filings.packet.fileHashOf', { name })} className="break-all font-mono" />
                                </div>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
            {packet.contentHash && (
                <div className="space-y-tight text-sm">
                    <p className="text-content-muted">{t('erp.filings.packet.contentHash')}</p>
                    <CopyText value={packet.contentHash} label={t('erp.filings.packet.contentHash')} className="break-all font-mono" />
                    <p className="text-content-muted">{t('erp.filings.packet.fileHashHint')}</p>
                </div>
            )}
        </div>
    );
}
