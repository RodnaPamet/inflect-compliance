'use client';

/**
 * Write a quote for a deal, or its next revision (Inflect Business P06.3c).
 *
 * The person picks catalogue products or writes lines of their own, with a
 * quantity, a price, a discount and a tax rate each, chooses whether prices
 * are net or include tax, the last valid day, a contact at the account and a
 * billing address. While they type, the form prices the lines with the same
 * pure pricing the server uses and says whether the revision will need an
 * approval under the workspace's limits; the quote page then shows the
 * server's own figures.
 *
 * Each opening carries one key (a create key for a new quote, a command id
 * for a revision), kept across retries, so a save sent twice writes once. A
 * revision names the quote version the page read, so a change made meanwhile
 * is refused with the server's sentence rather than overwritten.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import { apiGet } from '@/lib/api-client';
import { quoteApprovalRequirement } from '@/lib/crm/quote-approval';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import {
    emptyLine,
    estimateQuote,
    formatQuoteMinor,
    lineBody,
    linesOfRevision,
    newQuoteCommandId,
    type QuoteDetailWire,
    type QuoteLineDraft,
    type Wire,
} from './quote-ui';
import type { CrmProductView } from '@/app-layer/usecases/crm/products';
import type { CrmQuoteSettingsView } from '@/app-layer/usecases/crm/quote-settings';

/** The deal a new quote is for. */
export interface QuoteDealRef {
    id: string;
    title: string;
    accountId: string;
    accountName: string;
    currency: string;
}

export type QuoteTermsTarget = { kind: 'create'; deal: QuoteDealRef } | { kind: 'revise'; detail: QuoteDetailWire };

type ProductOption = AsyncOption<Wire<CrmProductView>>;

interface Terms {
    lines: QuoteLineDraft[];
    priceBasis: 'NET' | 'GROSS';
    validUntil: string;
    contactPersonId: string | null;
    billingAddress: string;
}

const QUANTITY = /^\d{1,12}([.,]\d{1,6})?$/;
const LINES_MAX = 100;

function termsOf(target: QuoteTermsTarget): Terms {
    if (target.kind === 'create') {
        return { lines: [emptyLine()], priceBasis: 'NET', validUntil: '', contactPersonId: null, billingAddress: '' };
    }
    const current = target.detail.current;
    return {
        lines: linesOfRevision(current),
        priceBasis: current.priceBasis,
        validUntil: current.validUntil,
        contactPersonId: current.buyer.contactPersonId,
        billingAddress: current.buyer.billingAddress ?? '',
    };
}

export function QuoteTermsModal({
    target,
    open,
    onClose,
    onDone,
}: {
    target: QuoteTermsTarget;
    open: boolean;
    onClose: () => void;
    /** Called with the quote the server wrote or revised. */
    onDone: (quoteId: string) => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const revising = target.kind === 'revise';
    const deal: QuoteDealRef =
        target.kind === 'create'
            ? target.deal
            : {
                  id: target.detail.quote.dealId,
                  title: target.detail.quote.dealTitle,
                  accountId: target.detail.quote.accountId,
                  accountName: target.detail.quote.accountName,
                  currency: target.detail.quote.currency,
              };
    const prefix = revising ? 'crm-quote-revise' : 'crm-quote-new';

    const [terms, setTerms] = useState<Terms>(() => termsOf(target));
    const [commandKey, setCommandKey] = useState<string>(() => newQuoteCommandId(revising ? 'crm-quote-rev' : 'crm-quote'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    // Each opening starts afresh, from the revision as the page last read it,
    // with a new key for this one request.
    if (open && !wasOpen) {
        setWasOpen(true);
        setTerms(termsOf(target));
        setCommandKey(newQuoteCommandId(revising ? 'crm-quote-rev' : 'crm-quote'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const settings = useTenantSWR<Wire<CrmQuoteSettingsView>>(open ? '/crm/quote-settings' : null);
    const account = useTenantSWR<{ people: Array<{ personId: string; fullName: string; role: string | null }> }>(
        open ? `/crm/accounts/${deal.accountId}` : null,
    );
    const contactOptions: ComboboxOption[] = (account.data?.people ?? []).map((p) => ({
        value: p.personId,
        label: p.role ? `${p.fullName} · ${p.role}` : p.fullName,
    }));

    const searchProducts = useCallback(
        async (query: string, signal: AbortSignal): Promise<ProductOption[]> => {
            const params = new URLSearchParams({ limit: '20', currency: deal.currency });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ products: Wire<CrmProductView>[] }>(apiUrl(`/crm/products?${params.toString()}`), undefined, { signal });
                return page.products.map((p) => ({ value: p.id, label: p.productName, meta: p }));
            } catch {
                return [];
            }
        },
        [apiUrl, deal.currency],
    );

    const defaultRate = settings.data?.defaultTaxRatePercent ?? '0';
    const estimate = useMemo(
        () => estimateQuote(terms.lines, deal.currency, terms.priceBasis, defaultRate),
        [terms.lines, deal.currency, terms.priceBasis, defaultRate],
    );
    const approval =
        estimate.ok && settings.data
            ? quoteApprovalRequirement(
                  { maxDiscountBp: estimate.quote.maxDiscountBp, customLineCount: estimate.quote.customLineCount },
                  { approvalDiscountBp: settings.data.approvalDiscountBp, approvalForCustomLines: settings.data.approvalForCustomLines },
              )
            : null;

    const setLine = (key: string, patch: Partial<QuoteLineDraft>) =>
        setTerms((s) => ({ ...s, lines: s.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));

    function pickProduct(key: string, option: ProductOption | null) {
        const product = option?.meta;
        if (!product) {
            setLine(key, { productId: null, productName: null, listUnitPrice: null });
            return;
        }
        // The product supplies its name, unit, price and rate; the person may
        // change the price or the rate, and a lower price counts as a discount.
        setLine(key, {
            productId: product.id,
            productName: product.productName,
            listUnitPrice: product.unitPrice,
            lineLabel: '',
            unitLabel: '',
            unitPrice: product.unitPrice,
            taxRatePercent: product.taxRatePercent,
        });
    }

    async function save() {
        for (let i = 0; i < terms.lines.length; i++) {
            const line = terms.lines[i];
            if (!line.productId && !line.lineLabel.trim()) {
                setError(t('crm.quotes.form.needLabel', { line: i + 1 }));
                return;
            }
            if (!QUANTITY.test(line.quantity.trim())) {
                setError(t('crm.quotes.form.needQuantity', { line: i + 1 }));
                return;
            }
            if (!line.productId && !line.unitPrice.trim()) {
                setError(t('crm.quotes.form.needPrice', { line: i + 1 }));
                return;
            }
        }
        if (!estimate.ok) {
            setError(t(`crm.quotes.estimate.${estimate.reason}`, { line: (estimate.line ?? 0) + 1 }));
            return;
        }
        setSaving(true);
        setError(null);
        const body = {
            lines: terms.lines.map(lineBody),
            priceBasis: terms.priceBasis,
            ...(terms.validUntil ? { validUntil: terms.validUntil } : {}),
            contactPersonId: terms.contactPersonId,
            billingAddress: terms.billingAddress.trim() ? terms.billingAddress.trim() : null,
        };
        const result =
            target.kind === 'revise'
                ? await crmSend<{ detail: { quote: { id: string } } }>(
                      apiUrl(`/crm/quotes/${target.detail.quote.id}/revisions`),
                      'POST',
                      { ...body, expectedVersion: target.detail.quote.version, commandId: commandKey },
                      t('crm.quotes.form.reviseFailed'),
                  )
                : await crmSend<{ detail: { quote: { id: string } } }>(
                      apiUrl('/crm/quotes'),
                      'POST',
                      { ...body, dealId: deal.id, createKey: commandKey },
                      t('crm.quotes.form.createFailed'),
                  );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone(result.body.detail.quote.id);
    }

    const title = revising ? t('crm.quotes.form.reviseTitle') : t('crm.quotes.form.newTitle');
    const description = t('crm.quotes.form.description', { deal: deal.title, account: deal.accountName, currency: deal.currency });
    const basisOptions = [
        { value: 'NET', label: t('crm.quotes.basis.NET'), id: `${prefix}-basis-net` },
        { value: 'GROSS', label: t('crm.quotes.basis.GROSS'), id: `${prefix}-basis-gross` },
    ];

    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="xl"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-section">
                    {settings.data && !settings.data.sellerComplete && (
                        <InlineNotice variant="warning" id={`${prefix}-seller-missing`}>
                            {t('crm.quotes.form.sellerMissing')}
                        </InlineNotice>
                    )}
                    <section aria-labelledby={`${prefix}-lines-title`} className="space-y-default">
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <Heading level={3} id={`${prefix}-lines-title`}>
                                {t('crm.quotes.form.lines')}
                            </Heading>
                            <ToggleGroup
                                size="sm"
                                options={basisOptions}
                                selected={terms.priceBasis}
                                selectAction={(v) => setTerms((s) => ({ ...s, priceBasis: v === 'GROSS' ? 'GROSS' : 'NET' }))}
                                ariaLabel={t('crm.quotes.form.basis')}
                            />
                        </div>
                        <ol className="space-y-compact" id={`${prefix}-lines`}>
                            {terms.lines.map((line, i) => (
                                <ShadedRow as="li" key={line.key} className="space-y-compact">
                                    <div className="flex items-start gap-compact">
                                        <div className="grid flex-1 grid-cols-1 gap-compact md:grid-cols-2">
                                            <FormField label={t('crm.quotes.field.product')}>
                                                <AsyncCombobox<Wire<CrmProductView>>
                                                    id={`${prefix}-line-${i}-product`}
                                                    value={line.productId}
                                                    initialOptions={
                                                        line.productId
                                                            ? [{ value: line.productId, label: line.productName ?? line.lineLabel }]
                                                            : undefined
                                                    }
                                                    onChange={(o) => pickProduct(line.key, o)}
                                                    onSearch={searchProducts}
                                                    placeholder={t('crm.quotes.form.productPlaceholder')}
                                                    searchPlaceholder={t('crm.quotes.form.productSearch')}
                                                    matchTriggerWidth
                                                />
                                            </FormField>
                                            <FormField
                                                label={t('crm.quotes.field.lineLabel')}
                                                required={!line.productId}
                                                description={line.productId ? t('crm.quotes.form.lineLabelHint') : undefined}
                                            >
                                                <Input
                                                    id={`${prefix}-line-${i}-label`}
                                                    value={line.lineLabel}
                                                    placeholder={line.productName ?? undefined}
                                                    onChange={(e) => setLine(line.key, { lineLabel: e.target.value })}
                                                    maxLength={500}
                                                />
                                            </FormField>
                                        </div>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            icon={<Trash2 />}
                                            aria-label={t('crm.quotes.form.removeLine', { line: i + 1 })}
                                            disabled={terms.lines.length === 1}
                                            onClick={() => setTerms((s) => ({ ...s, lines: s.lines.filter((l) => l.key !== line.key) }))}
                                            id={`${prefix}-line-${i}-remove`}
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-compact md:grid-cols-5">
                                        <FormField label={t('crm.quotes.field.quantity')} required>
                                            <Input
                                                id={`${prefix}-line-${i}-quantity`}
                                                inputMode="decimal"
                                                value={line.quantity}
                                                onChange={(e) => setLine(line.key, { quantity: e.target.value })}
                                                maxLength={20}
                                            />
                                        </FormField>
                                        <FormField label={t('crm.quotes.field.unitLabel')}>
                                            <Input
                                                id={`${prefix}-line-${i}-unit`}
                                                value={line.unitLabel}
                                                placeholder={t('crm.quotes.form.unitPlaceholder')}
                                                onChange={(e) => setLine(line.key, { unitLabel: e.target.value })}
                                                maxLength={20}
                                            />
                                        </FormField>
                                        <FormField label={t('crm.quotes.field.unitPrice', { currency: deal.currency })} required={!line.productId}>
                                            <Input
                                                id={`${prefix}-line-${i}-price`}
                                                inputMode="decimal"
                                                value={line.unitPrice}
                                                placeholder={line.listUnitPrice ?? undefined}
                                                onChange={(e) => setLine(line.key, { unitPrice: e.target.value })}
                                                maxLength={20}
                                            />
                                        </FormField>
                                        <FormField label={t('crm.quotes.field.discountPercent')}>
                                            <Input
                                                id={`${prefix}-line-${i}-discount`}
                                                inputMode="decimal"
                                                value={line.discountPercent}
                                                placeholder="0"
                                                onChange={(e) => setLine(line.key, { discountPercent: e.target.value })}
                                                maxLength={8}
                                            />
                                        </FormField>
                                        <FormField label={t('crm.quotes.field.taxRatePercent')}>
                                            <Input
                                                id={`${prefix}-line-${i}-tax`}
                                                inputMode="decimal"
                                                value={line.taxRatePercent}
                                                placeholder={defaultRate}
                                                onChange={(e) => setLine(line.key, { taxRatePercent: e.target.value })}
                                                maxLength={8}
                                            />
                                        </FormField>
                                    </div>
                                </ShadedRow>
                            ))}
                        </ol>
                        <Button
                            variant="secondary"
                            size="sm"
                            icon={<Plus />}
                            disabled={terms.lines.length >= LINES_MAX}
                            onClick={() => setTerms((s) => ({ ...s, lines: [...s.lines, emptyLine()] }))}
                            id={`${prefix}-add-line`}
                        >
                            {t('crm.quotes.form.addLine')}
                        </Button>
                    </section>

                    <div className="space-y-tight" id={`${prefix}-estimate`} aria-live="polite">
                        {estimate.ok ? (
                            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                                <dt className="text-content-muted">{t('crm.quotes.total.net')}</dt>
                                <dd className="tabular-nums">{formatQuoteMinor(estimate.quote.netMinor, deal.currency, locale)}</dd>
                                <dt className="text-content-muted">{t('crm.quotes.total.tax')}</dt>
                                <dd className="tabular-nums">{formatQuoteMinor(estimate.quote.taxMinor, deal.currency, locale)}</dd>
                                <dt className="font-medium text-content-default">{t('crm.quotes.total.gross')}</dt>
                                <dd className="font-semibold tabular-nums" id={`${prefix}-estimate-gross`}>
                                    {formatQuoteMinor(estimate.quote.grossMinor, deal.currency, locale)}
                                </dd>
                            </dl>
                        ) : (
                            <p className="text-sm text-content-muted">{t(`crm.quotes.estimate.${estimate.reason}`, { line: (estimate.line ?? 0) + 1 })}</p>
                        )}
                        {approval && (
                            <p className="text-xs text-content-muted" id={`${prefix}-approval`}>
                                {approval.required
                                    ? t('crm.quotes.form.needsApproval', {
                                          reasons: approval.reasons.map((r) => t(`crm.quotes.approvalReason.${r}`)).join(' · '),
                                      })
                                    : t('crm.quotes.form.withinLimits')}
                            </p>
                        )}
                    </div>

                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('crm.quotes.field.validUntil')} description={t('crm.quotes.form.validUntilHint')}>
                            <DatePicker
                                id={`${prefix}-valid-until`}
                                className="w-full"
                                clearable
                                align="start"
                                value={parseYMD(terms.validUntil)}
                                onChange={(next) => setTerms((s) => ({ ...s, validUntil: toYMD(next) ?? '' }))}
                            />
                        </FormField>
                        <FormField label={t('crm.quotes.field.contact')}>
                            <Combobox
                                hideSearch={contactOptions.length <= 8}
                                id={`${prefix}-contact`}
                                options={contactOptions}
                                selected={contactOptions.find((o) => o.value === terms.contactPersonId) ?? null}
                                setSelected={(o) => setTerms((s) => ({ ...s, contactPersonId: o?.value ?? null }))}
                                placeholder={t('crm.quotes.form.contactPlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        <div className="md:col-span-2">
                            <FormField label={t('crm.quotes.field.billingAddress')}>
                                <Textarea
                                    id={`${prefix}-billing`}
                                    value={terms.billingAddress}
                                    onChange={(e) => setTerms((s) => ({ ...s, billingAddress: e.target.value }))}
                                    rows={2}
                                    maxLength={500}
                                />
                            </FormField>
                        </div>
                    </div>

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
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id={`${prefix}-save`}>
                        {revising ? t('crm.quotes.form.saveRevision') : t('crm.quotes.form.saveQuote')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
