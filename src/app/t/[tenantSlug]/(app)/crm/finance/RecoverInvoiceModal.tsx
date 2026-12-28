'use client';

/**
 * Record again the attempt of an invoice a database restore lost (Inflect
 * Business, P13 follow-up). The accounting book holds the invoice under an
 * attempt's tag, the restored database holds no such attempt, and CRM stays
 * held until it does.
 *
 * Finance says which entry the invoice belongs to. The entries offered are
 * those with the invoice's currency and gross, and none is chosen for the
 * person, not even a single one; one that cannot take it as it stands is
 * named with why. The server reads the invoice in the book again before it
 * records anything, and nothing is sent to the book.
 *
 * One command id per choice of invoice and entry, so a lost answer sent again
 * replays the first one, and another choice is another command.
 */
import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor, newQuoteCommandId } from '../quotes/quote-ui';
import {
    LOST_INVOICES_PATH,
    lostInvoiceKey,
    recoverableCandidates,
    recoveryBody,
    type IssueResultWire,
    type LostCandidateWire,
    type LostInvoicesWire,
    type LostInvoiceWire,
} from './finance-ui';

const newCommand = () => newQuoteCommandId('crm-invoice-recovery');

export function RecoverInvoiceModal({
    lost,
    open,
    onClose,
    onDone,
    onStale,
}: {
    lost: LostInvoicesWire;
    open: boolean;
    onClose: () => void;
    /** Recorded: the page opens the entry and reads the lists again. */
    onDone: (intentId: string) => void;
    /** An entry or an invoice changed since the list was read: the page reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [invoiceKey, setInvoiceKey] = useState<string | null>(null);
    const [intentId, setIntentId] = useState<string | null>(null);
    const [commandId, setCommandId] = useState<string>(newCommand);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [unanswered, setUnanswered] = useState(false);
    const [wasOpen, setWasOpen] = useState(false);

    function choose(nextInvoice: string | null, nextIntent: string | null) {
        setInvoiceKey(nextInvoice);
        setIntentId(nextIntent);
        setCommandId(newCommand());
        setError(null);
        setUnanswered(false);
    }
    if (open && !wasOpen) {
        setWasOpen(true);
        choose(null, null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const figures = (i: Pick<LostInvoiceWire, 'currency' | 'grossMinor'>) =>
        i.currency !== null && i.grossMinor !== null ? formatQuoteMinor(i.grossMinor, i.currency, locale) : t('crm.finance.recovery.noFigures');
    const invoiceOptions: ComboboxOption[] = lost.invoices.map((i) => ({
        value: lostInvoiceKey(i),
        label: t('crm.finance.recovery.invoiceOption', {
            number: i.invoiceNumber ?? t('crm.finance.reconcile.noNumber'),
            id: i.externalId,
            figures: figures(i),
            book: i.connectionLabel,
        }),
    }));
    // The only invoice is the one this is about, until the person chooses: a chosen one that a
    // re-read takes away leaves nothing chosen, never the invoice that is left.
    const only = invoiceKey === null && lost.invoices.length === 1 ? lost.invoices[0] : null;
    const invoice = only ?? lost.invoices.find((i) => lostInvoiceKey(i) === invoiceKey) ?? null;
    const candidates = useMemo(() => recoverableCandidates(invoice), [invoice]);
    const blocked = (invoice?.candidates ?? []).filter((c) => c.blocked !== null);
    const candidate = candidates.find((c) => c.intentId === intentId) ?? null;
    const nameOf = (c: LostCandidateWire) =>
        t('crm.finance.recovery.entryOption', { reference: c.quoteReference, revision: c.revisionNumber, buyer: c.buyerName });
    const entryOptions: ComboboxOption[] = candidates.map((c) => ({
        value: c.intentId,
        label: c.sameCustomer ? t('crm.finance.recovery.entrySameCustomer', { entry: nameOf(c) }) : nameOf(c),
    }));

    async function submit() {
        const built = recoveryBody(invoice, candidate, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.recovery.need.${built.missing}`));
            return;
        }
        setSending(true);
        setError(null);
        const result = await crmSend<IssueResultWire>(apiUrl(LOST_INVOICES_PATH), 'POST', built.body, t('crm.finance.recovery.failed'));
        setSending(false);
        if (!result.ok) {
            setUnanswered(result.status === 0 || result.status >= 500);
            const stale = result.reason === 'CRM_STALE_VERSION';
            setError(stale ? t('crm.finance.recovery.stale') : result.message);
            // Any other conflict (recorded meanwhile, held, released) is read again too.
            if (result.status === 409) onStale();
            return;
        }
        onDone(built.body.intentId);
    }

    const title = t('crm.finance.recovery.title');
    const description = t('crm.finance.recovery.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !sending) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {(lost.unreadBooks.length > 0 || lost.truncated) && (
                        <InlineNotice variant="warning" id="crm-finance-recovery-incomplete">
                            {t('crm.finance.recovery.incomplete')}
                        </InlineNotice>
                    )}
                    <FormField label={t('crm.finance.recovery.invoice')} required>
                        <Combobox
                            hideSearch
                            id="crm-finance-recovery-invoice"
                            options={invoiceOptions}
                            selected={invoiceOptions.find((o) => invoice !== null && o.value === lostInvoiceKey(invoice)) ?? null}
                            setSelected={(o) => choose(o?.value ?? null, null)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {invoice && (
                        <p className="break-words text-xs text-content-muted" id="crm-finance-recovery-tag">
                            {t('crm.finance.recovery.tag')} <code className="break-all">{invoice.attemptReference}</code>
                        </p>
                    )}
                    {invoice && candidates.length === 0 && (
                        <InlineNotice variant="warning" id="crm-finance-recovery-none">
                            {t('crm.finance.recovery.entryMissing')}
                        </InlineNotice>
                    )}
                    {candidates.length > 0 && (
                        <FormField label={t('crm.finance.recovery.entry')} required description={t('crm.finance.recovery.entryHint')}>
                            <Combobox
                                hideSearch
                                id="crm-finance-recovery-entry"
                                options={entryOptions}
                                selected={entryOptions.find((o) => o.value === candidate?.intentId) ?? null}
                                setSelected={(o) => choose(invoice ? lostInvoiceKey(invoice) : null, o?.value ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    {blocked.length > 0 && (
                        <ul className="space-y-tight text-sm text-content-muted" id="crm-finance-recovery-blocked">
                            {blocked.map((c) => (
                                <li key={c.intentId}>{t(`crm.finance.recovery.blocked.${c.blocked}`, { entry: nameOf(c) })}</li>
                            ))}
                        </ul>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-recovery-error">
                            {error}
                        </p>
                    )}
                    {unanswered && (
                        <p className="text-sm text-content-muted" id="crm-finance-recovery-unanswered">
                            {t('crm.finance.recovery.unanswered')}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={sending}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() => void submit()}
                        disabled={sending || candidates.length === 0}
                        loading={sending}
                        id="crm-finance-recovery-confirm"
                    >
                        {unanswered ? t('crm.finance.recovery.sendAgain') : t('crm.finance.recovery.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
