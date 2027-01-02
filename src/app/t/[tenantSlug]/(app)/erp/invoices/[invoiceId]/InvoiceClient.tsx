'use client';

/**
 * One issued document on its own page: what it says, what it comes to, its
 * entries in the ledger and the notes that corrected it. The header holds the
 * next step first (post it, then correct it), and the rest beside it or, on a
 * phone, in the menu.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { Ban, Download, FilePen, FileX, Send } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { groundTextOn } from '@/lib/erp/ground-text';
import {
    cancellationPdfPath, decimalShown, holdCodeOf, INVOICE_STATUS_VARIANT, invoiceMoney, invoicePdfPath, percentShown, type InvoiceDetail, type PolicyWire,
} from '@/lib/erp/invoices-ui';
import { priceSale } from '@/lib/erp/pricing';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Facts, SheetSection } from '../../_shared/RecordSheet';
import { documentVatRows } from '../../_shared/VatCheckLine';
import { useErpT } from '../../_shared/use-erp-ui';
import { EuroTotals } from '../EuroTotals';
import { InvoiceTotals } from '../InvoiceTotals';
import { CancellationModal } from './CancellationModal';
import { NoteFormModal } from './NoteFormModal';
import { PostInvoiceModal } from './PostInvoiceModal';
import { VoidInvoiceModal } from './VoidInvoiceModal';

type Step = 'post' | 'note' | 'void' | 'cancellation';
const STEP_ICON = { post: Send, note: FilePen, void: Ban, cancellation: FileX } as const;
const STEPS: readonly Step[] = ['post', 'note', 'void', 'cancellation'];

export function InvoiceClient({ detail, policies, can, today }: {
    detail: InvoiceDetail;
    policies: readonly PolicyWire[];
    /** The steps the server would take from this person now. */
    can: Readonly<Record<Step, boolean>>;
    /** Today in Sofia. */
    today: string;
}) {
    const t = useErpT();
    const locale = useLocale();
    const router = useRouter();
    const toast = useToast();
    const href = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const [step, setStep] = useState<Step | null>(null);
    const { document: doc, related, journals, voidBlock, vatCheck, cancellation } = detail;
    const language = locale.startsWith('bg') ? 'bg' : 'en';
    const money = (minor: number) => invoiceMoney(minor, doc.currency, locale);
    const kind = t(`erp.invoices.kind.${doc.kind}`);
    const title = doc.documentNumber === null ? t('erp.invoices.detail.titleNoNumber', { kind }) : t('erp.invoices.detail.title', { kind, number: doc.documentNumber });
    const hold = doc.status === 'HELD' ? holdCodeOf(doc.holdCode) : null;

    const steps = STEPS.filter((s) => can[s]);
    const drawnUp = doc.cancelProtocolDay !== null;
    // A protocol already drawn up is only changed, so it is no longer the next step.
    const next = steps[0] === 'void' || (steps[0] === 'cancellation' && drawnUp) ? null : steps[0] ?? null;
    const stepLabel = (s: Step) => t(s === 'cancellation' && drawnUp ? 'erp.invoices.step.cancellationChange' : `erp.invoices.step.${s}`);
    const NextIcon = next && STEP_ICON[next];
    const refreshAfter = (message: string) => {
        setStep(null);
        toast.success(message);
        router.refresh();
    };
    const reread = () => {
        setStep(null);
        toast.error(t('erp.invoices.detail.changed'));
        router.refresh();
    };

    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.invoices.col.status'), value: t(`erp.invoices.status.${doc.status}`), variant: INVOICE_STATUS_VARIANT[doc.status], id: 'erp-invoice-status' },
        { label: t('erp.invoices.field.customer'), value: doc.buyer.legalName },
        { label: t('erp.invoices.col.total'), value: money(doc.grossMinor), id: 'erp-invoice-total' },
        ...(doc.dueDay ? [{ label: t('erp.invoices.field.dueDay'), value: formatDate(doc.dueDay) }] : []),
    ];
    const actions = (steps.length > 0 || doc.documentNumber !== null) && (
        <>
            {next && NextIcon && (
                <PrimaryAction>
                    <Button variant="primary" icon={<NextIcon />} onClick={() => setStep(next)} id={`erp-invoice-${next}-open`}>
                        {stepLabel(next)}
                    </Button>
                </PrimaryAction>
            )}
            {steps.filter((s) => s !== next).map((s) => {
                const Icon = STEP_ICON[s];
                return (
                    <OverflowAction key={s} label={stepLabel(s)} icon={Icon} onSelect={() => setStep(s)}>
                        <Button variant="secondary" icon={<Icon />} onClick={() => setStep(s)} id={`erp-invoice-${s}-open`}>
                            {stepLabel(s)}
                        </Button>
                    </OverflowAction>
                );
            })}
            {doc.documentNumber !== null && (['bg', 'en'] as const).map((lang) => {
                const open = () => window.open(apiUrl(invoicePdfPath(doc.id, lang)), '_blank', 'noopener');
                return (
                    <OverflowAction key={lang} label={t(`erp.invoices.pdf.${lang}`)} icon={Download} onSelect={open}>
                        <Button variant="secondary" icon={<Download />} onClick={open} id={`erp-invoice-pdf-${lang}`}>
                            {t(`erp.invoices.pdf.${lang}`)}
                        </Button>
                    </OverflowAction>
                );
            })}
        </>
    );
    const party = (p: { address?: string | null; vatNumber: string | null }, name: string, number: string | null) => [
        [t('erp.invoices.party.name'), name] as const,
        ...(number ? [[t('erp.invoices.party.number'), number] as const] : []),
        ...(p.vatNumber ? [[t('erp.invoices.party.vatNumber'), p.vatNumber] as const] : []),
        ...(p.address ? [[t('erp.invoices.party.address'), p.address] as const] : []),
    ];

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.invoices.title'), href: href(`/erp/invoices?book=${doc.bookId}`) }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={actions || undefined}
        >
            <div className="space-y-section">
                {doc.status === 'HELD' && (
                    <InlineNotice variant="warning" title={t('erp.invoices.hold.title')} id="erp-invoice-held">
                        {hold && t(`erp.invoices.hold.${hold}`)} {t('erp.invoices.hold.next')}
                    </InlineNotice>
                )}
                {doc.status === 'VOIDED' && (
                    <InlineNotice variant="info" id="erp-invoice-voided">
                        {t('erp.invoices.voided', {
                            day: doc.voidedAt ? formatDate(doc.voidedAt) : '', reason: doc.voidCode ? t(`erp.invoices.voidCode.${doc.voidCode}`) : '',
                        })}
                    </InlineNotice>
                )}
                {cancellation && (drawnUp || can.cancellation) && (
                    <SheetSection id="erp-invoice-cancellation-facts" title={t('erp.invoices.cancellation.section')}>
                        {doc.cancelProtocolDay ? (
                            <>
                                <Facts
                                    rows={[
                                        [t('erp.invoices.cancellation.drawnUp'), formatDate(doc.cancelProtocolDay)],
                                        [
                                            t('erp.invoices.cancellation.replacement'),
                                            cancellation.replacement ? (
                                                <Link key="replacement" href={href(`/erp/invoices/${cancellation.replacement.id}`)} prefetch={false} className="text-content-emphasis underline">
                                                    {t('erp.invoices.detail.title', { kind, number: cancellation.replacement.documentNumber ?? '' })}
                                                </Link>
                                            ) : t('erp.invoices.cancellation.none'),
                                        ],
                                    ]}
                                />
                                <div className="flex flex-wrap gap-compact">
                                    {(['bg', 'en'] as const).map((lang) => (
                                        <Button
                                            key={lang}
                                            variant="secondary"
                                            icon={<Download />}
                                            id={`erp-invoice-cancellation-pdf-${lang}`}
                                            onClick={() => window.open(apiUrl(cancellationPdfPath(doc.id, lang)), '_blank', 'noopener')}
                                        >
                                            {t(`erp.invoices.cancellation.pdf.${lang}`)}
                                        </Button>
                                    ))}
                                </div>
                                <p className="text-sm text-content-muted">{t('erp.invoices.cancellation.sign')}</p>
                            </>
                        ) : (
                            <p className="text-sm text-content-muted">{t('erp.invoices.cancellation.when')}</p>
                        )}
                    </SheetSection>
                )}
                <SheetSection id="erp-invoice-facts" title={t('erp.invoices.detail.facts')}>
                    <Facts
                        rows={[
                            [t('erp.invoices.field.taxPointDay'), formatDate(doc.taxPointDay)],
                            [t('erp.invoices.field.issueDay'), formatDate(doc.issueDay)],
                            ...(doc.dueDay ? [[t('erp.invoices.field.dueDay'), formatDate(doc.dueDay)] as const] : []),
                            [t('erp.invoices.field.paymentChannel'), t(`erp.invoices.channel.${doc.paymentChannel}`)],
                            ...(doc.eurRate && doc.eurRateDay && doc.eurRateSource
                                ? [
                                    [t('erp.bills.detail.rate'), t('erp.bills.detail.rateValue', { rate: doc.eurRate, currency: doc.currency, day: formatDate(doc.eurRateDay) })] as const,
                                    [t('erp.rates.source'), t(`erp.rates.from.${doc.eurRateSource}`)] as const,
                                ]
                                : []),
                            ...(doc.seller.iban ? [[t('erp.invoices.field.iban'), doc.seller.iban] as const] : []),
                            ...(doc.advance ? [[t('erp.invoices.field.advance'), t('erp.invoices.yes')] as const] : []),
                            ...(doc.noteReason ? [[t('erp.invoices.field.noteReason'), t(`erp.invoices.noteReason.${doc.noteReason}`)] as const] : []),
                        ]}
                    />
                </SheetSection>
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <SheetSection id="erp-invoice-buyer" title={t('erp.invoices.field.customer')}>
                        <Facts rows={[...party(doc.buyer, doc.buyer.legalName, doc.buyer.companyNumber), ...documentVatRows(t, vatCheck, 'issue')]} />
                    </SheetSection>
                    <SheetSection id="erp-invoice-seller" title={t('erp.invoices.party.seller')}>
                        <Facts rows={party(doc.seller, doc.seller.entityLabel, doc.seller.taxpayerId)} />
                    </SheetSection>
                </div>
                <SheetSection id="erp-invoice-lines" title={t('erp.invoices.form.linesTitle')}>
                    <ol className="space-y-compact">
                        {doc.lines.map((l, i) => (
                            <ShadedRow as="li" key={i} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                                <div className="min-w-0 space-y-tight">
                                    <p className="break-words text-content-emphasis">{l.label}</p>
                                    {l.quantity && l.unitPrice && (
                                        <p className="text-content-muted">
                                            {t('erp.invoices.lineSum', {
                                                quantity: decimalShown(l.quantity, locale), unit: l.unit ?? '', price: decimalShown(l.unitPrice, locale), currency: doc.currency,
                                            })}
                                            {l.discountBp ? ` ${t('erp.invoices.lineDiscount', { discount: percentShown(l.discountBp, locale) })}` : ''}
                                        </p>
                                    )}
                                    <p className="break-words text-content-muted">
                                        {l.ground ? groundTextOn(l.ground, doc.issueDay)[language] : t('erp.invoices.lineRate', { rate: percentShown(l.vatRateBp, locale) })}
                                    </p>
                                </div>
                                <p className="tabular-nums text-content-default">{money(l.netMinor)}</p>
                            </ShadedRow>
                        ))}
                    </ol>
                    <InvoiceTotals id="erp-invoice-totals" sale={priceSale(doc.lines)} currency={doc.currency} />
                    <EuroTotals id="erp-invoice-euro" lines={doc.lines} currency={doc.currency} eurRate={doc.eurRate} />
                </SheetSection>
                {doc.status !== 'HELD' && (
                    <SheetSection id="erp-invoice-ledger" title={t('erp.invoices.detail.ledger')}>
                        {journals.length === 0 ? (
                            <p className="text-sm text-content-muted">{t(can.post ? 'erp.invoices.detail.notPosted' : 'erp.invoices.detail.nothingPosted')}</p>
                        ) : (
                            <ul className="space-y-tight text-sm">
                                {journals.map((j) => (
                                    <li key={j.id} className="break-words text-content-muted">
                                        <Link href={href(`/erp/journals/${j.id}`)} prefetch={false} className="text-content-emphasis underline">
                                            {j.number === null ? t('erp.invoices.detail.journalDraft') : t('erp.invoices.detail.journal', { number: String(j.number) })}
                                        </Link>
                                        {' · '}
                                        {formatDate(j.entryDate)}
                                        {j.status === 'DRAFT' && ` · ${t('erp.invoices.detail.journalWaits')}`}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </SheetSection>
                )}
                {doc.status === 'ISSUED' && (related.length > 0 || (voidBlock && voidBlock !== 'NOT_ISSUED')) && (
                    <SheetSection id="erp-invoice-related" title={t(doc.kind === 'INVOICE' ? 'erp.invoices.detail.corrections' : 'erp.invoices.detail.corrects')}>
                        {related.length > 0 && (
                            <ul className="space-y-tight text-sm">
                                {related.map((r) => (
                                    <li key={r.id} className="break-words text-content-muted">
                                        <Link href={href(`/erp/invoices/${r.id}`)} prefetch={false} className="text-content-emphasis underline">
                                            {t('erp.invoices.detail.title', { kind: t(`erp.invoices.kind.${r.kind}`), number: r.documentNumber ?? '' })}
                                        </Link>
                                        {' · '}
                                        {formatDate(r.issueDay)}
                                        {' · '}
                                        {invoiceMoney(r.grossMinor, r.currency, locale)}
                                        {r.status !== 'ISSUED' && ` · ${t(`erp.invoices.status.${r.status}`)}`}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {detail.relatedTruncated && <p className="text-sm text-content-muted">{t('erp.invoices.detail.relatedMore')}</p>}
                        {voidBlock && voidBlock !== 'NOT_ISSUED' && (
                            <p className="text-sm text-content-muted" id="erp-invoice-void-block">{t(`erp.invoices.voidBlock.${voidBlock}`)}</p>
                        )}
                    </SheetSection>
                )}
            </div>
            {step === 'post' && <PostInvoiceModal document={doc} onClose={() => setStep(null)} onDone={() => refreshAfter(t('erp.invoices.post.done'))} onStale={reread} />}
            {step === 'void' && <VoidInvoiceModal document={doc} onClose={() => setStep(null)} onDone={() => refreshAfter(t('erp.invoices.void.done'))} onStale={reread} />}
            {step === 'cancellation' && cancellation && (
                <CancellationModal
                    document={doc}
                    cancellation={cancellation}
                    onClose={() => setStep(null)}
                    onDone={() => refreshAfter(t('erp.invoices.cancellation.done'))}
                    onStale={reread}
                />
            )}
            {step === 'note' && (
                <NoteFormModal
                    invoice={doc}
                    policies={policies}
                    today={today}
                    onClose={() => setStep(null)}
                    onDone={(note) => {
                        setStep(null);
                        toast.success(t('erp.invoices.issued', { number: note.documentNumber ?? '' }));
                        router.push(href(`/erp/invoices/${note.id}`));
                    }}
                />
            )}
        </EntityDetailLayout>
    );
}
