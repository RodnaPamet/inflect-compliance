'use client';

/** Every step recorded on a submission (Inflect Business P19): when, by whom, and the evidence kept for it. */
import { useTranslations } from 'next-intl';
import { Heading } from '@/components/ui/typography';
import type { FilingAttemptEventWire } from '@/lib/erp/filing/filing-ui';
import { attemptCodeKey } from '@/lib/erp/filing/packet-ui';
import { formatDateTime } from '@inflect/ui/lib/format-date';

const HASHES = ['signedSha256', 'timestampSha256', 'noticeSha256'] as const;

export function AttemptEvents({ events, nameOf }: { events: readonly FilingAttemptEventWire[]; nameOf: (id: string | null, form?: 'alone' | 'by') => string }) {
    const t = useTranslations('modules');
    return (
        <div className="space-y-compact">
            <Heading level={3}>{t('erp.filings.attempt.events')}</Heading>
            <ol className="space-y-compact text-sm">
                {events.map((e) => {
                    const codes = e.outcomeCodes.map((code: string) => {
                        const key = attemptCodeKey(code);
                        // A code НАП itself gave stays as it was written.
                        return key && e.eventKind !== 'REJECTED' ? t(`erp.filings.attemptCode.${key}`) : code;
                    });
                    const more = [
                        ...(e.eventKind === 'REJECTED' && codes.length > 0 ? [`${t('erp.filings.attempt.codes')}: ${codes.join(', ')}`] : codes),
                        ...(e.incomingNumber ? [`${t('erp.filings.attempt.incomingNumber')}: ${e.incomingNumber}`] : []),
                        ...(e.acquisition && e.acquisition !== 'INFLECT' ? [t(`erp.taxPackage.acquisition.${e.acquisition}`)] : []),
                        ...(e.eventKind === 'OWNER_CHANGED' ? [nameOf(e.ownerUserId)] : []),
                    ];
                    return (
                        <li key={e.id} className="space-y-tight">
                            <p className="flex flex-wrap gap-x-default gap-y-tight">
                                <span className="text-content-muted">{formatDateTime(e.occurredAt)}</span>
                                <span className="font-medium text-content-default">{t(`erp.filings.attemptEvent.${e.eventKind}`)}</span>
                                <span className="text-content-muted">{nameOf(e.recordedByUserId)}</span>
                            </p>
                            {more.length > 0 && <p className="break-words text-content-muted">{more.join(', ')}</p>}
                            {HASHES.filter((h) => e[h]).map((h) => (
                                <p key={h} className="break-all text-xs text-content-muted">
                                    {t(`erp.filings.attempt.hash.${h}`)}: <span className="font-mono">{e[h]}</span>
                                </p>
                            ))}
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}
