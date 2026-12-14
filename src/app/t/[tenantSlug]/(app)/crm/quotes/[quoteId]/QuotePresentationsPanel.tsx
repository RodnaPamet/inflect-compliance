'use client';

/**
 * How the current revision was presented (Inflect Business P06.3c), newest
 * first: the channel, when, to whom, who logged it and a note. The first
 * entry on an approved revision is also the step that made it PRESENTED.
 */
import { Presentation } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../../_shared/use-crm-ui';
import type { QuotePresentationWire } from '../quote-ui';

export function QuotePresentationsPanel({
    presentations,
    mayLog,
    memberName,
    onLog,
}: {
    presentations: readonly QuotePresentationWire[];
    mayLog: boolean;
    memberName: (userId: string | null) => string | null;
    onLog: () => void;
}) {
    const t = useCrmT();
    return (
        <section aria-labelledby="crm-quote-presentations-title" className="space-y-default" id="crm-quote-presentations">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3} id="crm-quote-presentations-title">
                    {t('crm.quotes.presentation.listTitle')}
                </Heading>
                {mayLog && (
                    <Button variant="secondary" size="sm" icon={<Presentation />} onClick={onLog} id="crm-quote-presentation-new">
                        {t('crm.quotes.presentation.new')}
                    </Button>
                )}
            </div>
            {presentations.length === 0 ? (
                <EmptyState title={t('crm.quotes.presentation.emptyTitle')} description={t('crm.quotes.presentation.emptyDesc')} />
            ) : (
                <ol className="space-y-compact" id="crm-quote-presentation-list">
                    {presentations.map((p) => (
                        <ShadedRow as="li" key={p.id} className="space-y-tight text-sm">
                            <p className="font-medium text-content-default">
                                {t(`crm.quotes.channel.${p.channel}`)} · {formatDateTime(p.presentedAt)}
                                {p.presentedToName ? ` · ${p.presentedToName}` : ''}
                            </p>
                            <p className="text-xs text-content-muted">
                                {t('crm.quotes.presentation.loggedBy', { who: memberName(p.recordedByUserId) ?? '', when: formatDateTime(p.createdAt) })}
                                {p.decisionId ? ` · ${t('crm.quotes.presentation.madePresented')}` : ''}
                            </p>
                            {p.note && <p className="whitespace-pre-wrap break-words text-content-default">{p.note}</p>}
                        </ShadedRow>
                    ))}
                </ol>
            )}
        </section>
    );
}
