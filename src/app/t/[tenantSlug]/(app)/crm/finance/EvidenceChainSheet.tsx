'use client';

/**
 * The evidence chain of the finance entries (roadmap F5, first and second
 * gates): which handed-off, issuing, linked or in-review entries have a gap
 * in their record, grouped by the gap, each with its age (or, for an entry
 * that no longer reconciles with its accepted quote, "read now": that is a
 * reading of the present, not a clock) and a way to open the entry beside the
 * list, whose sheet shows the reconciliation in detail. Read-only: the sheet changes nothing, and the server
 * decides every gap (`src/lib/crm/invoice-evidence-chain.ts`).
 *
 * Four answers, each worded as itself: nothing to assess (no entry has been
 * taken by finance yet, never "no gaps"), a read that was cut (each one
 * named, and no entry listed, because a cut read can hide the row that
 * closes a gap), no gaps, and the gaps.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CRM_EVIDENCE_GAP_CODES, type CrmEvidenceGapCode } from '@/lib/crm/invoice-evidence-chain';
import { useCrmT } from '../_shared/use-crm-ui';
import { EVIDENCE_CHAIN_PATH, INTENT_STATUS_VARIANT, type EvidenceChainWire, type IntentStatusValue } from './finance-ui';

export function EvidenceChainSheet({
    onClose,
    onOpenIntent,
}: {
    onClose: () => void;
    /** Open one entry beside the list (`intent=<id>`). */
    onOpenIntent: (intentId: string) => void;
}) {
    const t = useCrmT();
    const title = t('crm.finance.evidenceChain.title');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('crm.finance.evidenceChain.description')} />
            <Sheet.Body>
                <div className="space-y-default" id="crm-finance-evidence-chain" data-testid="crm-finance-evidence-chain">
                    <EvidenceChainBody onOpenIntent={onOpenIntent} />
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

function EvidenceChainBody({ onOpenIntent }: { onOpenIntent: (intentId: string) => void }) {
    const t = useCrmT();
    const { data, error } = useTenantSWR<EvidenceChainWire>(EVIDENCE_CHAIN_PATH);

    if (error && !data) {
        return (
            <InlineNotice variant="error" id="crm-finance-evidence-chain-error">
                {t('crm.finance.evidenceChain.loadFailed')}
            </InlineNotice>
        );
    }
    if (!data) return <p className="text-sm text-content-muted">{t('crm.finance.evidenceChain.loading')}</p>;

    if (data.status === 'NOT_ASSESSED') {
        return (
            <InlineEmptyState
                title={t('crm.finance.evidenceChain.notAssessedTitle')}
                description={t('crm.finance.evidenceChain.notAssessedDesc')}
            />
        );
    }

    if (data.status === 'INCOMPLETE') {
        return (
            <InlineNotice variant="warning" title={t('crm.finance.evidenceChain.incompleteTitle')} id="crm-finance-evidence-chain-incomplete">
                <p>{t('crm.finance.evidenceChain.incompleteDesc')}</p>
                <ul className="mt-tight list-disc space-y-tight ps-5">
                    {data.cutReads.map((read) => (
                        <li key={read}>
                            {t('crm.finance.evidenceChain.cutRead', {
                                read: t(`crm.finance.evidenceChain.read.${read}`),
                                cap: data.caps[read],
                            })}
                        </li>
                    ))}
                </ul>
            </InlineNotice>
        );
    }

    const summary = t('crm.finance.evidenceChain.assessed', { count: data.assessed });
    const thresholds = t('crm.finance.evidenceChain.thresholds', {
        handoffDays: data.thresholds.handoffLinkDays,
        linkDays: data.thresholds.linkRecordDays,
    });

    if (data.gaps.length === 0) {
        return (
            <>
                <InlineEmptyState title={t('crm.finance.evidenceChain.noGapsTitle')} description={summary} />
                <p className="text-xs text-content-muted">{thresholds}</p>
            </>
        );
    }

    return (
        <>
            <p className="text-sm text-content-default" id="crm-finance-evidence-chain-summary">
                {summary} · {t('crm.finance.evidenceChain.gapCount', { count: data.gaps.length })}
            </p>
            <p className="text-xs text-content-muted">{thresholds}</p>
            {CRM_EVIDENCE_GAP_CODES.filter((code) => data.counts[code] > 0).map((code) => (
                <GapGroup key={code} code={code} gaps={data.gaps.filter((g) => g.code === code)} onOpenIntent={onOpenIntent} />
            ))}
        </>
    );
}

type GapWire = Extract<EvidenceChainWire, { status: 'COMPLETE' }>['gaps'][number];

function GapGroup({ code, gaps, onOpenIntent }: { code: CrmEvidenceGapCode; gaps: GapWire[]; onOpenIntent: (intentId: string) => void }) {
    const t = useCrmT();
    const headingId = `crm-finance-evidence-chain-${code}`;
    return (
        <section aria-labelledby={headingId} className="space-y-compact">
            <Heading level={3} id={headingId}>
                {t(`crm.finance.evidenceChain.code.${code}.title`)} ({gaps.length})
            </Heading>
            <p className="text-xs text-content-muted">{t(`crm.finance.evidenceChain.code.${code}.desc`)}</p>
            <ol className="space-y-compact">
                {gaps.map((gap) => (
                    <ShadedRow as="li" key={`${gap.intentId}-${gap.code}`} className="flex flex-wrap items-center gap-compact text-sm">
                        <span className="font-medium text-content-default">
                            {t('crm.finance.reference', { reference: gap.quoteReference, revision: gap.revisionNumber })}
                        </span>
                        <StatusBadge variant={INTENT_STATUS_VARIANT[gap.status as IntentStatusValue] ?? 'neutral'} size="sm">
                            {t(`crm.finance.status.${gap.status}`)}
                        </StatusBadge>
                        <span className="text-content-muted">
                            {gap.code === 'REVISION_NOT_RECONCILED'
                                ? t('crm.finance.evidenceChain.readNow')
                                : t('crm.finance.evidenceChain.age', { days: gap.ageDays, since: formatDate(gap.since) })}
                        </span>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="ms-auto"
                            onClick={() => onOpenIntent(gap.intentId)}
                            id={`crm-finance-evidence-chain-open-${gap.code}-${gap.intentId}`}
                        >
                            {t('crm.finance.evidenceChain.openEntry')}
                        </Button>
                    </ShadedRow>
                ))}
            </ol>
        </section>
    );
}
