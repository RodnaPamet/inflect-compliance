'use client';

/** Every submission of a packet (Inflect Business P19), newest first. */
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import type { FilingPacketDetailWire } from '@/lib/erp/filing/filing-ui';
import { AttemptCard } from './AttemptCard';

export function PacketSubmissions({
    detail,
    nameOf,
    onDone,
    onStale,
}: {
    detail: FilingPacketDetailWire;
    nameOf: (id: string | null, form?: 'alone' | 'by') => string;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    return (
        <div className="space-y-default" id="erp-packet-submissions">
            <p className="text-sm text-content-muted">{t('erp.filings.attempt.how')}</p>
            {detail.attempts.length === 0 && <InlineEmptyState title={t('erp.filings.attempt.none')} description={t('erp.filings.attempt.noneHint')} />}
            {detail.attempts.map((a) => (
                <AttemptCard key={a.id} attemptId={a.id} version={a.version} nameOf={nameOf} onDone={onDone} onStale={onStale} />
            ))}
        </div>
    );
}
