'use client';

/**
 * Issue one delivery's note (Inflect Business P10.3b over P10.3a). The person
 * chooses an offered template (its latest version, the one on screen: a
 * version added meanwhile is refused, never printed unseen), the language the
 * note is printed in, where it was delivered (the buyer's billing address when
 * left empty) and the template's own fields, each checked as the server checks
 * it. Nothing else on a note is free text.
 *
 * "Preview draft" asks the server for the note as it would print, marked
 * DRAFT, unnumbered and not stored; issuing numbers it, stores its PDF and its
 * checksum, and records it on the order. One command id per opening: a lost
 * answer is sent again only by the person, under the SAME id, which the
 * server replays rather than issue a second note.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { ExternalLink, FileSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { CrmDeliveryNoteTemplateChoice } from '@/app-layer/usecases/crm/delivery-note-templates';
import type { CrmDeliveryNoteIssueResult } from '@/app-layer/usecases/crm/delivery-notes';
import { DELIVERY_ADDRESS_MAX, DELIVERY_FIELD_TEXT_DEFAULT, type DeliveryFieldDefinition } from '@/lib/crm/delivery-note/fields';
import {
    DELIVERY_NOTE_LOCALES,
    deliveryNoteBody,
    deliveryNoteIssuePath,
    deliveryNotePreviewPath,
    fetchDeliveryNotePdf,
    fieldLabel,
    initialDeliveryNoteDraft,
    newDeliveryNoteCommandId,
    problemValueKey,
    type DeliveryNoteDraft,
    type ScreenProblem,
    type Wire,
} from '@/lib/crm/delivery-note/screens';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT, type CrmTranslate } from '../_shared/use-crm-ui';

type TemplateWire = Wire<CrmDeliveryNoteTemplateChoice>;
type IssueWire = Wire<CrmDeliveryNoteIssueResult>;

/** A delivery read onto the order with no note yet. */
export interface IssuableDelivery {
    id: string;
    deliveryReference: string | null;
    occurredAt: string;
}

/** The template changed, was retired or is gone since the order was read: read it again. */
const TEMPLATE_MOVED = new Set(['CRM_DELIVERY_TEMPLATE_CHANGED', 'CRM_DELIVERY_TEMPLATE_RETIRED', 'CRM_DELIVERY_TEMPLATE_NOT_FOUND']);

function problemText(t: CrmTranslate, problem: ScreenProblem, fields: readonly DeliveryFieldDefinition[], uiLocale: string): string {
    const key = problemValueKey(problem);
    const field = key ? fields.find((f) => f.key === key) : undefined;
    return t(`crm.deliveryNotes.problem.${problem.reason}`, { field: field ? fieldLabel(field, uiLocale) : '' });
}

export function IssueDeliveryNoteModal({
    delivery,
    templates,
    defaultAddress,
    onClose,
    onIssued,
    onStale,
}: {
    delivery: IssuableDelivery;
    templates: readonly TemplateWire[];
    /** The buyer's billing address on the accepted revision, printed when no address is typed. */
    defaultAddress: string | null;
    onClose: () => void;
    onIssued: (noteReference: string, replayed: boolean) => void;
    /** The order or a template changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const uiLocale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<DeliveryNoteDraft>(() => initialDeliveryNoteDraft(templates, uiLocale));
    const [commandId] = useState(newDeliveryNoteCommandId);
    const [sending, setSending] = useState(false);
    const [previewing, setPreviewing] = useState(false);
    const [problem, setProblem] = useState<ScreenProblem | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [unanswered, setUnanswered] = useState(false);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);

    // The draft PDF lives in an object URL: let it go when it is replaced or the dialog closes.
    useEffect(() => () => {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
    }, [previewUrl]);

    const template = templates.find((tpl) => tpl.id === draft.templateId) ?? null;
    const fields = template?.definition.fields ?? [];
    const templateOptions: ComboboxOption[] = useMemo(
        () => templates.map((tpl) => ({ value: tpl.id, label: t('crm.fulfilment.issue.templateOption', { label: tpl.templateLabel, version: tpl.latestVersion }) })),
        [templates, t],
    );

    /** Any change makes a shown draft stale: it goes, and so does the last refusal. */
    function change(next: Partial<DeliveryNoteDraft>) {
        setDraft((prev) => ({ ...prev, ...next }));
        setPreviewUrl(null);
        setProblem(null);
        setError(null);
    }

    function setValue(key: string, value: string) {
        change({ values: { ...draft.values, [key]: value } });
    }

    /** The body, or the problem the form shows; an address is needed where the buyer has none. */
    function build(withCommand: boolean) {
        if (!defaultAddress && draft.deliverToAddress.trim() === '') {
            return { ok: false as const, problem: { field: 'deliverToAddress', reason: 'CRM_DELIVERY_ADDRESS_REQUIRED' } };
        }
        return deliveryNoteBody(draft, templates, withCommand ? commandId : undefined);
    }

    function refused(result: { reason: string | null; message: string }) {
        if (result.reason && TEMPLATE_MOVED.has(result.reason)) {
            setError(t('crm.fulfilment.issue.templateChanged'));
            onStale();
        } else if (result.reason === 'CRM_DELIVERY_NOTE_EXISTS') {
            setError(t('crm.fulfilment.issue.exists'));
            onStale();
        } else {
            setError(result.message);
        }
    }

    async function preview() {
        const built = build(false);
        if (!built.ok) {
            setProblem(built.problem);
            return;
        }
        setPreviewing(true);
        setError(null);
        const result = await fetchDeliveryNotePdf(apiUrl(deliveryNotePreviewPath(delivery.id)), built.body, t('crm.fulfilment.issue.previewFailed'));
        setPreviewing(false);
        if (result.ok) setPreviewUrl(URL.createObjectURL(result.body));
        else refused(result);
    }

    async function issue() {
        const built = build(true);
        if (!built.ok) {
            setProblem(built.problem);
            return;
        }
        setSending(true);
        setError(null);
        const result = await crmSend<IssueWire>(apiUrl(deliveryNoteIssuePath(delivery.id)), 'POST', built.body, t('crm.fulfilment.issue.failed'));
        setSending(false);
        if (result.ok) {
            onIssued(result.body.note.noteReference, result.body.replayed);
            return;
        }
        // No answer, or the server failed: the note may have been issued.
        // Sending again under the same command id replays it rather than issuing twice.
        setUnanswered(result.status === 0 || result.status >= 500);
        refused(result);
    }

    const title = t('crm.fulfilment.issue.title');
    const description = delivery.deliveryReference
        ? t('crm.fulfilment.waiting.deliveryWithReference', { reference: delivery.deliveryReference, date: formatDate(delivery.occurredAt) })
        : t('crm.fulfilment.waiting.delivery', { date: formatDate(delivery.occurredAt) });
    const busy = sending || previewing;
    const valueProblemKey = problem ? problemValueKey(problem) : null;

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !busy) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void issue();
                    }}
                >
                    <FormField label={t('crm.fulfilment.issue.template')} required>
                        <Combobox
                            hideSearch
                            id="crm-fulfilment-issue-template"
                            options={templateOptions}
                            selected={templateOptions.find((o) => o.value === draft.templateId) ?? null}
                            setSelected={(o) => change({ templateId: o?.value ?? null })}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('crm.fulfilment.issue.language')} required>
                        <RadioGroup
                            value={draft.locale}
                            onValueChange={(v) => change({ locale: v === 'bg' ? 'bg' : 'en' })}
                            className="flex flex-wrap gap-default"
                            id="crm-fulfilment-issue-language"
                        >
                            {DELIVERY_NOTE_LOCALES.map((l) => (
                                <label key={l} className="flex cursor-pointer items-center gap-compact text-sm">
                                    <RadioGroupItem value={l} id={`crm-fulfilment-issue-language-${l}`} />
                                    <span>{t(`crm.quotes.locale.${l}`)}</span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField
                        label={t('crm.fulfilment.issue.address')}
                        required={!defaultAddress}
                        description={defaultAddress ? t('crm.fulfilment.issue.addressDefault', { address: defaultAddress }) : t('crm.fulfilment.issue.addressNeeded')}
                        error={problem?.field === 'deliverToAddress' ? problemText(t, problem, fields, uiLocale) : undefined}
                    >
                        <Textarea
                            id="crm-fulfilment-issue-address"
                            value={draft.deliverToAddress}
                            onChange={(e) => change({ deliverToAddress: e.target.value })}
                            rows={2}
                            maxLength={DELIVERY_ADDRESS_MAX}
                        />
                    </FormField>

                    {fields.map((f) => {
                        const id = `crm-fulfilment-issue-field-${f.key}`;
                        const value = draft.values[f.key] ?? '';
                        const fieldError = problem && valueProblemKey === f.key ? problemText(t, problem, fields, uiLocale) : undefined;
                        const label = fieldLabel(f, uiLocale);
                        if (f.kind === 'DATE') {
                            return (
                                <FormField key={f.key} label={label} required={f.required} error={fieldError}>
                                    <DatePicker
                                        id={id}
                                        className="w-full"
                                        align="start"
                                        value={parseYMD(value)}
                                        onChange={(next) => setValue(f.key, toYMD(next) ?? '')}
                                    />
                                </FormField>
                            );
                        }
                        if (f.kind === 'CHOICE') {
                            const options: ComboboxOption[] = (f.choices ?? []).map((c) => ({ value: c.value, label: fieldLabel(c, uiLocale) }));
                            return (
                                <FormField key={f.key} label={label} required={f.required} error={fieldError}>
                                    <Combobox
                                        hideSearch
                                        id={id}
                                        options={options}
                                        selected={options.find((o) => o.value === value) ?? null}
                                        setSelected={(o) => setValue(f.key, o?.value ?? '')}
                                        matchTriggerWidth
                                        buttonProps={{ className: 'w-full' }}
                                        caret
                                    />
                                </FormField>
                            );
                        }
                        return (
                            <FormField key={f.key} label={label} required={f.required} error={fieldError}>
                                <Input
                                    id={id}
                                    value={value}
                                    inputMode={f.kind === 'NUMBER' ? 'decimal' : undefined}
                                    maxLength={f.kind === 'TEXT' ? (f.maxLength ?? DELIVERY_FIELD_TEXT_DEFAULT) : 32}
                                    autoComplete="off"
                                    onChange={(e) => setValue(f.key, e.target.value)}
                                />
                            </FormField>
                        );
                    })}

                    {problem && problem.field !== 'deliverToAddress' && !valueProblemKey && (
                        <p className="text-sm text-content-error" role="alert" id="crm-fulfilment-issue-problem">
                            {problemText(t, problem, fields, uiLocale)}
                        </p>
                    )}

                    <div className="flex flex-wrap items-center gap-compact">
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<FileSearch />}
                            onClick={() => void preview()}
                            loading={previewing}
                            disabled={busy || !template}
                            id="crm-fulfilment-issue-preview"
                        >
                            {t('crm.fulfilment.issue.preview')}
                        </Button>
                        {previewUrl && (
                            <a
                                href={previewUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-tight text-sm font-medium text-content-info hover:underline"
                                id="crm-fulfilment-issue-preview-open"
                            >
                                <ExternalLink className="size-4" aria-hidden="true" />
                                {t('crm.fulfilment.issue.previewOpen')}
                            </a>
                        )}
                    </div>
                    <p className="text-xs text-content-muted">{t('crm.fulfilment.issue.draftHint')}</p>

                    {error && (
                        <InlineNotice variant={unanswered ? 'warning' : 'error'} id="crm-fulfilment-issue-error">
                            {unanswered ? t('crm.fulfilment.issue.unanswered') : error}
                        </InlineNotice>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void issue()} disabled={busy || !template} loading={sending} id="crm-fulfilment-issue-save">
                        {unanswered ? t('crm.fulfilment.issue.sendAgain') : t('crm.fulfilment.issue.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
