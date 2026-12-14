'use client';

/**
 * Record what happened to an entry's invoice besides its balance, or retract
 * a fact recorded in error (Inflect Business P07.3c over P07.3b): that it was
 * delivered, voided, disputed, or that a dispute ended, each with when and a
 * code from the kind's own list.
 *
 * Only the kinds the server would take now are offered, by the same rule
 * (`recordableFactKinds`): a second void while one stands, a dispute opened
 * while one is open and a dispute closed while none is are not. A retraction
 * keeps the fact in the history and stops it counting. One command id per
 * opening, so a retry records once.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { formatDate } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import type { CrmInvoiceFactKind } from '@/lib/crm/invoice-status';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import { factBody, factCodeOptions, REFERENCE_NOTE_MAX, type FactResultWire, type FactWire, type RecordableFactKind } from './finance-ui';

/** Today in the reader's own calendar, as the picker's `YYYY-MM-DD`. */
function localToday(): string {
    const now = new Date();
    return toYMD(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))) ?? '';
}

/** A credit note number is one line of at most this many characters: the server's bound. */
const CREDIT_NOTE_MAX = 100;

export function InvoiceFactModal({
    intentId,
    kinds,
    retracts,
    open,
    onClose,
    onDone,
}: {
    intentId: string;
    /** The kinds the server would take now. */
    kinds: readonly RecordableFactKind[];
    /** The fact to retract, or null to record a new one. */
    retracts: FactWire | null;
    open: boolean;
    onClose: () => void;
    /** Recorded: the sheet reads the entry again. */
    onDone: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [kind, setKind] = useState<RecordableFactKind | null>(null);
    const [code, setCode] = useState<string | null>(null);
    const [day, setDay] = useState('');
    const [externalReference, setExternalReference] = useState('');
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-invoice-fact'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [openedFor, setOpenedFor] = useState<string | null>(null);

    const key = open ? `open:${retracts?.id ?? 'new'}` : null;
    if (key !== openedFor) {
        setOpenedFor(key);
        if (key) {
            setKind(retracts ? null : kinds.length === 1 ? kinds[0] : null);
            setCode(null);
            setDay(localToday());
            setExternalReference('');
            setNote('');
            setCommandId(newQuoteCommandId('crm-invoice-fact'));
            setError(null);
        }
    }

    const codeKind: CrmInvoiceFactKind | null = retracts ? 'RETRACTED' : kind;
    const codeOptions: ComboboxOption[] = factCodeOptions(codeKind).map((c) => ({ value: c, label: t(`crm.finance.fact.code.${codeKind}.${c}`) }));

    async function submit() {
        const built = factBody({ kind, code, day, externalReference, note }, retracts?.id ?? null, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.fact.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<FactResultWire>(apiUrl(`/crm/finance/intents/${intentId}/facts`), 'POST', built.body, t('crm.finance.fact.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone();
    }

    const title = retracts ? t('crm.finance.fact.retractTitle') : t('crm.finance.fact.recordTitle');
    const description = retracts ? t('crm.finance.fact.retractDescription') : t('crm.finance.fact.recordDescription');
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
                    {retracts ? (
                        <p className="text-sm text-content-default" id="crm-finance-fact-retracting">
                            {t('crm.finance.fact.retracting', {
                                fact: t(`crm.finance.fact.kind.${retracts.kind}`),
                                code: t(`crm.finance.fact.code.${retracts.kind}.${retracts.code}`),
                                date: formatDate(retracts.occurredAt),
                            })}
                        </p>
                    ) : (
                        <FormField label={t('crm.finance.fact.kindLabel')} required>
                            <RadioGroup
                                id="crm-finance-fact-kind"
                                aria-label={t('crm.finance.fact.kindLabel')}
                                className="space-y-1.5"
                                value={kind ?? ''}
                                onValueChange={(v) => {
                                    setKind((kinds as readonly string[]).includes(v) ? (v as RecordableFactKind) : null);
                                    setCode(null);
                                }}
                            >
                                {kinds.map((k) => (
                                    <label key={k} className="flex items-start gap-compact text-sm">
                                        <RadioGroupItem value={k} id={`crm-finance-fact-kind-${k.toLowerCase()}`} size="sm" className="mt-0.5" />
                                        <span className="font-medium text-content-default">{t(`crm.finance.fact.kind.${k}`)}</span>
                                    </label>
                                ))}
                            </RadioGroup>
                        </FormField>
                    )}
                    {codeKind && (
                        <FormField label={t(`crm.finance.fact.codeLabel.${codeKind}`)} required>
                            <Combobox
                                hideSearch
                                id="crm-finance-fact-code"
                                options={codeOptions}
                                selected={codeOptions.find((o) => o.value === code) ?? null}
                                setSelected={(o) => setCode(o?.value ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    {!retracts && kind && (
                        <FormField label={t(`crm.finance.fact.when.${kind}`)} required>
                            <DatePicker
                                id="crm-finance-fact-date"
                                className="w-full"
                                align="start"
                                value={parseYMD(day)}
                                onChange={(next) => setDay(toYMD(next) ?? '')}
                                disabledDays={{ after: new Date() }}
                            />
                        </FormField>
                    )}
                    {!retracts && kind === 'VOIDED' && (
                        <FormField label={t('crm.finance.fact.creditNote')} description={t('crm.finance.fact.creditNoteHint')}>
                            <Input
                                id="crm-finance-fact-reference"
                                value={externalReference}
                                onChange={(e) => setExternalReference(e.target.value)}
                                maxLength={CREDIT_NOTE_MAX}
                            />
                        </FormField>
                    )}
                    <FormField label={t('crm.finance.field.note')} required={code === 'OTHER'}>
                        <Textarea id="crm-finance-fact-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={REFERENCE_NOTE_MAX} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-fact-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-fact-confirm">
                        {retracts ? t('crm.finance.fact.retractConfirm') : t('crm.finance.fact.recordConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
