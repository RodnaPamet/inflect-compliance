'use client';

/**
 * The printable offer and its customer links (Inflect Business P06.3c).
 *
 * The PDF opens in a new tab in Bulgarian or English (the workspace's pages
 * may not be framed, so it is not embedded here). A revision never approved
 * prints as a watermarked draft and is never kept; an approved one is the
 * offer, stored once per language, and every later opening serves those same
 * bytes whatever changes in the catalogue, the settings or the template.
 *
 * A customer link lets somebody outside the workspace read the stored offer
 * until it expires or is revoked. Its address is shown once, when it is made.
 */
import { useState } from 'react';
import { ExternalLink, Link2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../../_shared/use-crm-ui';
import { QUOTE_DOCUMENT_LOCALES, type QuoteDetailWire, type QuoteLinkWire } from '../quote-ui';
import { RevokeQuoteLinkDialog } from '../RevokeQuoteLinkDialog';

const LINK_STATE_VARIANT: Record<QuoteLinkWire['state'], StatusBadgeVariant> = { LIVE: 'success', EXPIRED: 'neutral', REVOKED: 'neutral' };

export function QuoteDocumentPanel({
    detail,
    links,
    memberName,
    onMakeLink,
    onRevoke,
}: {
    detail: QuoteDetailWire;
    links: readonly QuoteLinkWire[];
    memberName: (userId: string | null) => string | null;
    onMakeLink: () => void;
    onRevoke: (linkId: string) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [revoking, setRevoking] = useState<string | null>(null);
    const { current, decision } = detail;
    // Every approval is a decision into APPROVED (a submission within the
    // limits, or an approver's): such a revision prints as the offer.
    const offer = decision.decisions.some((d) => d.toStatus === 'APPROVED');

    return (
        <div className="space-y-section" id="crm-quote-document">
            <Card className="space-y-compact" data-testid="crm-quote-pdf">
                <Heading level={3}>{t('crm.quotes.document.pdfTitle')}</Heading>
                <p className="text-sm text-content-muted" id="crm-quote-pdf-kind">
                    {offer ? t('crm.quotes.document.offerHint') : t('crm.quotes.document.draftHint')}
                </p>
                <div className="flex flex-wrap gap-compact">
                    {QUOTE_DOCUMENT_LOCALES.map((l) => (
                        <a
                            key={l}
                            href={apiUrl(`/crm/quote-revisions/${current.id}/document?locale=${l}`)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-tight text-sm font-medium text-content-info hover:underline"
                            id={`crm-quote-pdf-${l}`}
                        >
                            <ExternalLink className="size-4" aria-hidden="true" />
                            {t('crm.quotes.document.open', { language: t(`crm.quotes.locale.${l}`) })}
                        </a>
                    ))}
                </div>
            </Card>

            <section aria-labelledby="crm-quote-links-title" className="space-y-default">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <Heading level={3} id="crm-quote-links-title">
                        {t('crm.quotes.link.listTitle')}
                    </Heading>
                    {decision.canRecord.link && (
                        <Button variant="secondary" size="sm" icon={<Link2 />} onClick={onMakeLink} id="crm-quote-link-new">
                            {t('crm.quotes.link.new')}
                        </Button>
                    )}
                </div>
                {links.length === 0 ? (
                    <EmptyState title={t('crm.quotes.link.emptyTitle')} description={t('crm.quotes.link.emptyDesc')} />
                ) : (
                    <ol className="space-y-compact" id="crm-quote-links">
                        {links.map((link) => (
                            <ShadedRow as="li" key={link.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                                <div className="min-w-0 space-y-tight">
                                    <p className="flex flex-wrap items-center gap-compact">
                                        <span className="font-medium text-content-default">{t(`crm.quotes.locale.${link.locale}`)}</span>
                                        <StatusBadge variant={LINK_STATE_VARIANT[link.state]} size="sm">
                                            {t(`crm.quotes.link.state.${link.state}`)}
                                        </StatusBadge>
                                    </p>
                                    <p className="text-xs text-content-muted">
                                        {t('crm.quotes.link.made', {
                                            who: memberName(link.createdByUserId) ?? '',
                                            when: formatDateTime(link.createdAt),
                                            expires: formatDateTime(link.expiresAt),
                                        })}
                                    </p>
                                    <p className="text-xs text-content-muted">
                                        {link.openCount > 0 && link.lastOpenedAt
                                            ? t('crm.quotes.link.opened', { count: link.openCount, last: formatDateTime(link.lastOpenedAt) })
                                            : t('crm.quotes.link.neverOpened')}
                                    </p>
                                </div>
                                {link.canRevoke && link.state === 'LIVE' && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={<XCircle />}
                                        onClick={() => setRevoking(link.id)}
                                        id={`crm-quote-link-revoke-${link.id}`}
                                    >
                                        {t('crm.quotes.link.revoke')}
                                    </Button>
                                )}
                            </ShadedRow>
                        ))}
                    </ol>
                )}
            </section>
            <RevokeQuoteLinkDialog
                open={revoking !== null}
                setOpen={(next) => {
                    const open = typeof next === 'function' ? next(revoking !== null) : next;
                    if (!open) setRevoking(null);
                }}
                onConfirm={() => {
                    if (revoking) onRevoke(revoking);
                    setRevoking(null);
                }}
            />
        </div>
    );
}
