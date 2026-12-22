'use client';

/**
 * The evidence requests of one audit, on the audit's pane (#6039).
 *
 * How many are still with the client or awaiting a decision, the first few
 * with their status, a link to all of them, and a Request button for someone
 * doing audit fieldwork while the audit is not completed or cancelled. In
 * Infleqt Audit, beside it, "Copy from a prior audit" (1d) copies an earlier
 * audit's requests in as drafts, and "Find and replace" (4Up) changes a text
 * across this audit's request titles and descriptions.
 */
import { useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useAuditRequestFeatures } from '@/components/evidence-requests/use-audit-request-features';

import { requestFormHref } from './RequestFormPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { cn } from '@inflect/ui/lib/cn';
import {
    EVIDENCE_REQUESTS_ENDPOINT,
    REQUEST_LIST_READ,
    STATUS_VARIANT,
    useRequestStatusLabel,
    type EvidenceRequestListPayload,
    type RequestStatus,
} from './request-types';

// Infleqt Audit 1d: loaded only when opened, so no other audit pane carries it.
const CopyForwardModal = dynamic(() => import('./CopyForwardModal').then((m) => m.CopyForwardModal), { ssr: false });
// Infleqt Audit 4Up: likewise loaded only when opened.
const FindReplaceModal = dynamic(() => import('./FindReplaceModal').then((m) => m.FindReplaceModal), { ssr: false });

/** Requests still in play: with the client, or awaiting the auditor's decision. */
export const OUTSTANDING: readonly RequestStatus[] = ['OPEN', 'RETURNED', 'SUBMITTED'];

/** How many rows the pane shows before "View all". */
const SHOWN = 5;

export function AuditRequestsPanel({
    tenantSlug,
    auditId,
    readOnly,
    mayDoFieldwork,
}: {
    tenantSlug: string;
    auditId: string;
    readOnly: boolean;
    mayDoFieldwork: boolean;
}) {
    const t = useTranslations('audits');
    const statusLabel = useRequestStatusLabel();
    const [copyOpen, setCopyOpen] = useState(false);
    const [replaceOpen, setReplaceOpen] = useState(false);
    // Copy forward and find and replace are the audit edition's, for fieldwork on a live audit.
    const auditFeatures = useAuditRequestFeatures();
    const mayCopyForward = auditFeatures && mayDoFieldwork && !readOnly;
    const query = useTenantSWR<EvidenceRequestListPayload>(
        `${EVIDENCE_REQUESTS_ENDPOINT}?auditId=${encodeURIComponent(auditId)}`,
        REQUEST_LIST_READ,
    );
    const router = useRouter();
    /** Requests of this audit changed here: its list, and the pages kept from before. */
    const reload = () => {
        void query.mutate();
        router.refresh();
    };
    const rows = useMemo(() => query.data?.requests ?? [], [query.data]);
    const open = rows.filter((r) => OUTSTANDING.includes(r.status)).length;

    return (
        <div id="audit-evidence-requests">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3}>
                    {/* Past the read cap the count is of the requests read: at least that many. */}
                    {query.data?.truncated
                        ? t('evidenceRequests.panel.headingAtLeast', { open })
                        : t('evidenceRequests.panel.heading', { open })}
                </Heading>
                <div className="flex flex-wrap gap-tight">
                    <TextLink
                        href={`/t/${tenantSlug}/audits/requests?audit=${encodeURIComponent(auditId)}`}
                        tone="muted"
                        className="self-center text-sm"
                        id="audit-evidence-requests-all"
                    >
                        {t('evidenceRequests.panel.viewAll')}
                    </TextLink>
                    {mayCopyForward && (
                        <Button variant="ghost" size="sm" onClick={() => setCopyOpen(true)} id="copy-forward-evidence-requests-btn">
                            {t('evidenceRequests.panel.copyForward')}
                        </Button>
                    )}
                    {mayCopyForward && rows.length > 0 && (
                        <Button variant="ghost" size="sm" onClick={() => setReplaceOpen(true)} id="find-replace-evidence-requests-btn">
                            {t('evidenceRequests.panel.findReplace')}
                        </Button>
                    )}
                    {mayDoFieldwork && !readOnly && (
                        // The form is a page of its own (4Uc), coming back to this audit.
                        <Link
                            href={requestFormHref(tenantSlug, {
                                auditId,
                                back: `/t/${tenantSlug}/audits?selected=${encodeURIComponent(auditId)}`,
                            })}
                            className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'gap-tight')}
                            id="new-audit-evidence-request-btn"
                        >
                            <Plus aria-hidden className="size-4" />
                            {t('evidenceRequests.panel.new')}
                        </Link>
                    )}
                </div>
            </div>
            {rows.length === 0 && !query.isLoading ? (
                <p className="text-sm text-content-muted" id="audit-evidence-requests-none">
                    {t('evidenceRequests.panel.none')}
                </p>
            ) : (
                rows.slice(0, SHOWN).map((r) => (
                    <ShadedRow key={r.id} className="mb-2">
                        <div className="flex flex-wrap items-center justify-between gap-tight">
                            <TextLink
                                href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(r.id)}`}
                                className="min-w-0 text-sm wrap-anywhere"
                                id={`audit-evidence-request-link-${r.id}`}
                            >
                                {`${r.label} · ${r.title}`}
                            </TextLink>
                            <StatusBadge variant={STATUS_VARIANT[r.status]}>{statusLabel(r.status)}</StatusBadge>
                        </div>
                    </ShadedRow>
                ))
            )}
            {mayCopyForward && copyOpen && (
                <CopyForwardModal open={copyOpen} setOpen={setCopyOpen} auditId={auditId} onCopied={reload} />
            )}
            {mayCopyForward && replaceOpen && (
                <FindReplaceModal open={replaceOpen} setOpen={setReplaceOpen} auditId={auditId} onReplaced={reload} />
            )}
        </div>
    );
}
