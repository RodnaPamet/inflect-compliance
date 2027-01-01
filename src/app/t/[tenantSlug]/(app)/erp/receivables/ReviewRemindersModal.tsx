'use client';

/**
 * The reminders due today, each shown in full as the customer would read it
 * (Inflect Business P31). Only the ticked ones go, and a tick is for the text
 * that was read: once the text changes, the tick is gone. There is no way to
 * tick them all at once, on purpose. No e-mail leaves Inflect yet, and the
 * window says so.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useToast } from '@/components/ui/hooks';
import { remindersPath, sendRemindersPath, tickOf, type ReminderPreviewWire, type RemindersSentWire, type ReminderTextWire } from '@/lib/erp/collection-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useReceivableWords } from './use-receivable-words';

const NO_REFUSALS = {} as const;

export function ReviewRemindersModal({ bookId, today, onClose, onChanged }: { bookId: string; today: string; onClose: () => void; onChanged: () => void }) {
    const { t } = useReceivableWords();
    const toast = useToast();
    const act = useDocAct('erp-reminders', NO_REFUSALS);
    const [withCharges, setWithCharges] = useState(false);
    const [language, setLanguage] = useState<'bg' | 'en'>(useLocale() === 'en' ? 'en' : 'bg');
    const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
    const [changed, setChanged] = useState(0);
    // Not while it is being read: a text must not change under the reader's eyes.
    const { data, error, mutate } = useTenantSWR<ReminderPreviewWire>(remindersPath(bookId, today, withCharges), { revalidateOnFocus: false, revalidateOnReconnect: false });
    const due = data?.reminders ?? [];
    const ticked = due.filter((r) => ticks.has(tickOf(r)));
    const waiting = data?.waiting ?? 0;
    const finishing = ticked.length === 0 && waiting > 0;

    const tick = (r: ReminderTextWire, on: boolean) =>
        setTicks((before) => {
            const next = new Set(before);
            if (on) next.add(tickOf(r));
            else next.delete(tickOf(r));
            return next;
        });
    const send = async () => {
        setChanged(0);
        const done = await act.send<RemindersSentWire>(sendRemindersPath(bookId), {
            asOfDay: today,
            withLateCharges: withCharges,
            reminders: ticked.map(({ openItemId, stage, reviewHash }) => ({ openItemId, stage, reviewHash })),
        });
        if (!done) return;
        onChanged();
        const other = done.results.filter((r) => r.outcome === 'CHANGED').length;
        if (done.sent > 0) toast.success(t('erp.receivables.review.done', { count: done.sent }));
        if (other === 0) {
            if (done.sent === 0) toast.success(t('erp.receivables.review.nothingLeft'));
            onClose();
            return;
        }
        setChanged(other);
        setTicks(new Set());
        void mutate();
    };

    return (
        <ActModal
            id="erp-review-reminders"
            size="lg"
            title={t('erp.receivables.review.title')}
            description={t('erp.receivables.review.description', { day: formatDate(today) })}
            confirm={finishing ? t('erp.receivables.review.finish') : t('erp.receivables.review.send', { count: ticked.length })}
            act={act}
            onConfirm={() => void send()}
            onClose={onClose}
            disabled={!data?.can.send || (ticked.length === 0 && waiting === 0)}
        >
            {data && !data.deliveryActive && <InlineNotice variant="warning" id="erp-review-no-email">{t('erp.receivables.review.emailOff')}</InlineNotice>}
            {changed > 0 && <InlineNotice variant="warning" id="erp-review-changed">{t('erp.receivables.review.changed', { count: changed })}</InlineNotice>}
            {waiting > 0 && <InlineNotice variant="info" id="erp-review-waiting">{t('erp.receivables.review.waiting', { count: waiting })}</InlineNotice>}
            <div className="flex flex-wrap items-center justify-between gap-default">
                <label className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                    <Checkbox id="erp-review-charges" size="sm" checked={withCharges} disabled={act.saving} onCheckedChange={(v) => setWithCharges(v === true)} />
                    {t('erp.receivables.review.withCharges')}
                </label>
                <ToggleGroup
                    ariaLabel={t('erp.receivables.review.language')}
                    options={[
                        { value: 'bg', label: t('erp.receivables.review.bg'), id: 'erp-review-bg' },
                        { value: 'en', label: t('erp.receivables.review.en'), id: 'erp-review-en' },
                    ]}
                    selected={language}
                    selectAction={(v) => setLanguage(v === 'en' ? 'en' : 'bg')}
                />
            </div>
            {withCharges && <p className="text-sm text-content-muted">{t('erp.receivables.review.chargesHint')}</p>}
            {error ? (
                <InlineNotice variant="error" id="erp-review-error">{t('erp.inventory.loadFailed')}</InlineNotice>
            ) : !data ? (
                <p className="text-sm text-content-muted" role="status">{t('erp.inventory.loading')}</p>
            ) : due.length === 0 ? (
                <p className="text-sm text-content-muted" id="erp-review-empty">{t('erp.receivables.review.empty')}</p>
            ) : (
                <ul className="space-y-default" id="erp-review-list">
                    {due.map((r) => (
                        <ShadedRow as="li" key={`${r.openItemId}-${r.stage}`} className="space-y-tight">
                            <label className="flex cursor-pointer items-start gap-tight text-sm text-content-emphasis">
                                <Checkbox id={`erp-review-${r.openItemId}-${r.stage}`} size="sm" checked={ticks.has(tickOf(r))} disabled={act.saving} onCheckedChange={(v) => tick(r, v === true)} />
                                <span className="min-w-0 break-words">
                                    {t('erp.receivables.review.tick', { customer: r.customer?.name ?? '—', document: r.documentRef ?? t('erp.receivables.withoutReference'), stage: t(`erp.receivables.stage.${r.stage}`) })}
                                </span>
                            </label>
                            <div lang={language} className="space-y-tight break-words text-sm">
                                <p className="font-medium text-content-emphasis">{r.text[language].subject}</p>
                                <p className="whitespace-pre-line text-content-default">{r.text[language].body}</p>
                            </div>
                            {withCharges && r.chargesLeftOut && <p className="text-xs text-content-muted">{t(`erp.receivables.leftOut.${r.chargesLeftOut}`)}</p>}
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {data && data.changedSince > 0 && <p className="text-sm text-content-muted">{t('erp.receivables.review.changedSince', { count: data.changedSince })}</p>}
            {data?.truncated && <p className="text-sm text-content-muted">{t('erp.receivables.review.truncated')}</p>}
        </ActModal>
    );
}
