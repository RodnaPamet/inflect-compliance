'use client';

/**
 * Issue an entry's invoice through an accounting connection (Inflect Business
 * P07.3c over P07.3a). Finance chooses the book; once an entry's first
 * attempt has gone through one, that book is the only one offered, because
 * the server keeps the entry's issuer to it.
 *
 * The server writes the attempt before it sends anything and reads back what
 * the book holds, so the answer is the attempt as it settled: issued,
 * refused, not sent, or unknown. An unknown outcome is not a failure to
 * retry: the book may hold the invoice, so the dialog says to reconcile it
 * and the sheet blocks a new attempt. A lost answer is sent again only by the
 * person, under the SAME command id, which the server replays rather than
 * issue twice. One command id per opening.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import {
    issueBody,
    issueConnectionOptions,
    issueOutcomeOf,
    type ConnectionWire,
    type IntentWire,
    type IssueResultWire,
} from './finance-ui';

export function IssueInvoiceModal({
    intent,
    connections,
    open,
    onClose,
    onDone,
    onStale,
}: {
    intent: Pick<IntentWire, 'id' | 'version' | 'issuerConnectionId'>;
    /** The connections in use, or null while they are read. */
    connections: ConnectionWire[] | null;
    open: boolean;
    onClose: () => void;
    /** The attempt settled: the sheet reads the entry again and says how. */
    onDone: (outcome: ReturnType<typeof issueOutcomeOf>) => void;
    /** The entry changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [connectionId, setConnectionId] = useState<string | null>(null);
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-invoice-issue'));
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [unanswered, setUnanswered] = useState(false);
    const [wasOpen, setWasOpen] = useState(false);

    const options = useMemo(() => issueConnectionOptions(connections ?? [], intent.issuerConnectionId), [connections, intent.issuerConnectionId]);
    const choices: ComboboxOption[] = options.map((c) => ({
        value: c.id,
        label: t('crm.finance.issue.connectionOption', {
            label: c.connectionLabel,
            provider: t(`crm.settings.accounting.providerName.${c.provider}`),
        }),
    }));

    if (open && !wasOpen) {
        setWasOpen(true);
        setConnectionId(intent.issuerConnectionId);
        setCommandId(newQuoteCommandId('crm-invoice-issue'));
        setError(null);
        setUnanswered(false);
    }
    if (!open && wasOpen) setWasOpen(false);
    // The only book offered is chosen for the person.
    const chosen = connectionId ?? (options.length === 1 ? options[0].id : null);

    async function submit() {
        const built = issueBody(chosen, intent.version, commandId);
        if (!built.ok) {
            setError(t('crm.finance.issue.needConnection'));
            return;
        }
        setSending(true);
        setError(null);
        const result = await crmSend<IssueResultWire>(apiUrl(`/crm/finance/intents/${intent.id}/issue`), 'POST', built.body, t('crm.finance.issue.failed'));
        setSending(false);
        if (!result.ok) {
            // No answer, or the server failed: the request may have reached the book.
            // Sending again under the same command id replays it rather than issuing twice.
            setUnanswered(result.status === 0 || result.status >= 500);
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.finance.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone(issueOutcomeOf(result.body.attempt));
    }

    const title = t('crm.finance.issue.title');
    const description = t('crm.finance.issue.description');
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
                    {connections !== null && options.length === 0 ? (
                        intent.issuerConnectionId ? (
                            <InlineNotice variant="warning" id="crm-finance-issue-none">
                                {t('crm.finance.issue.issuerUnavailable')}
                            </InlineNotice>
                        ) : (
                            <InlineNotice variant="warning" id="crm-finance-issue-none" title={t('crm.finance.issue.noConnection')}>
                                {t('crm.finance.issue.noConnectionHint')}
                            </InlineNotice>
                        )
                    ) : (
                        <FormField label={t('crm.finance.issue.connection')} required description={t('crm.finance.issue.connectionHint')}>
                            <Combobox
                                hideSearch
                                id="crm-finance-issue-connection"
                                options={choices}
                                selected={choices.find((o) => o.value === chosen) ?? null}
                                setSelected={(o) => setConnectionId(o?.value ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <p className="text-sm text-content-muted">{t('crm.finance.issue.what')}</p>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-issue-error">
                            {error}
                        </p>
                    )}
                    {unanswered && (
                        <p className="text-sm text-content-muted" id="crm-finance-issue-unanswered">
                            {t('crm.finance.issue.unanswered')}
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
                        disabled={sending || options.length === 0}
                        loading={sending}
                        id="crm-finance-issue-confirm"
                    >
                        {unanswered ? t('crm.finance.issue.sendAgain') : t('crm.finance.issue.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
