'use client';

/**
 * The source of one ERP journal (Inflect Business P15.3b): the system,
 * document, revision and effect of the source event that posted it. A
 * journal drafted by hand has none.
 */
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import type { JournalDetailWire } from './JournalClient';

export function JournalSourcePanel({ source }: { source: JournalDetailWire['source'] }) {
    const t = useTranslations('modules');
    if (!source) return <InlineEmptyState title={t('erp.journal.source.none')} />;
    const rows: Array<[string, string]> = [
        [t('erp.journal.source.system'), source.sourceSystem],
        [t('erp.journal.source.documentType'), source.documentType],
        [t('erp.journal.source.sourceId'), source.sourceId],
        [t('erp.journal.source.revision'), String(source.revision)],
        [t('erp.journal.source.effect'), source.effectType],
        [t('erp.journal.source.subledger'), source.subledger],
        [t('erp.journal.source.event'), source.eventId],
    ];
    return (
        <ShadedRow id="erp-journal-source">
            <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
            {rows.map(([label, value]) => (
                <div key={label} className="min-w-0">
                    <dt className="text-content-muted">{label}</dt>
                    <dd className="break-all text-content-default">{value}</dd>
                </div>
            ))}
            </dl>
        </ShadedRow>
    );
}
