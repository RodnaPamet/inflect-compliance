'use client';

/**
 * The quote decisions that need more than a click (Inflect Business P06.3c):
 * an approver returning a revision to its seller (with a reason), a seller
 * recording the customer's refusal (with a reason) or the customer's
 * acceptance (how, when, who signed and the customer's reference).
 *
 * Every decision names the content hash of the revision on screen, so a
 * revision replaced meanwhile (another tab, another person) is refused, and
 * one command id per opening, kept across retries, so a decision sent twice
 * is recorded once. An acceptance moves no deal and issues no invoice.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import {
    instantOf,
    newQuoteCommandId,
    nowFields,
    QUOTE_ACCEPTANCE_METHOD_VALUES,
    QUOTE_DECLINE_REASON_VALUES,
    QUOTE_RETURN_REASON_VALUES,
    type QuoteDialogDecision,
} from './quote-ui';

interface Draft {
    reasonCode: string | null;
    note: string;
    method: string | null;
    day: string;
    time: string;
    signatoryName: string;
    reference: string;
}

function freshDraft(): Draft {
    const now = nowFields();
    return { reasonCode: null, note: '', method: null, day: now.day, time: now.time, signatoryName: '', reference: '' };
}

/** The decision body as the API takes it, or the key of what is missing. */
export function decisionBody(
    decision: QuoteDialogDecision,
    draft: Draft,
    expectedHash: string,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'reason' | 'method' | 'time' } {
    const note = draft.note.trim() ? { note: draft.note.trim() } : {};
    if (decision === 'ACCEPT') {
        if (!draft.method) return { ok: false, missing: 'method' };
        const at = instantOf(draft.day, draft.time);
        if (!at) return { ok: false, missing: 'time' };
        return {
            ok: true,
            body: {
                action: 'ACCEPT',
                expectedHash,
                commandId,
                ...note,
                acceptance: {
                    method: draft.method,
                    customerAcceptedAt: at,
                    ...(draft.signatoryName.trim() ? { signatoryName: draft.signatoryName.trim() } : {}),
                    ...(draft.reference.trim() ? { reference: draft.reference.trim() } : {}),
                },
            },
        };
    }
    if (!draft.reasonCode) return { ok: false, missing: 'reason' };
    return { ok: true, body: { action: decision, expectedHash, commandId, reasonCode: draft.reasonCode, ...note } };
}

export function QuoteDecisionModal({
    decision,
    revision,
    open,
    onClose,
    onDone,
}: {
    decision: QuoteDialogDecision;
    revision: { id: string; contentHash: string };
    open: boolean;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<Draft>(freshDraft);
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-quote-decision'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft(freshDraft());
        setCommandId(newQuoteCommandId('crm-quote-decision'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const reasons: readonly string[] = decision === 'RETURN' ? QUOTE_RETURN_REASON_VALUES : QUOTE_DECLINE_REASON_VALUES;
    const reasonOptions: ComboboxOption[] = reasons.map((r) => ({ value: r, label: t(`crm.quotes.reason.${decision}.${r}`) }));
    const methodOptions: ComboboxOption[] = QUOTE_ACCEPTANCE_METHOD_VALUES.map((m) => ({ value: m, label: t(`crm.quotes.acceptanceMethod.${m}`) }));
    const prefix = `crm-quote-${decision.toLowerCase()}`;

    async function submit() {
        const built = decisionBody(decision, draft, revision.contentHash, commandId);
        if (!built.ok) {
            setError(t(`crm.quotes.decision.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/quote-revisions/${revision.id}/decisions`), 'POST', built.body, t('crm.quotes.decision.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone();
    }

    const title = t(`crm.quotes.decision.${decision}.title`);
    const description = t(`crm.quotes.decision.${decision}.description`);
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {decision === 'ACCEPT' ? (
                        <>
                            <FormField label={t('crm.quotes.field.acceptanceMethod')} required>
                                <Combobox
                                    hideSearch
                                    id={`${prefix}-method`}
                                    options={methodOptions}
                                    selected={methodOptions.find((o) => o.value === draft.method) ?? null}
                                    setSelected={(o) => setDraft((d) => ({ ...d, method: o?.value ?? null }))}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                <FormField label={t('crm.quotes.field.acceptedOn')} required>
                                    <DatePicker
                                        id={`${prefix}-day`}
                                        className="w-full"
                                        align="start"
                                        value={parseYMD(draft.day)}
                                        onChange={(next) => setDraft((d) => ({ ...d, day: toYMD(next) ?? '' }))}
                                    />
                                </FormField>
                                <FormField label={t('crm.quotes.field.acceptedAt')} required>
                                    <Input
                                        id={`${prefix}-time`}
                                        type="time"
                                        value={draft.time}
                                        onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))}
                                    />
                                </FormField>
                                <FormField label={t('crm.quotes.field.signatory')}>
                                    <Input
                                        id={`${prefix}-signatory`}
                                        value={draft.signatoryName}
                                        onChange={(e) => setDraft((d) => ({ ...d, signatoryName: e.target.value }))}
                                        maxLength={200}
                                    />
                                </FormField>
                                <FormField label={t('crm.quotes.field.customerReference')} description={t('crm.quotes.decision.referenceHint')}>
                                    <Input
                                        id={`${prefix}-reference`}
                                        value={draft.reference}
                                        onChange={(e) => setDraft((d) => ({ ...d, reference: e.target.value }))}
                                        maxLength={200}
                                    />
                                </FormField>
                            </div>
                        </>
                    ) : (
                        <FormField label={t('crm.quotes.field.reason')} required>
                            <Combobox
                                hideSearch
                                id={`${prefix}-reason`}
                                options={reasonOptions}
                                selected={reasonOptions.find((o) => o.value === draft.reasonCode) ?? null}
                                setSelected={(o) => setDraft((d) => ({ ...d, reasonCode: o?.value ?? null }))}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <FormField label={t('crm.quotes.field.note')}>
                        <Textarea
                            id={`${prefix}-note`}
                            value={draft.note}
                            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                            rows={3}
                            maxLength={2000}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id={`${prefix}-error`}>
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id={`${prefix}-confirm`}>
                        {t(`crm.quotes.decision.${decision}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
