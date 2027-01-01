'use client';

/**
 * Write a sales document the restore lost once more (Inflect Business P27),
 * under the number and the day it already had. The server compares it with what
 * the operator's list says of it and refuses one that differs, so what is typed
 * here is what the printed document says, never a corrected version of it.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { formatDate } from '@inflect/ui/lib/format-date';
import { lostEffectPath, SALE_CHANNELS, SALE_NOTE_REASONS, SALE_VAT_RATES, saleLinesOf, type LostDocumentWire, type SaleLineInput } from '@/lib/erp/cutover/cutover-ui';
import {
    currencyOn, emptyLine, NO_RATE, rateOf, saleLineOf, vatRegisteredOn, type InvoiceLineDraft, type PolicyWire, type RateDraft, type VatContext,
} from '@/lib/erp/invoices-ui';
import { needsEurRate } from '@/lib/erp/pricing';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ERP_LOST_DOCUMENT_KINDS, ERP_LOST_DOCUMENT_VOIDS, type ErpLostDocumentKind } from '@/lib/erp/restore-hold';
import { ActModal } from '../_shared/ActModal';
import { accountOption, useCloseAccounts } from '../close/[runId]/use-close-accounts';
import { ChoiceField, DayField } from '../close/fields';
import { CurrencyFields } from '../invoices/CurrencyFields';
import { useFormProblem, useLineDrafts } from '../invoices/form-parts';
import { LinesEditor } from '../invoices/LinesEditor';
import { RecordPicker } from '../sales-orders/RecordPicker';
import { customerPickerPath, type Picked } from '../sales-orders/sales-orders-ui';
import { CheckField } from './PlanModal';
import { useCutoverSend } from './use-cutover-send';

const LINES_MAX = 200;
const blankLine = (key: string): SaleLineInput => ({ key, label: '', amount: '', vatRateBp: SALE_VAT_RATES[0] });
const customerOption = (c: { id: string; legalName: string; customerNumber: string }): Picked => ({ value: c.id, label: `${c.legalName} · ${c.customerNumber}` });

/** A document prints a quantity and a unit price on every line, or, from before the VAT month, on none. */
const LINE_FORMS = ['FULL', 'PLAIN'] as const;
type LineForm = (typeof LINE_FORMS)[number];

function fullLinesOf(drafts: readonly InvoiceLineDraft[], vat: VatContext) {
    const read = drafts.map((draft) => saleLineOf(draft, vat));
    return read.every((l) => 'line' in l) ? read.map((l) => l.line) : null;
}

interface Accounts {
    receivable: string;
    revenue: string;
    vat: string;
    accrual: string;
}

/** The accounts the document's journal takes, as an ordinary posting asks for them. */
function PostingFields({ bookId, value, onChange, vat, accrual }: { bookId: string; value: Accounts; onChange: (next: Accounts) => void; vat: 'needed' | 'maybe' | 'no'; accrual: 'needed' | 'maybe' | 'no' }) {
    const t = useTranslations('modules');
    const receivables = useCloseAccounts(bookId, 'RECEIVABLE');
    const plain = useCloseAccounts(bookId, 'NONE');
    const taxes = useCloseAccounts(bookId, 'VAT');
    return (
        <div role="group" aria-labelledby="erp-restore-accounts-title" className="space-y-default">
            <p id="erp-restore-accounts-title" className="text-sm font-medium text-content-emphasis">{t('erp.cutover.again.accounts')}</p>
            {(receivables.failed || plain.failed || taxes.failed) && <InlineNotice variant="error">{t('erp.cutover.loadFailed')}</InlineNotice>}
            <ChoiceField id="erp-restore-receivable" search label={t('erp.cutover.again.receivable')} options={receivables.accounts.map(accountOption)} value={value.receivable} onChange={(receivable) => onChange({ ...value, receivable })} />
            <ChoiceField id="erp-restore-revenue" search label={t('erp.cutover.again.revenue')} options={plain.accounts.map(accountOption)} value={value.revenue} onChange={(revenue) => onChange({ ...value, revenue })} />
            {vat !== 'no' && (
                <ChoiceField id="erp-restore-vat" search label={t('erp.cutover.again.vat')} description={vat === 'maybe' ? t('erp.cutover.again.vatHint') : undefined} options={taxes.accounts.map(accountOption)} value={value.vat} onChange={(next) => onChange({ ...value, vat: next })} required={vat === 'needed'} />
            )}
            {accrual !== 'no' && (
                <ChoiceField id="erp-restore-accrual" search label={t('erp.cutover.again.accrual')} description={t('erp.cutover.again.accrualHint')} options={plain.accounts.map(accountOption)} value={value.accrual} onChange={(next) => onChange({ ...value, accrual: next })} required={accrual === 'needed'} />
            )}
        </div>
    );
}

function LineFields({ lines, onChange }: { lines: SaleLineInput[]; onChange: (next: SaleLineInput[]) => void }) {
    const t = useTranslations('modules');
    const change = (key: string, part: Partial<SaleLineInput>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...part } : l)));
    return (
        <div role="group" aria-labelledby="erp-restore-lines-title" className="space-y-default">
            <p id="erp-restore-lines-title" className="text-sm font-medium text-content-emphasis">{t('erp.cutover.again.lines')}</p>
            <p className="text-xs text-content-muted">{t('erp.cutover.again.linesHint')}</p>
            {lines.map((line, i) => (
                <div key={line.key} className="grid grid-cols-1 gap-compact sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]" data-testid="erp-restore-line">
                    <FormField label={t('erp.cutover.again.lineLabel', { no: i + 1 })} required>
                        <Input id={`erp-restore-line-label-${i}`} value={line.label} maxLength={200} onChange={(e) => change(line.key, { label: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.cutover.again.lineNet')} required>
                        <Input id={`erp-restore-line-net-${i}`} inputMode="decimal" value={line.amount} maxLength={16} onChange={(e) => change(line.key, { amount: e.target.value })} />
                    </FormField>
                    <ChoiceField
                        id={`erp-restore-line-rate-${i}`}
                        label={t('erp.cutover.again.lineRate')}
                        options={SALE_VAT_RATES.map((bp) => ({ value: String(bp), label: `${bp / 100} %` }))}
                        value={String(line.vatRateBp)}
                        onChange={(bp) => change(line.key, { vatRateBp: Number(bp) })}
                    />
                    {lines.length > 1 && (
                        <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => onChange(lines.filter((l) => l.key !== line.key))} id={`erp-restore-line-remove-${i}`}>
                            {t('erp.cutover.again.lineRemove')}
                        </Button>
                    )}
                </div>
            ))}
            <Button
                variant="secondary"
                size="sm"
                icon={<Plus />}
                disabled={lines.length >= LINES_MAX}
                onClick={() => onChange([...lines, blankLine(`line-${Math.max(...lines.map((l) => Number(l.key.slice(5)))) + 1}`)])}
                id="erp-restore-line-add"
            >
                {t('erp.cutover.again.lineAdd')}
            </Button>
        </div>
    );
}

export function RecordAgainModal({
    doc, postingOnly, onClose, onStale, onRefused, onDone,
}: {
    doc: LostDocumentWire;
    /** The document is back already; only its journal is missing. */
    postingOnly: boolean;
    onClose: () => void;
    onStale: () => void;
    /** A refused posting may still have written the document. */
    onRefused: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const act = useCutoverSend(onStale, onRefused);
    const { effect } = doc;
    const [kind, setKind] = useState<ErpLostDocumentKind | ''>(doc.documentKind ?? '');
    const [voided, setVoided] = useState('');
    const [sourceId, setSourceId] = useState(doc.sources.length === 1 ? doc.sources[0].id : '');
    const [customer, setCustomer] = useState<Picked | null>(null);
    const [crmAccountId, setCrmAccountId] = useState('');
    const [form, setForm] = useState<LineForm>('FULL');
    const [lines, setLines] = useState<SaleLineInput[]>([blankLine('line-1')]);
    const drafts = useLineDrafts(() => [emptyLine('first')]);
    const lineProblem = useFormProblem('erp-restore');
    const [iban, setIban] = useState<string | null>(null);
    const [dueDay, setDueDay] = useState('');
    const [taxPointDay, setTaxPointDay] = useState('');
    const [channel, setChannel] = useState('');
    const [noteReason, setNoteReason] = useState('');
    const [outlet, setOutlet] = useState('');
    const [advance, setAdvance] = useState(false);
    const [typedCurrency, setTypedCurrency] = useState('EUR');
    const [rate, setRate] = useState<RateDraft>(NO_RATE);
    const [accounts, setAccounts] = useState<Accounts>({ receivable: '', revenue: '', vat: '', accrual: '' });

    const writes = !postingOnly && !doc.onlyVoidLost;
    const isInvoice = kind === 'INVOICE';
    const isNote = kind === 'DEBIT_NOTE' || kind === 'CREDIT_NOTE';
    const source = doc.sources.find((s) => s.id === sourceId) ?? null;
    // What the operator's list says of the void decides; a line it does not name takes the person's word.
    const voidCode = doc.named ? doc.voidCode : voided || null;
    const posts = postingOnly || voidCode === null;
    const missing = !writes || kind === '' ? null : isInvoice ? (doc.sources.length === 0 && !doc.written ? 'source' : null) : doc.invoice === null ? 'invoice' : null;

    const soldOn = (isInvoice ? source?.documentDay : taxPointDay) || taxPointDay || effect.happenedOn;
    const book = useTenantSWR<{ policies?: readonly PolicyWire[] }>(writes ? `/erp/books/${effect.bookId}` : null);
    const profile = useTenantSWR<{ details: { profile: { ibans: readonly string[] } | null } | null }>(writes ? `/erp/filings/saft/profile?bookId=${effect.bookId}` : null);
    const ibans = profile.data?.details?.profile?.ibans ?? [];
    const payToIban = form === 'FULL' && channel === 'BANK_TRANSFER' ? iban ?? ibans[0] ?? null : null;
    // The document says what VAT it carried and why; who the customer is suggests nothing here.
    const seller: VatContext = { customer: null, registered: vatRegisteredOn(book.data?.policies, soldOn) ?? true };

    // An invoice written here says its own currency; any other document has its sale's or its invoice's.
    const typesCurrency = isInvoice && doc.written && currencyOn(soldOn) === 'EUR';
    const currency = typesCurrency ? typedCurrency : source?.currency ?? doc.invoice?.currency ?? currencyOn(soldOn);
    const printedRate = isInvoice && needsEurRate(currency) ? rateOf(rate, soldOn) : null;
    const rated = printedRate === null || 'rate' in printedRate;

    const body = form === 'FULL' ? fullLinesOf(drafts.lines, seller) : saleLinesOf(lines);
    const taxed = body?.some((l) => l.vatRateBp > 0 && l.netMinor !== 0) ?? true;
    const vat = !writes ? 'maybe' : taxed ? 'needed' : 'no';
    const accrual = !writes ? 'maybe' : isInvoice && advance ? 'needed' : 'no';

    const customerId = source?.fromCrm ? doc.crmCustomers.find((c) => c.crmAccountId === crmAccountId)?.customerId ?? '' : customer?.value ?? '';
    const written =
        !writes ||
        (body !== null && rated && channel !== '' && missing === null &&
            (isInvoice ? (doc.written ? taxPointDay !== '' : source !== null) && customerId !== '' && dueDay !== '' : isNote && noteReason !== '' && taxPointDay !== '' && (kind === 'CREDIT_NOTE' || dueDay !== '')));
    const postable = !posts || (accounts.receivable !== '' && accounts.revenue !== '' && (vat !== 'needed' || accounts.vat !== '') && (accrual !== 'needed' || accounts.accrual !== ''));
    const ready = written && postable && (postingOnly || !doc.onlyVoidLost || voidCode !== null);

    async function submit() {
        const shared = { lines: body, paymentChannel: channel, ...(outlet.trim() ? { outletRef: outlet.trim() } : {}) };
        const document = !writes
            ? undefined
            : isInvoice
              ? {
                    kind, ...(doc.written ? { taxPointDay } : { routedSourceId: sourceId }), customerId, dueDay, ...shared,
                    ...(source?.fromCrm ? { crmAccountId } : {}), ...(advance ? { advance: true } : {}), ...(payToIban ? { payToIban } : {}),
                    ...(typesCurrency && needsEurRate(currency) ? { currency } : {}), ...(printedRate && 'rate' in printedRate ? printedRate.rate : {}),
                }
              : { kind, invoiceId: doc.invoice?.id ?? '', noteReason, taxPointDay, ...shared, ...(kind === 'DEBIT_NOTE' ? { dueDay } : {}) };
        const posting = posts
            ? {
                  receivableAccount: accounts.receivable,
                  revenueAccount: accounts.revenue,
                  ...(vat !== 'no' && accounts.vat ? { vatAccount: accounts.vat } : {}),
                  ...(accrual !== 'no' && accounts.accrual ? { accrualAccount: accounts.accrual } : {}),
              }
            : undefined;
        const done = await act.send(lostEffectPath(effect.id, 'recover-document'), {
            expectedVersion: effect.version,
            ...(document ? { document } : {}),
            ...(posting ? { posting } : {}),
            ...(!postingOnly && !doc.named && voidCode ? { voidCode } : {}),
        });
        if (done) onDone();
    }

    return (
        <ActModal
            id="erp-restore-again-dialog"
            title={t(postingOnly ? 'erp.cutover.again.postTitle' : 'erp.cutover.again.title', { number: effect.documentNumber ?? '' })}
            description={t(postingOnly ? 'erp.cutover.again.unpostedHint' : 'erp.cutover.again.description', { day: formatDate(effect.happenedOn) })}
            confirm={t(postingOnly ? 'erp.cutover.again.postAct' : 'erp.cutover.again.act')}
            size="lg"
            act={act}
            disabled={!ready}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            {!postingOnly && !doc.named && <InlineNotice variant="info" id="erp-restore-unnamed">{t('erp.cutover.again.unnamed')}</InlineNotice>}
            {writes && !doc.documentKind && (
                <ChoiceField
                    id="erp-restore-again-kind"
                    label={t('erp.cutover.lost.documentKind')}
                    options={ERP_LOST_DOCUMENT_KINDS.map((value) => ({ value, label: t(`erp.cutover.documentKind.${value}`) }))}
                    value={kind}
                    onChange={(value) => setKind(value as ErpLostDocumentKind)}
                />
            )}
            {!postingOnly && doc.named && doc.voidCode && (
                <InlineNotice variant="info" id="erp-restore-was-voided">{t('erp.cutover.again.wasVoided', { why: t(`erp.cutover.voidCode.${doc.voidCode}`) })}</InlineNotice>
            )}
            {!postingOnly && !doc.named && (
                <ChoiceField
                    id="erp-restore-again-void"
                    label={t('erp.cutover.lost.voided')}
                    description={t('erp.cutover.lost.voidedHint')}
                    options={ERP_LOST_DOCUMENT_VOIDS.map((value) => ({ value, label: t(`erp.cutover.voidCode.${value}`) }))}
                    value={voided}
                    onChange={setVoided}
                    required={doc.onlyVoidLost}
                />
            )}
            {missing && <InlineNotice variant="warning" id="erp-restore-missing-source">{t(`erp.cutover.again.missing.${missing}`)}</InlineNotice>}
            {writes && missing === null && isInvoice && (
                <>
                    {doc.written ? (
                        <DayField id="erp-restore-tax-point" label={t('erp.cutover.again.taxPoint')} value={taxPointDay} onChange={setTaxPointDay} />
                    ) : (
                        <ChoiceField
                            id="erp-restore-source"
                            label={t('erp.cutover.again.source')}
                            options={doc.sources.map((s) => ({ value: s.id, label: t('erp.cutover.again.sourceOption', { revision: s.sourceRevision, day: formatDate(s.documentDay) }) }))}
                            value={sourceId}
                            onChange={setSourceId}
                        />
                    )}
                    {source?.fromCrm ? (
                        <ChoiceField
                            id="erp-restore-crm-customer"
                            search
                            label={t('erp.cutover.again.customer')}
                            description={t('erp.cutover.again.crmCustomerHint')}
                            options={doc.crmCustomers.map((c) => ({ value: c.crmAccountId, label: `${c.legalName} · ${c.customerNumber}` }))}
                            value={crmAccountId}
                            onChange={setCrmAccountId}
                        />
                    ) : (
                        <FormField label={t('erp.cutover.again.customer')} required>
                            <RecordPicker
                                id="erp-restore-customer"
                                pathFor={customerPickerPath}
                                optionOf={customerOption}
                                selected={customer}
                                onSelect={setCustomer}
                                placeholder={t('erp.salesOrders.form.chooseCustomer')}
                                searchPlaceholder={t('erp.salesOrders.form.searchCustomers')}
                            />
                        </FormField>
                    )}
                </>
            )}
            {writes && missing === null && isNote && (
                <>
                    <p className="text-sm text-content-default" id="erp-restore-note-invoice">{t('erp.cutover.again.ofInvoice', { number: doc.invoice?.documentNumber ?? '' })}</p>
                    <ChoiceField
                        id="erp-restore-note-why"
                        label={t('erp.cutover.again.noteWhy')}
                        options={SALE_NOTE_REASONS.map((value) => ({ value, label: t(`erp.cutover.noteWhy.${value}`) }))}
                        value={noteReason}
                        onChange={setNoteReason}
                    />
                    <DayField id="erp-restore-tax-point" label={t('erp.cutover.again.taxPoint')} value={taxPointDay} onChange={setTaxPointDay} />
                </>
            )}
            {writes && missing === null && kind !== '' && (
                <>
                    {isInvoice && (
                        <CurrencyFields
                            id="erp-restore"
                            currency={currency}
                            onCurrency={typesCurrency ? setTypedCurrency : undefined}
                            rate={rate}
                            onRate={setRate}
                            taxPointDay={soldOn}
                            problemAt={() => null}
                        />
                    )}
                    <ChoiceField
                        id="erp-restore-line-form"
                        label={t('erp.cutover.again.form')}
                        options={LINE_FORMS.map((value) => ({ value, label: t(`erp.cutover.again.formOf.${value}`) }))}
                        value={form}
                        onChange={(value) => setForm(value as LineForm)}
                    />
                    {form === 'FULL' ? (
                        <LinesEditor id="erp-restore" drafts={drafts} vat={seller} currency={currency} eurRate={isInvoice ? rate.eurRate : null} problem={lineProblem} />
                    ) : (
                        <LineFields lines={lines} onChange={setLines} />
                    )}
                    {kind !== 'CREDIT_NOTE' && <DayField id="erp-restore-due" label={t('erp.cutover.again.due')} value={dueDay} onChange={setDueDay} />}
                    <ChoiceField
                        id="erp-restore-channel"
                        label={t('erp.cutover.again.channel')}
                        options={SALE_CHANNELS.map((value) => ({ value, label: t(`erp.cutover.channel.${value}`) }))}
                        value={channel}
                        onChange={setChannel}
                    />
                    {isInvoice && payToIban !== null && ibans.length > 1 && (
                        <ChoiceField
                            id="erp-restore-iban"
                            label={t('erp.cutover.again.iban')}
                            description={t('erp.cutover.again.ibanHint')}
                            options={ibans.map((value) => ({ value, label: value }))}
                            value={payToIban}
                            onChange={setIban}
                        />
                    )}
                    <FormField label={t('erp.cutover.again.outlet')} description={t('erp.cutover.again.outletHint')}>
                        <Input id="erp-restore-outlet" value={outlet} maxLength={60} onChange={(e) => setOutlet(e.target.value)} />
                    </FormField>
                    {isInvoice && <CheckField id="erp-restore-advance" label={t('erp.cutover.again.advance')} checked={advance} onChange={setAdvance} />}
                </>
            )}
            {posts && missing === null && (kind !== '' || !writes) && !(doc.onlyVoidLost && !postingOnly) && (
                <PostingFields bookId={effect.bookId} value={accounts} onChange={setAccounts} vat={vat} accrual={accrual} />
            )}
        </ActModal>
    );
}
