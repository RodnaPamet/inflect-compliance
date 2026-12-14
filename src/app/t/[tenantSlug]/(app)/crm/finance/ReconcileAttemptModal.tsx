'use client';

/**
 * Reconcile an issue attempt whose outcome is unknown, from the book
 * (Inflect Business P07.3c over P07.3a). The dialog shows what a search of
 * the book since the attempt finds: invoices carrying the attempt's tag, and
 * invoices with the entry's figures. Nothing is linked by itself: finance
 * names the invoice the attempt made, or records that it made none.
 *
 * The server decides from the book, never from what the dialog says: a link
 * is read back (its figures must be the entry's), an invoice without the
 * attempt's tag needs finance's note, and "not issued" stands only when a
 * complete search found neither the tag nor the figures (or finance writes
 * why another attempt is safe). Anything the book does not bear out comes
 * back unresolved, with its reason, and nothing is written. The dialog names
 * the attempt's version and one command id per opening.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor, newQuoteCommandId } from '../quotes/quote-ui';
import {
    attemptCandidatesPath,
    attemptOutcomeKey,
    candidateMayBeLinked,
    RECONCILE_NOT_ISSUED_REASON_VALUES,
    RECONCILE_UNRESOLVED_VALUES,
    reconcileBody,
    REFERENCE_NOTE_MAX,
    SEARCH_INCOMPLETE_VALUES,
    type AttemptWire,
    type CandidatesWire,
    type ReconcileChoice,
    type ReconcileResultWire,
} from './finance-ui';

const CHOICES: readonly ReconcileChoice[] = ['LINK', 'NOT_ISSUED'];
type Unresolved = { reason: string; conflictingIntentId: string | null };

export function ReconcileAttemptModal({
    intentId,
    attempt,
    connectionLabel,
    open,
    onClose,
    onDone,
    onStale,
    onOpenIntent,
}: {
    intentId: string;
    attempt: AttemptWire;
    /** The book the attempt went to, as finance knows it. */
    connectionLabel: string;
    open: boolean;
    onClose: () => void;
    /** Settled: the sheet reads the entry again and says how. */
    onDone: (outcome: 'LINKED' | 'NOT_ISSUED') => void;
    /** The attempt changed since it was read: the sheet reads it again. */
    onStale: () => void;
    /** Open the entry the named invoice is already on. */
    onOpenIntent: (intentId: string) => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const search = useTenantSWR<CandidatesWire>(open ? attemptCandidatesPath(intentId, attempt.id) : null);
    const [resolution, setResolution] = useState<ReconcileChoice | null>(null);
    const [externalReference, setExternalReference] = useState('');
    const [day, setDay] = useState('');
    const [reasonCode, setReasonCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-invoice-reconcile'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [unresolved, setUnresolved] = useState<Unresolved | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setResolution(null);
        setExternalReference('');
        setDay(attempt.dispatchedAt.slice(0, 10));
        setReasonCode(null);
        setNote('');
        setCommandId(newQuoteCommandId('crm-invoice-reconcile'));
        setError(null);
        setUnresolved(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const candidates = search.data?.candidates ?? [];
    const named = candidates.find((c) => c.externalId === externalReference.trim()) ?? null;
    // Only an invoice the search shows without the attempt's tag asks for a note here; the server reads any other.
    const untagged = named !== null && !named.tagged;
    const reasonOptions: ComboboxOption[] = RECONCILE_NOT_ISSUED_REASON_VALUES.map((r) => ({ value: r, label: t(`crm.finance.reconcile.notIssuedReason.${r}`) }));
    const outcomeKey = attemptOutcomeKey(attempt.outcomeCode);

    function choose(externalId: string) {
        setResolution('LINK');
        setExternalReference(externalId);
        setUnresolved(null);
    }

    async function submit() {
        const built = reconcileBody({ resolution, externalReference, day, untagged, reasonCode, note }, attempt, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.reconcile.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        setUnresolved(null);
        const result = await crmSend<ReconcileResultWire>(
            apiUrl(`/crm/finance/intents/${intentId}/reconcile`),
            'POST',
            built.body,
            t('crm.finance.reconcile.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.finance.reconcile.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        if (result.body.outcome === 'UNRESOLVED') {
            setUnresolved({ reason: result.body.reason, conflictingIntentId: result.body.conflictingIntentId });
            void search.mutate();
            return;
        }
        onDone(result.body.outcome);
    }

    const title = t('crm.finance.reconcile.title', { number: attempt.attemptNumber });
    const description = t('crm.finance.reconcile.description');
    const unresolvedKey =
        unresolved && (RECONCILE_UNRESOLVED_VALUES as readonly string[]).includes(unresolved.reason)
            ? `crm.finance.reconcile.unresolved.${unresolved.reason}`
            : null;
    const incomplete = search.data && !search.data.search.complete ? search.data.search.incompleteReason : null;
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm md:grid-cols-[auto_1fr]">
                        <dt className="text-content-muted">{t('crm.finance.attempt.book')}</dt>
                        <dd>{connectionLabel}</dd>
                        <dt className="text-content-muted">{t('crm.finance.attempt.sent')}</dt>
                        <dd>{formatDateTime(attempt.dispatchedAt)}</dd>
                        <dt className="text-content-muted">{t('crm.finance.attempt.tag')}</dt>
                        <dd>
                            <code className="text-xs" id="crm-finance-reconcile-tag">
                                {attempt.attemptReference}
                            </code>
                        </dd>
                        {outcomeKey && (
                            <>
                                <dt className="text-content-muted">{t('crm.finance.attempt.why')}</dt>
                                <dd>{t(outcomeKey)}</dd>
                            </>
                        )}
                    </dl>

                    <section aria-labelledby="crm-finance-reconcile-search-title" className="space-y-compact">
                        <p className="text-sm font-medium text-content-default" id="crm-finance-reconcile-search-title">
                            {t('crm.finance.reconcile.searchTitle')}
                        </p>
                        {!search.data && !search.error && <p className="text-sm text-content-muted">{t('crm.finance.reconcile.searching')}</p>}
                        {search.error && !search.data && (
                            <InlineNotice variant="error" id="crm-finance-reconcile-search-error">
                                {t('crm.finance.reconcile.searchFailed')}
                            </InlineNotice>
                        )}
                        {search.data && (
                            <>
                                <p className="text-xs text-content-muted" id="crm-finance-reconcile-searched">
                                    {t('crm.finance.reconcile.searched', {
                                        from: formatDateTime(search.data.search.from),
                                        when: formatDateTime(search.data.search.checkedAt),
                                    })}
                                </p>
                                {incomplete && (SEARCH_INCOMPLETE_VALUES as readonly string[]).includes(incomplete) && (
                                    <InlineNotice variant="warning" id="crm-finance-reconcile-incomplete">
                                        {t(`crm.finance.reconcile.searchIncomplete.${incomplete}`)}
                                    </InlineNotice>
                                )}
                                {candidates.length === 0 ? (
                                    <p className="text-sm text-content-muted" id="crm-finance-reconcile-none">
                                        {search.data.search.complete ? t('crm.finance.reconcile.noneFound') : t('crm.finance.reconcile.noneRead')}
                                    </p>
                                ) : (
                                    <ol className="space-y-compact" id="crm-finance-reconcile-candidates">
                                        {candidates.map((c) => (
                                            <ShadedRow as="li" key={c.externalId} className="space-y-tight text-sm">
                                                <div className="flex flex-wrap items-center gap-compact">
                                                    <span className="font-medium text-content-default">
                                                        {t('crm.finance.reconcile.candidate', {
                                                            number: c.invoiceNumber ?? t('crm.finance.reconcile.noNumber'),
                                                            id: c.externalId,
                                                        })}
                                                    </span>
                                                    {c.grossMinor !== null && c.currency && (
                                                        <span className="tabular-nums text-content-muted">{formatQuoteMinor(c.grossMinor, c.currency, locale)}</span>
                                                    )}
                                                </div>
                                                <div className="flex flex-wrap items-center gap-compact">
                                                    {c.tagged && (
                                                        <StatusBadge variant="success" size="sm">
                                                            {t('crm.finance.reconcile.tagged')}
                                                        </StatusBadge>
                                                    )}
                                                    <StatusBadge variant={c.matchesFigures ? 'success' : 'warning'} size="sm">
                                                        {c.matchesFigures ? t('crm.finance.reconcile.sameFigures') : t('crm.finance.reconcile.otherFigures')}
                                                    </StatusBadge>
                                                    {!c.sameCustomer && (
                                                        <StatusBadge variant="warning" size="sm">
                                                            {t('crm.finance.reconcile.otherCustomer')}
                                                        </StatusBadge>
                                                    )}
                                                    {c.linkedIntentId && (
                                                        <StatusBadge variant="neutral" size="sm">
                                                            {t('crm.finance.reconcile.onAnotherEntry')}
                                                        </StatusBadge>
                                                    )}
                                                </div>
                                                <div className="flex flex-wrap items-center gap-compact">
                                                    {candidateMayBeLinked(c) && (
                                                        <Button
                                                            variant="secondary"
                                                            size="sm"
                                                            onClick={() => choose(c.externalId)}
                                                            id={`crm-finance-reconcile-choose-${c.externalId}`}
                                                        >
                                                            {t('crm.finance.reconcile.choose')}
                                                        </Button>
                                                    )}
                                                    {c.linkedIntentId && (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={() => onOpenIntent(c.linkedIntentId as string)}
                                                            id={`crm-finance-reconcile-other-${c.externalId}`}
                                                        >
                                                            {t('crm.finance.invoice.openOther')}
                                                        </Button>
                                                    )}
                                                </div>
                                            </ShadedRow>
                                        ))}
                                    </ol>
                                )}
                            </>
                        )}
                    </section>

                    <FormField label={t('crm.finance.reconcile.decision')} required>
                        <RadioGroup
                            id="crm-finance-reconcile-resolution"
                            aria-label={t('crm.finance.reconcile.decision')}
                            className="space-y-1.5"
                            value={resolution ?? ''}
                            onValueChange={(v) => {
                                setResolution(v === 'LINK' || v === 'NOT_ISSUED' ? v : null);
                                setUnresolved(null);
                            }}
                        >
                            {CHOICES.map((c) => (
                                <label key={c} className="flex items-start gap-compact text-sm">
                                    <RadioGroupItem value={c} id={`crm-finance-reconcile-resolution-${c.toLowerCase()}`} size="sm" className="mt-0.5" />
                                    <span>
                                        <span className="block font-medium text-content-default">{t(`crm.finance.reconcile.choice.${c}`)}</span>
                                        <span className="block text-content-muted">{t(`crm.finance.reconcile.choiceHint.${c}`)}</span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    {resolution === 'LINK' && (
                        <>
                            <FormField label={t('crm.finance.reconcile.bookId')} required description={t('crm.finance.reconcile.bookIdHint')}>
                                <Input
                                    id="crm-finance-reconcile-reference"
                                    inputMode="numeric"
                                    value={externalReference}
                                    onChange={(e) => setExternalReference(e.target.value)}
                                    maxLength={18}
                                />
                            </FormField>
                            <FormField label={t('crm.finance.field.invoiceDate')} required>
                                <DatePicker
                                    id="crm-finance-reconcile-date"
                                    className="w-full"
                                    align="start"
                                    value={parseYMD(day)}
                                    onChange={(next) => setDay(toYMD(next) ?? '')}
                                    disabledDays={{ after: new Date() }}
                                />
                            </FormField>
                        </>
                    )}
                    {resolution === 'NOT_ISSUED' && (
                        <FormField label={t('crm.finance.reconcile.reason')} required>
                            <Combobox
                                hideSearch
                                id="crm-finance-reconcile-reason"
                                options={reasonOptions}
                                selected={reasonOptions.find((o) => o.value === reasonCode) ?? null}
                                setSelected={(o) => setReasonCode(o?.value ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <FormField
                        label={t('crm.finance.field.note')}
                        required={untagged || (resolution === 'NOT_ISSUED' && reasonCode === 'OTHER')}
                        description={
                            resolution === 'NOT_ISSUED' && reasonCode === 'OTHER'
                                ? t('crm.finance.reconcile.noteWhySafe')
                                : untagged
                                  ? t('crm.finance.reconcile.noteWhyThisOne')
                                  : undefined
                        }
                    >
                        <Textarea id="crm-finance-reconcile-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={REFERENCE_NOTE_MAX} />
                    </FormField>
                    {unresolved && (
                        <InlineNotice variant="warning" id="crm-finance-reconcile-unresolved">
                            {unresolvedKey ? t(unresolvedKey) : t('crm.finance.reconcile.unresolvedOther')}
                        </InlineNotice>
                    )}
                    {unresolved?.conflictingIntentId && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onOpenIntent(unresolved.conflictingIntentId as string)}
                            id="crm-finance-reconcile-conflict"
                        >
                            {t('crm.finance.invoice.openOther')}
                        </Button>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-reconcile-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-reconcile-confirm">
                        {t('crm.finance.reconcile.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
