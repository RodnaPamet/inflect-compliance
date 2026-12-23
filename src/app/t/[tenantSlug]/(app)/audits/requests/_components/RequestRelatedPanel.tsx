'use client';
/**
 * Related requests (Infleqt Audit 4Uo, #6458; owner decisions 160-163), the
 * Related tab of the auditor's request page.
 *
 * The requests linked to this one, from any audit of the workspace, each a
 * link to its own page. Somebody doing fieldwork links another request by
 * picking it, and unlinks one behind a few seconds' Undo (Epic 67); picking it
 * again inside that window calls the unlink off. A link is two-way, so it shows
 * on the other request too. Firm only: the page renders this tab only in an
 * audit firm's client workspace, and the routes ask again.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';

import {
    EVIDENCE_REQUESTS_ENDPOINT,
    REQUEST_LIST_READ,
    STATUS_VARIANT,
    WHOLE_CHOICE,
    refusalMessage,
    useRequestStatusLabel,
    type EvidenceRequestListPayload,
    type RelatedRequestRow,
    type RelatedRequestsPayload,
} from './request-types';
import { usePendingRemovals } from './use-pending-removals';

/** The requests the picker offers: every other request the viewer sees, not already related. Exported for tests. */
export function relatableOptions(
    all: ReadonlyArray<{ id: string; label: string; title: string; auditTitle: string }>,
    requestId: string,
    related: readonly RelatedRequestRow[],
): ComboboxOption[] {
    const taken = new Set([requestId, ...related.map((r) => r.id)]);
    return all
        .filter((r) => !taken.has(r.id))
        .map((r) => ({ value: r.id, label: `${r.label} · ${r.title} · ${r.auditTitle}` }));
}

export function RequestRelatedPanel({ tenantSlug, requestId }: { tenantSlug: string; requestId: string }) {
    const t = useTranslations('requestPage.related');
    const statusLabel = useRequestStatusLabel();
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const apiUrl = useTenantApiUrl();
    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/related`;
    const { data, error, isLoading, mutate } = useTenantSWR<RelatedRequestsPayload>(base);
    const { hidden, ...removals } = usePendingRemovals(base);
    const related = useMemo(() => (data?.related ?? []).filter((r) => !hidden.has(r.id)), [data, hidden]);
    const editable = data?.editable ?? false;
    const full = data ? related.length >= data.cap : false;

    // The workspace's requests, for the picker; only fetched when links can change.
    const all = useTenantSWR<EvidenceRequestListPayload>(editable ? EVIDENCE_REQUESTS_ENDPOINT : null, REQUEST_LIST_READ);
    // Past the read cap (4UH) that is only the newest audits', and last year's
    // request is what is usually wanted: its audit is chosen and read on its own.
    const [fromAuditId, setFromAuditId] = useState('');
    const auditOptions = useMemo<ComboboxOption[]>(
        () => (all.data?.audits ?? []).map((a) => ({ value: a.id, label: a.title })),
        [all.data],
    );
    const ofAudit = useTenantSWR<EvidenceRequestListPayload>(
        fromAuditId ? `${EVIDENCE_REQUESTS_ENDPOINT}?auditIds=${encodeURIComponent(fromAuditId)}` : null,
        { ...REQUEST_LIST_READ, keepPreviousData: false },
    );
    const source = fromAuditId ? ofAudit : all;
    const options = useMemo(
        () => relatableOptions(source.data?.requests ?? [], requestId, related),
        [source.data, requestId, related],
    );
    const [picked, setPicked] = useState('');
    const [busy, setBusy] = useState(false);

    const link = async () => {
        if (!picked) return;
        // Still linked while its Undo window runs: nothing to send, only the unlink to call off.
        if (removals.putBack(picked)) {
            setPicked('');
            toast.success(t('linked'));
            return;
        }
        setBusy(true);
        try {
            const res = await fetch(apiUrl(base), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestId: picked }),
            });
            if (!res.ok) {
                toast.error(await refusalMessage(res, t('failed')));
                return;
            }
            await mutate((await res.json()) as RelatedRequestsPayload, { revalidate: false });
            setPicked('');
            toast.success(t('linked'));
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(false);
        }
    };

    const unlinkRelated = (row: RelatedRequestRow) => {
        const removal = removals.begin(row.id);
        const toastId = triggerUndoToast({
            message: t('unlinked'),
            undoMessage: t('undo'),
            action: async () => {
                if (!removal.commit()) return;
                const res = await fetch(apiUrl(`${base}/${encodeURIComponent(row.id)}`), { method: 'DELETE' });
                if (!res.ok) throw new Error(await refusalMessage(res, t('failed')));
                await mutate((await res.json()) as RelatedRequestsPayload, { revalidate: false });
                removals.show(row.id);
            },
            undoAction: () => removals.show(row.id),
            onError: () => {
                removals.show(row.id);
                toast.error(t('failed'));
            },
        });
        removal.behind(toastId);
    };

    return (
        <div className="space-y-default text-sm" id="evidence-request-related">
            <p className="text-xs text-content-muted">{t('firmOnly')}</p>
            {error && <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>}
            {!error && !isLoading && related.length === 0 && (
                <p className="text-content-muted" id="evidence-request-related-empty">
                    {t('empty')}
                </p>
            )}
            {related.length > 0 && (
                <ul className="space-y-tight" id="evidence-request-related-list">
                    {related.map((r) => (
                        <ShadedRow as="li" padding="sm" key={r.id} data-related-id={r.id}>
                            <div className="flex flex-wrap items-center justify-between gap-tight">
                                <div className="min-w-0 space-y-tight">
                                    <TextLink
                                        href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(r.id)}`}
                                        className="max-w-full wrap-anywhere"
                                        id={`evidence-request-related-${r.id}`}
                                    >
                                        {`${r.label} · ${r.title}`}
                                    </TextLink>
                                    <div className="flex flex-wrap items-center gap-x-compact gap-y-tight text-xs text-content-muted">
                                        <StatusBadge variant={STATUS_VARIANT[r.status]}>{statusLabel(r.status)}</StatusBadge>
                                        <span className="wrap-anywhere">{r.auditTitle}</span>
                                        {r.dueDate && <span className="tabular-nums">{t('due', { date: formatDate(r.dueDate) })}</span>}
                                    </div>
                                </div>
                                {editable && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => unlinkRelated(r)}
                                        id={`evidence-request-unlink-related-${r.id}`}
                                    >
                                        {t('unlink')}
                                    </Button>
                                )}
                            </div>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {editable && !full && (
                <div className="flex flex-wrap items-end gap-tight">
                    {all.data?.truncated && (
                        <div className="w-full space-y-tight">
                            <p className="text-xs text-content-muted" id="evidence-request-related-truncated">
                                {t('truncated', { count: all.data.requests.length })}
                            </p>
                            <Combobox
                                id="evidence-request-related-audit"
                                options={auditOptions}
                                selected={auditOptions.find((o) => o.value === fromAuditId) ?? null}
                                setSelected={(o) => {
                                    setFromAuditId(o?.value ?? '');
                                    setPicked('');
                                }}
                                placeholder={t('auditPlaceholder')}
                                matchTriggerWidth
                                {...WHOLE_CHOICE}
                                buttonProps={{ ...WHOLE_CHOICE.buttonProps, 'aria-label': t('audit') }}
                                caret
                            />
                        </div>
                    )}
                    <div className="min-w-0 flex-1 basis-64">
                        <Combobox
                            id="evidence-request-related-pick"
                            options={options}
                            selected={options.find((o) => o.value === picked) ?? null}
                            setSelected={(o) => setPicked(o?.value ?? '')}
                            placeholder={t('pickPlaceholder')}
                            loading={source.isLoading}
                            matchTriggerWidth
                            {...WHOLE_CHOICE}
                            buttonProps={{ ...WHOLE_CHOICE.buttonProps, 'aria-label': t('pick') }}
                            caret
                        />
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void link()}
                        disabled={busy || !picked}
                        id="evidence-request-related-link"
                    >
                        {t('link')}
                    </Button>
                </div>
            )}
            {editable && full && (
                <p className="text-xs text-content-muted" id="evidence-request-related-full">
                    {t('full', { cap: data?.cap ?? 0 })}
                </p>
            )}
        </div>
    );
}
