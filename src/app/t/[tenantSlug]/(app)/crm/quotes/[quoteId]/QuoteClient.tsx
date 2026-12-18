'use client';

/**
 * One CRM quote (Inflect Business P06.3c).
 *
 *   Offer          the current revision as offered: buyer, seller, lines,
 *                  totals by tax rate, the approval it needs, and its place
 *                  in the finance queue once accepted
 *   Document       the printable PDF in Bulgarian or English, and customer
 *                  links (made, read, revoked)
 *   Presentations  how the offer was presented, logged by hand
 *   History        the current revision's decisions and every revision
 *
 * The header carries the steps the server would take from this person now
 * (`canDecide`): submit and approve are one click each; return, decline and
 * accept ask what the step needs. Writing the next revision is offered while
 * the person may work the deal and the quote is not accepted. Every step
 * names the content hash on screen, so a revision replaced meanwhile (another
 * tab, another person) is refused rather than decided; the page then reads
 * again and shows the quote as the server holds it.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { Check, CircleCheck, FilePen, Presentation, Send, Undo2, X } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { useToast } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmHref, useCrmT, useMemberName } from '../../_shared/use-crm-ui';
import { OpenOrderModal } from '../../orders/OpenOrderModal';
import { QuoteDecisionModal } from '../QuoteDecisionModal';
import { QuoteLinkModal } from '../QuoteLinkModal';
import { QuotePresentationModal } from '../QuotePresentationModal';
import { QuoteTermsModal } from '../QuoteTermsModal';
import {
    formatQuoteMoney,
    newQuoteCommandId,
    QUOTE_STATUS_VARIANT,
    type QuoteDetailWire,
    type QuoteDialogDecision,
    type QuoteLinkWire,
    type QuotePresentationWire,
} from '../quote-ui';
import { QuoteDocumentPanel } from './QuoteDocumentPanel';
import { QuoteHistoryPanel } from './QuoteHistoryPanel';
import { QuoteOfferPanel } from './QuoteOfferPanel';
import { QuotePresentationsPanel } from './QuotePresentationsPanel';

type TabKey = 'offer' | 'document' | 'presentations' | 'history';

export function QuoteClient({
    detail,
    links,
    presentations,
}: {
    detail: QuoteDetailWire;
    links: QuoteLinkWire[];
    presentations: QuotePresentationWire[];
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const router = useRouter();
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const [tab, setTab] = useState<TabKey>('offer');
    const [revising, setRevising] = useState(false);
    const [asking, setAsking] = useState<QuoteDialogDecision | null>(null);
    const [makingLink, setMakingLink] = useState(false);
    const [logging, setLogging] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [openingOrder, setOpeningOrder] = useState(false);

    const { quote, current, decision } = detail;
    const can = decision.canDecide;
    const mayRevise = quote.canWork && current.effectiveStatus !== 'ACCEPTED';
    const documentLocale = locale.startsWith('bg') ? 'bg' : 'en';

    function reload() {
        router.refresh();
    }

    async function decide(action: 'SUBMIT' | 'APPROVE') {
        setBusy(action);
        const result = await crmSend(
            apiUrl(`/crm/quote-revisions/${current.id}/decisions`),
            'POST',
            { action, expectedHash: current.contentHash, commandId: newQuoteCommandId(`crm-quote-${action.toLowerCase()}`) },
            t('crm.quotes.decision.failed'),
        );
        setBusy(null);
        if (result.ok) toast.success(t(`crm.quotes.decision.${action}.toast`));
        else toast.error(result.message);
        reload();
    }

    async function offerToFinance() {
        setBusy('OFFER');
        const result = await crmSend<{ rows: Array<{ outcome: string; exclusion: { message: string } | null }> }>(
            apiUrl('/crm/finance/intents'),
            'POST',
            { revisionIds: [current.id], documentLocale },
            t('crm.quotes.finance.offerFailed'),
        );
        setBusy(null);
        if (!result.ok) toast.error(result.message);
        else {
            const row = result.body.rows[0];
            if (row?.exclusion) toast.error(row.exclusion.message);
            else toast.success(t('crm.quotes.finance.offered'));
        }
        reload();
    }

    async function revoke(linkId: string) {
        const result = await crmSend(apiUrl(`/crm/quote-document-links/${linkId}/revoke`), 'POST', {}, t('crm.quotes.link.revokeFailed'));
        if (result.ok) toast.success(t('crm.quotes.link.revoked'));
        else toast.error(result.message);
        reload();
    }

    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('crm.quotes.field.status'),
            value: t(`crm.quotes.status.${current.effectiveStatus}`),
            variant: QUOTE_STATUS_VARIANT[current.effectiveStatus],
            id: 'crm-quote-status',
        },
        { label: t('crm.quotes.field.revision'), value: t('crm.quotes.revisionLabel', { number: current.revisionNumber }), id: 'crm-quote-revision' },
        { label: t('crm.quotes.total.gross'), value: formatQuoteMoney(current.gross, current.currency, locale), id: 'crm-quote-meta-gross' },
        { label: t('crm.quotes.field.validUntil'), value: formatDate(current.validUntil) },
        { label: t('crm.quotes.field.account'), value: quote.accountName, href: href(`crm/accounts/${quote.accountId}`) },
    ];

    const actions = (
        <div className="flex flex-wrap gap-compact">
            {can.SUBMIT && (
                <Button variant="secondary" icon={<Send />} onClick={() => void decide('SUBMIT')} loading={busy === 'SUBMIT'} disabled={busy !== null} id="crm-quote-submit">
                    {t('crm.quotes.decision.SUBMIT.action')}
                </Button>
            )}
            {can.APPROVE && (
                <Button variant="secondary" icon={<Check />} onClick={() => void decide('APPROVE')} loading={busy === 'APPROVE'} disabled={busy !== null} id="crm-quote-approve">
                    {t('crm.quotes.decision.APPROVE.action')}
                </Button>
            )}
            {can.RETURN && (
                <Button variant="secondary" icon={<Undo2 />} onClick={() => setAsking('RETURN')} disabled={busy !== null} id="crm-quote-return">
                    {t('crm.quotes.decision.RETURN.action')}
                </Button>
            )}
            {decision.canRecord.presentation && current.effectiveStatus === 'APPROVED' && (
                <Button variant="secondary" icon={<Presentation />} onClick={() => setLogging(true)} disabled={busy !== null} id="crm-quote-present">
                    {t('crm.quotes.presentation.new')}
                </Button>
            )}
            {can.ACCEPT && (
                <Button variant="secondary" icon={<CircleCheck />} onClick={() => setAsking('ACCEPT')} disabled={busy !== null} id="crm-quote-accept">
                    {t('crm.quotes.decision.ACCEPT.action')}
                </Button>
            )}
            {can.DECLINE && (
                <Button variant="secondary" icon={<X />} onClick={() => setAsking('DECLINE')} disabled={busy !== null} id="crm-quote-decline">
                    {t('crm.quotes.decision.DECLINE.action')}
                </Button>
            )}
            {mayRevise && (
                <Button variant="secondary" icon={<FilePen />} onClick={() => setRevising(true)} disabled={busy !== null} id="crm-quote-revise">
                    {t('crm.quotes.form.reviseOpen')}
                </Button>
            )}
        </div>
    );

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[
                { label: t('crm.deals.title'), href: href('crm/deals') },
                { label: quote.dealTitle, href: href(`crm/deals?deal=${quote.dealId}`) },
                { label: quote.reference },
            ]}
            title={t('crm.quotes.title', { reference: quote.reference, deal: quote.dealTitle })}
            meta={<MetaStrip items={meta} />}
            actions={actions}
            tabs={[
                { key: 'offer', label: t('crm.quotes.tab.offer') },
                { key: 'document', label: t('crm.quotes.tab.document'), count: links.length },
                { key: 'presentations', label: t('crm.quotes.tab.presentations'), count: presentations.length },
                { key: 'history', label: t('crm.quotes.tab.history'), count: detail.revisions.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            {tab === 'offer' && <QuoteOfferPanel detail={detail} offering={busy === 'OFFER'} onOffer={() => void offerToFinance()} onOpenOrder={() => setOpeningOrder(true)} />}
            {tab === 'document' && (
                <QuoteDocumentPanel
                    detail={detail}
                    links={links}
                    memberName={memberName}
                    onMakeLink={() => setMakingLink(true)}
                    onRevoke={(id) => void revoke(id)}
                />
            )}
            {tab === 'presentations' && (
                <QuotePresentationsPanel
                    presentations={presentations}
                    mayLog={decision.canRecord.presentation}
                    memberName={memberName}
                    onLog={() => setLogging(true)}
                />
            )}
            {tab === 'history' && <QuoteHistoryPanel detail={detail} memberName={memberName} />}

            <QuoteTermsModal
                target={{ kind: 'revise', detail }}
                open={revising}
                onClose={() => setRevising(false)}
                onDone={() => {
                    setRevising(false);
                    toast.success(t('crm.quotes.form.revised'));
                    reload();
                }}
            />
            {asking && (
                <QuoteDecisionModal
                    decision={asking}
                    revision={{ id: current.id, contentHash: current.contentHash }}
                    open
                    onClose={() => setAsking(null)}
                    onDone={() => {
                        toast.success(t(`crm.quotes.decision.${asking}.toast`));
                        setAsking(null);
                        reload();
                    }}
                />
            )}
            <QuoteLinkModal
                revisionId={current.id}
                defaultLocale={documentLocale}
                open={makingLink}
                onClose={() => setMakingLink(false)}
                onMade={reload}
            />
            <QuotePresentationModal
                revision={{ id: current.id, contentHash: current.contentHash }}
                liveLinks={links.filter((l) => l.state === 'LIVE')}
                open={logging}
                onClose={() => setLogging(false)}
                onDone={() => {
                    setLogging(false);
                    toast.success(t('crm.quotes.presentation.logged'));
                    reload();
                }}
            />
            <OpenOrderModal
                revisionId={current.id}
                open={openingOrder}
                onClose={() => setOpeningOrder(false)}
                onDone={({ existing }) => {
                    setOpeningOrder(false);
                    toast.success(t(existing ? 'crm.quotes.order.existing' : 'crm.quotes.order.opened'));
                    reload();
                }}
            />
        </EntityDetailLayout>
    );
}
