'use client';

/**
 * One ERP journal (Inflect Business P15.3b).
 *
 *   Lines   every line: account, debit, credit, the document amount, its
 *           document and memo. A line opens its trace (drill-through).
 *   Source  the source event that posted the journal, when one did.
 *
 * The header carries only the steps the server would take from this person
 * (`can`): post or discard a draft, reverse a posted journal. A draft that
 * cannot be posted by this reader says why (`postBlock`). Every step names
 * the version on screen, so a journal changed meanwhile is refused and read
 * again rather than changed.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Send, Trash2, Undo2 } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { useToast } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ErpJournalAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import type { ErpJournalDetail } from '@/app-layer/usecases/erp/journals';
import { ERP_JOURNAL_STATUS_VARIANT, ledgerAmountText, type ErpJournalStatusValue, type Wire } from '@/lib/erp/ledger-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { JournalLinesTable } from './JournalLinesTable';
import { JournalSourcePanel } from './JournalSourcePanel';
import { JournalStepModal } from './JournalStepModal';
import { LineTraceSheet } from './LineTraceSheet';
import { ReverseJournalModal } from './ReverseJournalModal';

export type JournalDetailWire = Wire<ErpJournalDetail>;
type TabKey = 'lines' | 'source';

export function JournalClient({
    journal,
    book,
    can,
}: {
    journal: JournalDetailWire;
    book: { id: string; code: string; entityLabel: string };
    can: ErpJournalAffordances;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const [tab, setTab] = useState<TabKey>('lines');
    const [step, setStep] = useState<'post' | 'discard' | null>(null);
    const [reversing, setReversing] = useState(false);
    const [tracing, setTracing] = useState<string | null>(null);

    const title = journal.number === null ? t('erp.journal.titleDraft') : t('erp.journal.title', { number: journal.number });
    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('erp.journals.colStatus'),
            value: t(`erp.journals.status.${journal.status}`),
            variant: ERP_JOURNAL_STATUS_VARIANT[journal.status as ErpJournalStatusValue] ?? 'neutral',
            id: 'erp-journal-status',
        },
        { label: t('erp.journals.colKind'), value: t(`erp.journals.kind.${journal.kind}`) },
        { label: t('erp.journal.entryDate'), value: formatDate(journal.entryDate) },
        { label: t('erp.journal.period'), value: journal.periodCode },
        { label: t('erp.journal.total'), value: ledgerAmountText(journal.total, journal.currency, locale), id: 'erp-journal-total' },
    ];

    const actions =
        can.post || can.discard || can.reverse ? (
            <div className="flex flex-wrap gap-compact">
                {can.post && (
                    <Button variant="secondary" icon={<Send />} onClick={() => setStep('post')} id="erp-journal-post">
                        {t('erp.journal.post')}
                    </Button>
                )}
                {can.discard && (
                    <Button variant="secondary" icon={<Trash2 />} onClick={() => setStep('discard')} id="erp-journal-discard">
                        {t('erp.journal.discard')}
                    </Button>
                )}
                {can.reverse && (
                    <Button variant="secondary" icon={<Undo2 />} onClick={() => setReversing(true)} id="erp-journal-reverse">
                        {t('erp.journal.reverse')}
                    </Button>
                )}
            </div>
        ) : undefined;

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.journals.title'), href: `/t/${tenantSlug}/erp/journals?book=${book.id}` }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={actions}
            tabs={[
                { key: 'lines', label: t('erp.journal.tabLines'), count: journal.lines.length },
                { key: 'source', label: t('erp.journal.tabSource') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {can.postBlock && (
                    <InlineNotice variant="info" id="erp-journal-post-block">
                        {t(`erp.journal.postBlock.${can.postBlock}`)}
                    </InlineNotice>
                )}
                {journal.restricted && journal.status === 'DRAFT' && !can.postBlock && (
                    <InlineNotice variant="info" id="erp-journal-restricted">
                        {t('erp.journal.restricted')}
                    </InlineNotice>
                )}
                {journal.reversal && (
                    <p className="text-sm text-content-muted" id="erp-journal-reversed-by">
                        {t('erp.journal.reversedBy')}{' '}
                        <Link href={`/t/${tenantSlug}/erp/journals/${journal.reversal.id}`} prefetch={false} className="text-content-emphasis underline">
                            {t('erp.journal.openReversal')}
                        </Link>
                    </p>
                )}
                {journal.reversesJournalId && (
                    <p className="text-sm text-content-muted" id="erp-journal-reverses">
                        {t('erp.journal.reverses')}{' '}
                        <Link href={`/t/${tenantSlug}/erp/journals/${journal.reversesJournalId}`} prefetch={false} className="text-content-emphasis underline">
                            {t('erp.journal.openOriginal')}
                        </Link>
                    </p>
                )}
                {journal.memo && <p className="text-sm text-content-default">{journal.memo}</p>}
                {tab === 'lines' && <JournalLinesTable lines={journal.lines} periodCurrency={journal.currency} onTrace={setTracing} />}
                {tab === 'source' && <JournalSourcePanel source={journal.source} />}
            </div>

            {step && (
                <JournalStepModal
                    step={step}
                    journal={{ id: journal.id, version: journal.version }}
                    open
                    onClose={() => setStep(null)}
                    onDone={() => {
                        setStep(null);
                        router.refresh();
                    }}
                    onStale={() => {
                        toast.error(t('erp.journal.stale'));
                        setStep(null);
                        router.refresh();
                    }}
                />
            )}
            <ReverseJournalModal
                journal={{ id: journal.id, entryDate: journal.entryDate }}
                open={reversing}
                onClose={() => setReversing(false)}
                onDone={(reversalId) => {
                    setReversing(false);
                    router.push(`/t/${tenantSlug}/erp/journals/${reversalId}`);
                }}
            />
            {tracing && <LineTraceSheet lineId={tracing} onClose={() => setTracing(null)} />}
        </EntityDetailLayout>
    );
}
