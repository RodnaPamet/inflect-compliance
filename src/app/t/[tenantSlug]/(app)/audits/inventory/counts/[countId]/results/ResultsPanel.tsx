'use client';

/**
 * WHAT A TEST COUNT FOUND (Infleqt Audit 7b-2): what the sample says, the lines with
 * their differences, the auditor's conclusion with its review, and the evidence. For
 * the desk: whoever counts reads the other page, which knows none of it.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { Heading } from '@/components/ui/typography';
import type { AttachmentView, CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import type { CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { firstGroup, type ResultGroup } from '@/lib/audit-inventory/result-groups';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useUploadSaved } from '@/lib/upload/use-upload-saved';

import { resultsPath, useCountWords } from '../../_components/count-ui';
import { AttachEvidence, AttachmentList } from './Attachments';
import { ConclusionSection } from './ConclusionSection';
import { ExportCount } from './ExportCount';
import { LineSheet } from './LineSheet';
import { OtherDraws } from './OtherDraws';
import { ResultLines } from './ResultLines';
import { newComparisonHref } from '../../../comparison/_components/comparison-ui';
import { SampleSays } from './SampleSays';
import { FollowUpDialog, useFollowUpDialog, useFollowUps } from '../../../_components/follow-ups';

export function ResultsPanel({ tenantSlug, count, onChanged, onPlaces }: { tenantSlug: string; count: CountView; onChanged: () => void; onPlaces: () => void }) {
    const words = useCountWords();
    const { t, tData } = words;
    const { data: results, error, mutate } = useTenantSWR<CountResultsView>(resultsPath(count.id), { keepPreviousData: false });
    /** Null: what the lines themselves ask for first. */
    const [chosen, setGroup] = useState<ResultGroup | null>(null);
    const [shown, setShown] = useState(1);
    const [openLine, setOpenLine] = useState<string | null>(null);
    const onResults = useCallback(
        (next: CountResultsView) => {
            void mutate(next, { revalidate: false });
            onChanged();
        },
        [mutate, onChanged],
    );
    const readAgain = useCallback(() => {
        void mutate();
        onChanged();
    }, [mutate, onChanged]);
    useUploadSaved((upload) => {
        if (upload.purpose === 'INVENTORY_COUNT_EVIDENCE' && upload.targetId === count.id) readAgain();
    });
    const show = (next: ResultGroup) => {
        setGroup(next);
        setShown(1);
    };
    const tFollowUp = useTranslations('auditInventoryExceptionLinks');
    const followUps = useFollowUps(count.audit.id);
    const dialog = useFollowUpDialog();
    const mayRaise = results?.can.record === true;
    const raise = useMemo(() => (mayRaise ? { countId: count.id, followUps, said: tFollowUp, onAsk: dialog.ask } : undefined), [mayRaise, count.id, followUps, tFollowUp, dialog.ask]);
    if (error && !results) {
        return (
            <InlineNotice variant="error" id="count-results-failed">
                {extractMutationError(error, tData('loadFailed'))}
            </InlineNotice>
        );
    }
    if (!results) return <Skeleton className="h-48" />;
    const at = { results, onResults, readAgain };
    const currency = count.list?.currency ?? null;
    const group = chosen ?? firstGroup(results.lines);
    const line = results.lines.find(({ id }) => id === openLine);
    const [attached, takenOff] = [results.attachments.filter((one) => one.takenOff === null), results.attachments.filter((one) => one.takenOff !== null)];
    const of = ({ entryId }: AttachmentView) => {
        const its = entryId === null ? undefined : results.lines.find(({ entries }) => entries.some(({ id }) => id === entryId));
        return its ? t('results.evidence.of', { name: its.name ?? its.code ?? '' }) : null;
    };
    return (
        <div className="space-y-section" id="count-results">
            {results.can.export && (
                <div className="flex flex-wrap gap-tight">
                    <ExportCount countId={count.id} />
                </div>
            )}
            <SampleSays
                results={results}
                currency={currency}
                onPlaces={onPlaces}
                compareHref={newComparisonHref(tenantSlug, count.audit.id, count.id)}
                onShow={(next) => {
                    show(next);
                    document.getElementById('count-result-lines')?.scrollIntoView({ block: 'start' });
                }}
            />
            <OtherDraws tenantSlug={tenantSlug} draws={results.otherDraws} />
            <ResultLines
                lines={results.lines}
                currency={currency}
                hasBook={count.list !== null}
                group={group}
                shown={shown}
                onGroup={show}
                onMore={() => setShown((now) => now + 1)}
                onOpen={setOpenLine}
                raise={raise}
            />
            {dialog.open && (
                <FollowUpDialog
                    kind={dialog.open.kind}
                    ask={dialog.open.ask}
                    proposedTitle={tFollowUp('proposed.COUNT_LINE', { count: dialog.open.ask.rows.length })}
                    onClose={dialog.close}
                    onRaised={followUps.readAgain}
                />
            )}
            <ConclusionSection at={at} counted={results.open.toCount === 0 && results.lines.length > 0} currency={currency} onOpen={setOpenLine} />
            <section className="space-y-default" aria-labelledby="count-evidence-heading" id="count-evidence">
                <Heading level={2} id="count-evidence-heading">
                    {t('results.evidence.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('results.evidence.text')}</p>
                {attached.length === 0 && <p className="text-sm text-content-muted">{t('results.evidence.none')}</p>}
                <AttachmentList at={at} attachments={attached} of={of} />
                <AttachEvidence at={at} entryId={null} id="count-attach" />
                {takenOff.length > 0 && (
                    <div className="space-y-tight" id="count-evidence-off">
                        <Heading level={3} className="text-sm">
                            {t('results.evidence.takenOffTitle')}
                        </Heading>
                        <AttachmentList at={at} attachments={takenOff} of={of} />
                    </div>
                )}
            </section>
            {line && (
                <LineSheet
                    key={line.id}
                    tenantSlug={tenantSlug}
                    line={line}
                    currency={currency}
                    at={at}
                    onClose={() => setOpenLine(null)}
                    onAsked={() => setOpenLine(null)}
                />
            )}
        </div>
    );
}
