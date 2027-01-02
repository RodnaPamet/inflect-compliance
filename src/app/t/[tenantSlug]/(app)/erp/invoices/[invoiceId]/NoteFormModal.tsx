'use client';

/**
 * Correct an issued invoice with a credit note (less is owed) or a debit note
 * (more is owed). The lines begin as the invoice's own and are changed to
 * what is corrected; amounts are written without a minus, because the kind of
 * note says which way they go.
 */
import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    currencyOn, customerOfDocument, INVOICE_CHANNELS, INVOICES_PATH, linesOfDocument, NOTE_REASONS, noteBody, noteChannel, vatRegisteredOn,
    type DocumentDays, type InvoiceDocument, type NoteBody, type NoteKind, type PolicyWire,
} from '@/lib/erp/invoices-ui';
import { needsEurRate } from '@/lib/erp/pricing';
import { ActModal } from '../../_shared/ActModal';
import { useErpT } from '../../_shared/use-erp-ui';
import { ChoiceField } from '../../tax/fields';
import { DocumentReview } from '../DocumentReview';
import { DaysFields, useFormProblem, useLineDrafts, WithProblem } from '../form-parts';
import { LinesEditor } from '../LinesEditor';
import { RefusalHelp } from '../RefusalHelp';
import { useIssueAct } from '../use-issue-act';

const ID = 'erp-invoice-note';
const KINDS: readonly NoteKind[] = ['CREDIT_NOTE', 'DEBIT_NOTE'];

export function NoteFormModal({ invoice, policies, today, onClose, onDone }: {
    invoice: InvoiceDocument;
    policies: readonly PolicyWire[];
    /** Today in Sofia. */
    today: string;
    onClose: () => void;
    onDone: (note: { id: string; documentNumber: string | null }) => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const [kind, setKind] = useState<NoteKind>('CREDIT_NOTE');
    const [noteReason, setNoteReason] = useState<string | null>(null);
    const [days, setDays] = useState<DocumentDays>({ taxPointDay: today < invoice.taxPointDay ? invoice.taxPointDay : today, issueDay: null, dueDay: null });
    const [paymentChannel, setPaymentChannel] = useState(() => noteChannel(invoice.paymentChannel));
    const drafts = useLineDrafts(() => linesOfDocument(invoice.lines, locale));
    const problem = useFormProblem(ID);
    const { act, ready, reason, review, back } = useIssueAct<NoteBody>('invoice-note');
    const registered = vatRegisteredOn(policies, days.taxPointDay) ?? invoice.vatRegistered;
    const vat = { customer: customerOfDocument(invoice), registered };
    const number = invoice.documentNumber ?? '';
    // A note corrects an invoice in another currency in that currency, at the invoice's own rate.
    const currencyOf = (day: string) => (needsEurRate(invoice.currency) ? invoice.currency : currencyOn(day));
    const options = useMemo(() => ({
        kinds: KINDS.map((k) => ({ value: k, label: t(`erp.invoices.note.kind.${k}`) })),
        reasons: NOTE_REASONS.map((r) => ({ value: r, label: t(`erp.invoices.noteReason.${r}`) })),
        channels: INVOICE_CHANNELS.map((c) => ({ value: c, label: t(`erp.invoices.channel.${c}`) })),
    }), [t]);

    const check = () => {
        const built = noteBody({ kind, noteReason, ...days, paymentChannel, lines: drafts.lines }, { invoice, today, registered });
        if (!built.ok) return problem.show(built);
        problem.clear();
        review(built.body);
    };
    const issue = async () => {
        const issued = await act.send<{ id: string; documentNumber: string | null }>(`${INVOICES_PATH}/${invoice.id}/notes`, { commandId: act.commandId, ...ready });
        if (issued) onDone(issued);
    };

    if (ready) {
        return (
            <ActModal
                id={`${ID}-review`}
                title={t(`erp.invoices.note.review.${ready.kind}`, { number })}
                description={t('erp.invoices.review.desc')}
                confirm={t(`erp.invoices.note.confirm.${ready.kind}`)}
                dismiss={t('erp.invoices.review.back')}
                size="xl"
                act={act}
                onConfirm={() => void issue()}
                onClose={back}
            >
                <DocumentReview
                    id={`${ID}-summary`}
                    notice={t(`erp.invoices.note.notice.${ready.kind}`)}
                    facts={[
                        [t('erp.invoices.field.customer'), invoice.buyer.legalName],
                        [t('erp.invoices.field.noteReason'), t(`erp.invoices.noteReason.${ready.noteReason}`)],
                        [t('erp.invoices.field.taxPointDay'), formatDate(ready.taxPointDay)],
                        [t('erp.invoices.field.issueDay'), formatDate(ready.issueDay)],
                        ...(ready.dueDay ? [[t('erp.invoices.field.dueDay'), formatDate(ready.dueDay)] as const] : []),
                    ]}
                    lines={ready.lines}
                    issueDay={ready.issueDay}
                    currency={currencyOf(ready.taxPointDay)}
                    eurRate={invoice.eurRate}
                />
            </ActModal>
        );
    }

    return (
        <ActModal
            id={ID}
            title={t('erp.invoices.note.title', { number })}
            description={t('erp.invoices.note.desc')}
            confirm={t('erp.invoices.form.confirm')}
            size="xl"
            act={act}
            onConfirm={check}
            onClose={onClose}
        >
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <ChoiceField
                    id={`${ID}-kind`}
                    label={t('erp.invoices.note.kindLabel')}
                    options={options.kinds}
                    value={kind}
                    onChange={(next) => setKind(next === 'DEBIT_NOTE' ? 'DEBIT_NOTE' : 'CREDIT_NOTE')}
                />
                <WithProblem problem={problem.at('noteReason')}>
                    <ChoiceField
                        id={`${ID}-noteReason`}
                        label={t('erp.invoices.field.noteReason')}
                        options={options.reasons}
                        value={noteReason ?? ''}
                        onChange={(next) => {
                            problem.clear();
                            setNoteReason(next);
                        }}
                    />
                </WithProblem>
            </div>
            <InlineNotice variant="info">{t(`erp.invoices.note.linesHint.${kind}`)}</InlineNotice>
            <DaysFields
                id={ID}
                days={days}
                kind={kind}
                today={today}
                notBefore={invoice.taxPointDay}
                problemAt={problem.at}
                onChange={(patch) => {
                    problem.clear();
                    setDays((now) => ({ ...now, ...patch }));
                }}
            />
            <LinesEditor id={ID} drafts={drafts} vat={vat} currency={currencyOf(days.taxPointDay || today)} eurRate={invoice.eurRate} problem={problem} />
            <ChoiceField
                id={`${ID}-paymentChannel`}
                label={t(`erp.invoices.note.channelLabel.${kind}`)}
                options={options.channels}
                value={paymentChannel}
                onChange={(next) => setPaymentChannel(noteChannel(next))}
            />
            <RefusalHelp id={ID} reason={reason} customerId={invoice.customerId} />
        </ActModal>
    );
}
