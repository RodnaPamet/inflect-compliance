'use client';

/**
 * Write an invoice and issue it. The form is filled in, then read once more
 * with its totals, because issuing takes the next number for good. The sums
 * on screen come from the functions the server stores them with.
 */
import { useMemo, useState } from 'react';
import { UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    businessProofKeptApart, currencyOn, customerOfRow, customerSearchPath, dayIsOpen, draftProblem, emptyLine, INVOICE_CHANNELS, INVOICES_PATH, invoiceBody, NO_RATE, vatRegisteredOn,
    type CustomerRowWire, type DocumentDays, type InvoiceBody, type InvoiceChannel, type InvoiceCustomer, type PeriodWire, type PolicyWire, type RateDraft,
} from '@/lib/erp/invoices-ui';
import { needsEurRate } from '@/lib/erp/pricing';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { PartyFormModal } from '../_parties/PartyFormModal';
import { ActModal } from '../_shared/ActModal';
import { useErpT } from '../_shared/use-erp-ui';
import { ChoiceField } from '../tax/fields';
import { CurrencyFields } from './CurrencyFields';
import { CustomerPicker } from './CustomerPicker';
import { DocumentReview } from './DocumentReview';
import { DaysFields, useFormProblem, useLineDrafts, WithProblem } from './form-parts';
import { LinesEditor } from './LinesEditor';
import { RefusalHelp } from './RefusalHelp';
import { useIssueAct } from './use-issue-act';

const ID = 'erp-invoice';

interface ProfileWire {
    readonly details: { readonly profile: { readonly ibans: readonly string[] } | null } | null;
}

export function InvoiceFormModal({ bookId, today, canAddCustomers, onClose, onDone }: {
    bookId: string;
    /** Today in Sofia. */
    today: string;
    canAddCustomers: boolean;
    onClose: () => void;
    onDone: (invoice: { id: string; documentNumber: string | null }) => void;
}) {
    const t = useErpT();
    const href = useTenantHref();
    const book = useTenantSWR<{ periods: PeriodWire[]; policies: PolicyWire[] }>(`/erp/books/${bookId}`);
    const profile = useTenantSWR<ProfileWire>(`/erp/filings/saft/profile?bookId=${bookId}`);
    const [chosen, setChosen] = useState<InvoiceCustomer | null>(null);
    // Read again by name, so an address or a number added in another tab counts here too.
    const chosenRead = useTenantSWR<{ items: CustomerRowWire[] }>(chosen ? customerSearchPath(bookId, chosen.legalName) : null);
    const chosenRow = chosenRead.data?.items.find((c) => c.id === chosen?.id);
    const customer = chosenRow ? customerOfRow(chosenRow) : chosen;
    const [adding, setAdding] = useState(false);
    const [days, setDays] = useState<DocumentDays>({ taxPointDay: today, issueDay: null, dueDay: null });
    const [paymentChannel, setPaymentChannel] = useState<InvoiceChannel>('BANK_TRANSFER');
    const [iban, setIban] = useState<string | null>(null);
    const [advance, setAdvance] = useState(false);
    const [chosenCurrency, setChosenCurrency] = useState('EUR');
    const [rate, setRate] = useState<RateDraft>(NO_RATE);
    const drafts = useLineDrafts(() => [emptyLine('first')]);
    const problem = useFormProblem(ID);
    const { act, ready, reason, review, back } = useIssueAct<InvoiceBody>('invoice');

    const ibans = profile.data?.details?.profile?.ibans ?? [];
    const payToIban = iban ?? ibans[0] ?? null;
    const registered = vatRegisteredOn(book.data?.policies, days.taxPointDay) ?? true;
    const vat = { customer, registered };
    // Until the euro an invoice was in lev and nothing else.
    const tender = currencyOn(days.taxPointDay || today);
    const currency = tender === 'EUR' ? chosenCurrency : tender;
    const foreign = needsEurRate(currency);
    // Until the customer's numbers are read there is nothing to judge.
    const misfit = customer?.hasAddress === null ? null : draftProblem(drafts.lines, vat);
    const channels = useMemo(() => INVOICE_CHANNELS.map((c) => ({ value: c, label: t(`erp.invoices.channel.${c}`) })), [t]);

    const check = () => {
        const built = invoiceBody({ customer, ...days, paymentChannel, advance, lines: drafts.lines, currency, rate }, { bookId, today, registered, payToIban });
        if (!built.ok) return problem.show(built);
        problem.clear();
        review(built.body);
    };
    const issue = async () => {
        const issued = await act.send<{ id: string; documentNumber: string | null }>(`${INVOICES_PATH}/written`, { commandId: act.commandId, ...ready });
        if (issued) onDone(issued);
    };
    const added = (party: { id: string; legalName: string; countryCode: string }) => {
        setAdding(false);
        problem.clear();
        // Who it is; the read of the chosen customer brings its numbers.
        setChosen({ ...party, isBusiness: true, vatNumber: null, hasAddress: null });
    };

    if (ready) {
        return (
            <ActModal
                id={`${ID}-review`}
                title={t('erp.invoices.review.title')}
                description={t('erp.invoices.review.desc')}
                confirm={t('erp.invoices.review.confirm')}
                dismiss={t('erp.invoices.review.back')}
                size="xl"
                act={act}
                onConfirm={() => void issue()}
                onClose={back}
            >
                <DocumentReview
                    id={`${ID}-summary`}
                    notice={t('erp.invoices.review.notice')}
                    facts={[
                        [t('erp.invoices.field.customer'), customer?.legalName],
                        [t('erp.invoices.field.taxPointDay'), formatDate(ready.taxPointDay)],
                        [t('erp.invoices.field.issueDay'), formatDate(ready.issueDay)],
                        [t('erp.invoices.field.dueDay'), formatDate(ready.dueDay)],
                        [t('erp.invoices.field.paymentChannel'), t(`erp.invoices.channel.${ready.paymentChannel}`)],
                        ...(ready.eurRate && ready.eurRateDay && ready.eurRateSource
                            ? [
                                [t('erp.bills.detail.rate'), t('erp.bills.detail.rateValue', { rate: ready.eurRate, currency, day: formatDate(ready.eurRateDay) })] as const,
                                [t('erp.rates.source'), t(`erp.rates.from.${ready.eurRateSource}`)] as const,
                            ]
                            : []),
                        ...(ready.payToIban ? [[t('erp.invoices.field.iban'), ready.payToIban] as const] : []),
                        ...(ready.advance ? [[t('erp.invoices.field.advance'), t('erp.invoices.yes')] as const] : []),
                    ]}
                    lines={ready.lines}
                    issueDay={ready.issueDay}
                    currency={currency}
                    eurRate={ready.eurRate}
                />
            </ActModal>
        );
    }

    return (
        <>
            <ActModal
                id={ID}
                title={t('erp.invoices.form.title')}
                description={t('erp.invoices.form.desc')}
                confirm={t('erp.invoices.form.confirm')}
                size="xl"
                act={act}
                onConfirm={check}
                onClose={onClose}
            >
                {profile.data && !profile.data.details?.profile && (
                    <InlineNotice variant="warning" id={`${ID}-seller-missing`}>
                        {t('erp.invoices.form.sellerMissing')}{' '}
                        <a href={href('/erp/books')} target="_blank" rel="noopener" className="underline">{t('erp.invoices.fix.setup')}</a>
                    </InlineNotice>
                )}
                <WithProblem problem={problem.at('customer')}>
                    <FormField label={t('erp.invoices.field.customer')} required>
                        <CustomerPicker
                            id={`${ID}-customer`}
                            bookId={bookId}
                            selected={customer}
                            onSelect={(next) => {
                                problem.clear();
                                setChosen(next);
                            }}
                        />
                    </FormField>
                </WithProblem>
                {canAddCustomers && (
                    <Button variant="secondary" size="sm" icon={<UserPlus />} onClick={() => setAdding(true)} disabled={!book.data} id={`${ID}-new-customer`}>
                        {t('erp.invoices.form.newCustomer')}
                    </Button>
                )}
                {customer?.hasAddress === false && (
                    <InlineNotice variant="warning" id={`${ID}-address-missing`}>
                        {t('erp.invoices.form.addressMissing')}{' '}
                        <a href={href(`/erp/customers?customer=${customer.id}`)} target="_blank" rel="noopener" className="underline">
                            {t('erp.invoices.fix.customer')}
                        </a>
                    </InlineNotice>
                )}
                {misfit && (
                    <InlineNotice variant="warning" id={`${ID}-misfit`}>
                        {t(`erp.invoices.groundProblem.${misfit}`)}
                    </InlineNotice>
                )}
                {!misfit && businessProofKeptApart(customer) && (
                    <InlineNotice variant="info" id={`${ID}-business-proof`}>{t('erp.invoices.form.businessProof')}</InlineNotice>
                )}
                <DaysFields
                    id={ID}
                    days={days}
                    kind="INVOICE"
                    today={today}
                    problemAt={problem.at}
                    onChange={(patch) => {
                        problem.clear();
                        setDays((now) => ({ ...now, ...patch }));
                        // The published rate taken was that of the day before the change.
                        if (patch.taxPointDay !== undefined && patch.taxPointDay !== days.taxPointDay && rate.eurRateSource === 'ECB') setRate(NO_RATE);
                    }}
                />
                {days.taxPointDay && dayIsOpen(book.data?.periods, days.taxPointDay) === false && (
                    <InlineNotice variant="warning" id={`${ID}-month-closed`}>
                        {t('erp.invoices.form.monthNotOpen')}{' '}
                        <a href={href('/erp/books')} target="_blank" rel="noopener" className="underline">{t('erp.invoices.fix.setup')}</a>
                    </InlineNotice>
                )}
                {tender === 'EUR' && (
                    <CurrencyFields
                        id={ID}
                        currency={currency}
                        onCurrency={(next) => {
                            problem.clear();
                            setChosenCurrency(next);
                        }}
                        rate={rate}
                        onRate={(next) => {
                            problem.clear();
                            setRate(next);
                        }}
                        taxPointDay={days.taxPointDay}
                        problemAt={problem.at}
                    />
                )}
                <LinesEditor id={ID} drafts={drafts} vat={vat} currency={currency} eurRate={foreign ? rate.eurRate : null} problem={problem} />
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <ChoiceField
                        id={`${ID}-paymentChannel`}
                        label={t('erp.invoices.field.paymentChannel')}
                        description={t('erp.invoices.form.paymentDesc')}
                        options={channels}
                        value={paymentChannel}
                        onChange={(next) => setPaymentChannel(INVOICE_CHANNELS.find((c) => c === next) ?? 'BANK_TRANSFER')}
                    />
                    {paymentChannel === 'BANK_TRANSFER' && ibans.length > 1 && (
                        <ChoiceField
                            id={`${ID}-iban`}
                            label={t('erp.invoices.field.iban')}
                            description={t('erp.invoices.form.ibanDesc')}
                            options={ibans.map((i) => ({ value: i, label: i }))}
                            value={payToIban ?? ''}
                            onChange={setIban}
                        />
                    )}
                    {paymentChannel === 'BANK_TRANSFER' && ibans.length === 1 && (
                        <p className="self-center text-sm text-content-muted" id={`${ID}-iban-shown`}>{t('erp.invoices.form.ibanShown', { iban: ibans[0] })}</p>
                    )}
                </div>
                <p className="text-sm text-content-muted" id={`${ID}-iban-rule`}>{t('erp.invoices.form.ibanRule')}</p>
                <FormField label={t('erp.invoices.field.advance')} description={t('erp.invoices.form.advanceDesc')} orientation="horizontal">
                    <Checkbox id={`${ID}-advance`} checked={advance} onCheckedChange={(next) => setAdvance(next === true)} />
                </FormField>
                <RefusalHelp id={ID} reason={reason} customerId={customer?.id ?? null} />
            </ActModal>
            {adding && (
                <PartyFormModal
                    partyKind="CUSTOMER"
                    bookId={bookId}
                    bookFirstDay={book.data?.periods[0]?.startsOn ?? days.taxPointDay}
                    onClose={() => setAdding(false)}
                    onDone={added}
                />
            )}
        </>
    );
}
