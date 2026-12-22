'use client';

/**
 * The evidence given in answer to a request (#6039).
 *
 * Someone the request was sent to links existing evidence or uploads a file,
 * which becomes evidence in the library and is linked here at once. Linking
 * never changes the evidence itself. Links change only while the request is
 * open or returned (`actions.link`); otherwise the list is read-only.
 *
 * Unlinking waits five seconds behind an Undo (Epic 67): the row leaves the
 * list at once and the DELETE is sent only if nobody undoes it.
 */
import { useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { TextLink } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { unwrapCappedList, type CappedList } from '@/lib/list-backfill-cap';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { EVIDENCE_REQUESTS_ENDPOINT, refusalMessage, type EvidenceRequestRow } from './request-types';

export function EvidenceLinker({
    tenantSlug,
    request,
    onChanged,
    setOptimistic,
}: {
    tenantSlug: string;
    request: EvidenceRequestRow;
    /** The request as the server now holds it. */
    onChanged: (row: EvidenceRequestRow) => void;
    /** Paint a change before the server confirms it; `null` restores the server's copy. */
    setOptimistic: (row: EvidenceRequestRow | null) => void;
}) {
    const t = useTranslations('audits');
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const apiUrl = useTenantApiUrl();
    const fileRef = useRef<HTMLInputElement>(null);
    const [picked, setPicked] = useState('');
    const [busy, setBusy] = useState(false);
    const canLink = request.actions.link;

    // The library, for the picker; only fetched when links can change.
    const library = useTenantSWR<CappedList<{ id: string; title: string }>>(canLink ? '/evidence' : null);
    const options = useMemo<ComboboxOption[]>(() => {
        const linked = new Set(request.evidence.map((e) => e.id));
        return unwrapCappedList(library.data ?? { rows: [], truncated: false })
            .filter((e) => !linked.has(e.id))
            .map((e) => ({ value: e.id, label: e.title }));
    }, [library.data, request.evidence]);

    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(request.id)}/evidence`;

    async function link(evidenceId: string): Promise<boolean> {
        const res = await fetch(apiUrl(base), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ evidenceId }),
        });
        if (!res.ok) {
            toast.error(await refusalMessage(res, t('evidenceRequests.evidence.failed')));
            return false;
        }
        onChanged((await res.json()) as EvidenceRequestRow);
        toast.success(t('evidenceRequests.evidence.linked'));
        return true;
    }

    async function linkPicked() {
        if (!picked) return;
        setBusy(true);
        try {
            if (await link(picked)) setPicked('');
        } catch {
            toast.error(t('evidenceRequests.evidence.failed'));
        } finally {
            setBusy(false);
        }
    }

    async function uploadAndLink(file: File) {
        setBusy(true);
        try {
            const form = new FormData();
            form.append('file', file);
            form.append('title', file.name);
            const res = await fetch(apiUrl('/evidence/uploads'), { method: 'POST', body: form });
            if (!res.ok) {
                toast.error(await refusalMessage(res, t('evidenceRequests.evidence.failed')));
                return;
            }
            const uploaded = (await res.json()) as { id: string };
            await link(uploaded.id);
        } catch {
            toast.error(t('evidenceRequests.evidence.failed'));
        } finally {
            setBusy(false);
            if (fileRef.current) fileRef.current.value = '';
        }
    }

    const unlinkEvidence = (evidenceId: string) => {
        const snapshot = request;
        setOptimistic({ ...request, evidence: request.evidence.filter((e) => e.id !== evidenceId) });
        triggerUndoToast({
            message: t('evidenceRequests.evidence.unlinked'),
            undoMessage: t('evidenceRequests.evidence.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`${base}/${encodeURIComponent(evidenceId)}`), { method: 'DELETE' });
                if (!res.ok) throw new Error(await refusalMessage(res, t('evidenceRequests.evidence.failed')));
                onChanged((await res.json()) as EvidenceRequestRow);
            },
            undoAction: () => setOptimistic(snapshot),
            onError: () => {
                setOptimistic(snapshot);
                toast.error(t('evidenceRequests.evidence.failed'));
            },
        });
    };

    return (
        <div className="space-y-default" id="evidence-request-evidence">
            {request.evidence.length === 0 ? (
                <p className="text-sm text-content-muted" id="evidence-request-no-evidence">
                    {t('evidenceRequests.detail.noEvidence')}
                </p>
            ) : (
                <ul className="space-y-tight">
                    {request.evidence.map((e) => (
                        // A row is as tall as its link's tap area on touch, so two titles never share one.
                        <li key={e.id} className="flex flex-wrap items-center justify-between gap-tight pointer-coarse:min-h-11">
                            {/* An upload's title is its file name: often long, with no space to break at. */}
                            <TextLink
                                href={`/t/${tenantSlug}/evidence?ev=${encodeURIComponent(e.id)}`}
                                className="min-w-0 text-sm font-normal wrap-anywhere"
                                id={`evidence-request-evidence-${e.id}`}
                            >
                                {e.title}
                            </TextLink>
                            {canLink && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => unlinkEvidence(e.id)}
                                    id={`evidence-request-unlink-${e.id}`}
                                >
                                    {t('evidenceRequests.evidence.unlink')}
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            {canLink && (
                <div className="flex flex-wrap items-end gap-tight">
                    <div className="min-w-0 flex-1 basis-64">
                        <Combobox
                            id="evidence-request-pick"
                            options={options}
                            selected={options.find((o) => o.value === picked) ?? null}
                            setSelected={(o) => setPicked(o?.value ?? '')}
                            placeholder={t('evidenceRequests.evidence.pickPlaceholder')}
                            loading={library.isLoading}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full', 'aria-label': t('evidenceRequests.evidence.pick') }}
                            caret
                        />
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void linkPicked()}
                        disabled={busy || !picked}
                        id="evidence-request-link"
                    >
                        {t('evidenceRequests.evidence.link')}
                    </Button>
                    <input
                        ref={fileRef}
                        type="file"
                        className="hidden"
                        id="evidence-request-file"
                        onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void uploadAndLink(f);
                        }}
                    />
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => fileRef.current?.click()}
                        disabled={busy}
                        id="evidence-request-upload"
                    >
                        {busy ? t('evidenceRequests.evidence.uploading') : t('evidenceRequests.evidence.upload')}
                    </Button>
                </div>
            )}
        </div>
    );
}
