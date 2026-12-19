'use client';

/**
 * An order's delivery notes (Inflect Business P10.3b): each note fulfilment
 * issued for one of its deliveries, with its number, the template version and
 * language it was printed from, the delivery's date, when it was issued, the
 * SHA-256 of the PDF that was stored and a link to that PDF. The bytes served
 * are the stored ones, checked against that checksum before they are sent, so
 * the link opens exactly what was handed over. Nothing here issues or changes
 * a note: fulfilment issues one, once per delivery, and a note is never
 * rewritten.
 */
import { ExternalLink } from 'lucide-react';
import { CopyText } from '@/components/ui/copy-text';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { CrmDeliveryNoteView } from '@/app-layer/usecases/crm/delivery-note-views';
import { deliveryNoteDocumentPath, shortChecksum, type Wire } from '@/lib/crm/delivery-note/screens';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';

export type DeliveryNoteWire = Wire<CrmDeliveryNoteView>;

export function DeliveryNotesList({ notes, idPrefix = 'crm-order' }: { notes: readonly DeliveryNoteWire[]; idPrefix?: string }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    return (
        <section aria-labelledby={`${idPrefix}-notes-title`} className="space-y-default" id={`${idPrefix}-notes`}>
            <div className="space-y-tight">
                <Heading level={3} id={`${idPrefix}-notes-title`}>
                    {t('crm.deliveryNotes.list.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('crm.deliveryNotes.list.intro')}</p>
            </div>
            {notes.length === 0 ? (
                <p className="text-sm text-content-muted" id={`${idPrefix}-notes-none`}>
                    {t('crm.deliveryNotes.list.noneHint')}
                </p>
            ) : (
                <ol className="space-y-compact" id={`${idPrefix}-notes-list`}>
                    {notes.map((note) => (
                        <ShadedRow as="li" key={note.id} className="space-y-tight text-sm" id={`${idPrefix}-note-${note.id}`}>
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <span className="font-medium text-content-default">{note.noteReference}</span>
                                <a
                                    href={apiUrl(deliveryNoteDocumentPath(note.id))}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-tight text-sm font-medium text-content-info hover:underline"
                                    id={`${idPrefix}-note-open-${note.id}`}
                                >
                                    <ExternalLink className="size-4" aria-hidden="true" />
                                    {t('crm.deliveryNotes.list.open')}
                                </a>
                            </div>
                            <p className="text-xs text-content-muted">
                                {t('crm.deliveryNotes.list.printedFrom', {
                                    template: note.templateLabel,
                                    version: note.templateVersionNumber,
                                    language: t(`crm.quotes.locale.${note.locale}`),
                                })}
                            </p>
                            <p className="text-xs text-content-muted">
                                {t('crm.deliveryNotes.list.when', {
                                    delivered: formatDate(note.deliveredAt),
                                    issued: formatDateTime(note.issuedAt),
                                })}
                            </p>
                            <div className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
                                <span>{t('crm.deliveryNotes.list.checksum')}</span>
                                <CopyText value={note.sha256} label={t('crm.deliveryNotes.list.copyChecksum')}>
                                    <span className="font-mono">{shortChecksum(note.sha256)}</span>
                                </CopyText>
                            </div>
                        </ShadedRow>
                    ))}
                </ol>
            )}
        </section>
    );
}
