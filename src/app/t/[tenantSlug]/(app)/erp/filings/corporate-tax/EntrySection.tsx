'use client';

/**
 * One kind of stated amount and its list (Inflect Business P19). An amount
 * is never edited: it is removed, which keeps it on record, and stated
 * again. Removing waits a few seconds with an Undo before it is sent.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CIT_MONTHS, citRemovePath, type CitEntryWire } from '@/lib/erp/cit/cit-ui';
import type { CitEntryKind } from '@/lib/erp/cit/contract';
import { isCitExpenseKind } from '@/lib/erp/cit/expense-tax';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CitPageProps } from './CorporateTaxClient';
import { Fact, Section } from './fields';
import { useCitPeople } from './use-cit-people';
import { useCitRefusal } from './use-cit-send';
import { useRowLabel } from './use-row-label';

export function EntrySection({ entryKind, data, tenantSlug, userId, canManage, money, open, refresh }: CitPageProps & { entryKind: CitEntryKind }) {
    const t = useTranslations('modules.erp.corporateTax');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const refusal = useCitRefusal();
    const labelOf = useRowLabel();
    const nameOf = useCitPeople(tenantSlug, userId);
    const triggerUndoToast = useToastWithUndo();
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [showRemoved, setShowRemoved] = useState(false);

    const all = data.entries.filter((e) => e.entryKind === entryKind);
    const active = all.filter((e) => e.entryStatus === 'ACTIVE' && !hidden.has(e.id));
    const removed = all.filter((e) => e.entryStatus !== 'ACTIVE');
    const titleOf = (e: CitEntryWire): string => {
        if (entryKind === 'EXPENSE_TAX') return isCitExpenseKind(e.entryCode) ? t(`expenseKind.${e.entryCode}`) : e.entryCode;
        if (entryKind === 'LOSS') return t('entry.lossOf', { year: e.entryCode });
        const month = CIT_MONTHS.find((m) => m === e.entryCode);
        if (entryKind === 'ADVANCE') return month ? t('entry.advanceFor', { month: t(`part.${month}`) }) : e.entryCode;
        return labelOf(e.entryCode);
    };

    const removeEntry = (entry: CitEntryWire) => {
        const show = () =>
            setHidden((prev) => {
                const next = new Set(prev);
                next.delete(entry.id);
                return next;
            });
        setHidden((prev) => new Set(prev).add(entry.id));
        triggerUndoToast({
            message: t('entry.removed', { name: titleOf(entry) }),
            undoMessage: t('entry.undo'),
            action: async () => {
                const result = await erpSend(apiUrl(citRemovePath(entry.id)), { expectedVersion: entry.version }, '');
                refresh();
                if (result.ok) return;
                // Shown as an error of the row it belongs to; the list is read again either way.
                throw new Error(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason, result.details));
            },
            undoAction: show,
            onError: (error) => {
                show();
                toast.error(error instanceof Error && error.message ? error.message : t('entry.removeFailed'));
            },
        });
    };

    const lineOf = (e: CitEntryWire, gone: boolean) => (
        <ShadedRow as="li" key={e.id} className="space-y-compact" data-testid={`erp-cit-entry-${e.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-compact text-sm">
                <div className="min-w-0 flex-1 basis-56">
                    <p className="break-words font-medium text-content-emphasis">{titleOf(e)}</p>
                    {entryKind === 'ADJUSTMENT' && <p className="text-xs text-content-muted">{t('entry.code', { code: e.entryCode })}</p>}
                    {gone && <StatusBadge variant="neutral">{t('entry.removedBadge')}</StatusBadge>}
                </div>
                <span className="whitespace-nowrap font-medium tabular-nums text-content-emphasis">{money(e.amountMinor)}</span>
                {canManage && !gone && (
                    <Button variant="ghost" size="sm" onClick={() => removeEntry(e)} aria-label={t('entry.removeNamed', { name: titleOf(e) })} data-testid={`erp-cit-remove-${e.id}`}>
                        {t('entry.remove')}
                    </Button>
                )}
            </div>
            {e.citExplanation && <p className="break-words text-sm text-content-default">{e.citExplanation}</p>}
            <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                {e.usedMinor !== null && <Fact label={t(entryKind === 'EXPENSE_TAX' ? 'expenseTax.less' : 'field.used')} value={money(e.usedMinor)} />}
                {e.occurredOn && <Fact label={t('field.occurredOn')} value={formatDate(e.occurredOn)} />}
                <Fact label={t('field.proofRef')} value={e.proofRef} />
                <Fact label={t('entry.statedBy')} value={t('entry.byOn', { name: nameOf(e.statedByUserId), day: formatDate(e.createdAt) })} />
                {gone && <Fact label={t('entry.removedBy')} value={e.removedAt ? t('entry.byOn', { name: nameOf(e.removedByUserId), day: formatDate(e.removedAt) }) : '—'} />}
            </dl>
        </ShadedRow>
    );

    return (
        <Section
            id={`erp-cit-entries-${entryKind}`}
            title={t(`entries.${entryKind}.title`)}
            description={t(`entries.${entryKind}.desc`)}
            action={
                canManage && data.rules ? (
                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => open({ kind: 'entry', entryKind })} id={`erp-cit-add-${entryKind}`}>
                        {t(`entries.${entryKind}.add`)}
                    </Button>
                ) : undefined
            }
        >
            {active.length === 0 ? (
                <InlineEmptyState title={t(`entries.${entryKind}.noEntries`)} description={t(`entries.${entryKind}.noEntriesHint`)} />
            ) : (
                <ul className="space-y-compact">{active.map((e) => lineOf(e, false))}</ul>
            )}
            {removed.length > 0 && (
                <>
                    <Button variant="ghost" size="sm" onClick={() => setShowRemoved((v) => !v)} aria-expanded={showRemoved} id={`erp-cit-removed-${entryKind}`}>
                        {showRemoved ? t('entry.hideRemoved') : t('entry.showRemoved', { count: removed.length })}
                    </Button>
                    {showRemoved && <ul className="space-y-compact">{removed.map((e) => lineOf(e, true))}</ul>}
                    {showRemoved && data.moreRemovedEntries && <p className="text-sm text-content-muted">{t('entry.moreRemoved')}</p>}
                </>
            )}
        </Section>
    );
}
