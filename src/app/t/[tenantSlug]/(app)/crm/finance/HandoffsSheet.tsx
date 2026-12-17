'use client';

/**
 * Every handoff to finance's own invoicing system, newest first (Inflect
 * Business P07.1b): when it was made and by whom, how many instructions it
 * holds and their totals per currency, its file, and, opened, each entry it
 * took or left out, as the server stored it. An entry it took opens beside
 * the list, where finance attaches the invoice the instruction became.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { ChevronDown, ChevronRight, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { formatQuoteMinor } from '../quotes/quote-ui';
import { handoffDownloadPath, handoffListPath, type HandoffDetailWire, type HandoffWire } from './finance-ui';

const NO_FIRST_PAGE = { path: '', page: { items: [] as HandoffWire[], nextCursor: null } };

export function HandoffsSheet({
    memberName,
    onClose,
    onOpenIntent,
}: {
    memberName: (userId: string | null) => string | null;
    onClose: () => void;
    /** Open one entry of a handoff beside the list. */
    onOpenIntent: (intentId: string) => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const list = useCrmList<HandoffWire>(handoffListPath(), handoffListPath, NO_FIRST_PAGE);
    const [expanded, setExpanded] = useState<string | null>(null);
    const title = t('crm.finance.handoffs.title');

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('crm.finance.handoffs.description')} />
            <Sheet.Body>
                <div className="space-y-default" id="crm-finance-handoffs" data-testid="crm-finance-handoffs">
                    {list.failed && (
                        <InlineNotice variant="error" id="crm-finance-handoffs-error">
                            {t('crm.finance.handoffs.loadFailed')}
                        </InlineNotice>
                    )}
                    {!list.failed && list.rows.length === 0 && <p className="text-sm text-content-muted">{t('crm.finance.handoffs.noHandoffs')}</p>}
                    <ol className="space-y-compact" id="crm-finance-handoffs-list">
                        {list.rows.map((batch) => {
                            const open = expanded === batch.id;
                            return (
                                <ShadedRow as="li" key={batch.id} className="space-y-compact text-sm">
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <span className="font-semibold text-content-default">{batch.reference}</span>
                                        <span className="text-content-muted">
                                            {t('crm.finance.handoffs.madeBy', {
                                                when: formatDateTime(batch.createdAt),
                                                who: memberName(batch.createdByUserId) ?? t('crm.common.unknownMember'),
                                            })}
                                        </span>
                                    </div>
                                    <ul className="space-y-tight tabular-nums text-content-default">
                                        {batch.totals.map((total) => (
                                            <li key={total.currency}>
                                                {t('crm.finance.handoff.total', {
                                                    count: total.count,
                                                    gross: formatQuoteMinor(total.grossMinor, total.currency, locale),
                                                })}
                                            </li>
                                        ))}
                                    </ul>
                                    <div className="flex flex-wrap items-center gap-default">
                                        <a
                                            href={apiUrl(handoffDownloadPath(batch.id))}
                                            download
                                            className="inline-flex items-center gap-tight font-medium text-content-info hover:underline"
                                            id={`crm-finance-handoffs-download-${batch.id}`}
                                        >
                                            <Download className="size-4" aria-hidden="true" />
                                            {t('crm.finance.handoff.download', { reference: batch.reference })}
                                        </a>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            icon={open ? <ChevronDown /> : <ChevronRight />}
                                            onClick={() => setExpanded(open ? null : batch.id)}
                                            aria-expanded={open}
                                            aria-controls={`crm-finance-handoff-entries-${batch.id}`}
                                            id={`crm-finance-handoffs-toggle-${batch.id}`}
                                        >
                                            {open ? t('crm.finance.handoffs.hideEntries') : t('crm.finance.handoffs.showEntries')}
                                        </Button>
                                    </div>
                                    {open && <HandoffEntries batchId={batch.id} onOpenIntent={onOpenIntent} />}
                                </ShadedRow>
                            );
                        })}
                    </ol>
                    <LoadMoreFooter list={list} id="crm-finance-handoffs-more" />
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

/** One handoff's stored rows: the entries it took, and the ones it left out with why. */
function HandoffEntries({ batchId, onOpenIntent }: { batchId: string; onOpenIntent: (intentId: string) => void }) {
    const t = useCrmT();
    const locale = useLocale();
    const { data, error } = useTenantSWR<HandoffDetailWire>(`/crm/finance/handoffs/${batchId}`);
    if (error && !data) {
        return (
            <p className="text-sm text-content-error" role="alert">
                {t('crm.finance.handoffs.entriesFailed')}
            </p>
        );
    }
    if (!data) return <p className="text-sm text-content-muted">{t('crm.finance.handoffs.entriesLoading')}</p>;
    return (
        <ol className="space-y-tight" id={`crm-finance-handoff-entries-${batchId}`}>
            {data.rows.map((row) => (
                <li key={row.position} className="flex flex-wrap items-center gap-compact">
                    <span className="text-content-muted tabular-nums">{row.position}.</span>
                    {row.quoteReference !== null && row.revisionNumber !== null ? (
                        <span className="font-medium text-content-default">
                            {t('crm.finance.reference', { reference: row.quoteReference, revision: row.revisionNumber })}
                        </span>
                    ) : (
                        <span className="text-content-muted">{t('crm.finance.handoffs.unknownEntry')}</span>
                    )}
                    {row.outcome === 'INCLUDED' && row.grossMinor !== null && row.currency && (
                        <span className="tabular-nums text-content-default">{formatQuoteMinor(row.grossMinor, row.currency, locale)}</span>
                    )}
                    {row.outcome === 'EXCLUDED' && row.exclusionCode && (
                        <StatusBadge variant="warning" size="sm">
                            {t(`crm.finance.handoff.exclusion.${row.exclusionCode}`)}
                        </StatusBadge>
                    )}
                    {row.intentId && (
                        <Button variant="ghost" size="sm" onClick={() => onOpenIntent(row.intentId as string)} id={`crm-finance-handoff-open-${batchId}-${row.position}`}>
                            {t('crm.finance.handoffs.openEntry')}
                        </Button>
                    )}
                </li>
            ))}
        </ol>
    );
}
