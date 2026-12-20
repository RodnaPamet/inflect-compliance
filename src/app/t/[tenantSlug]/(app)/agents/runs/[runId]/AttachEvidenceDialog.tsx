'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CACHE_KEYS } from '@/lib/swr-keys';
import type { CappedList } from '@/lib/list-backfill-cap';
import {
    PROPOSED_EVIDENCE_DESCRIPTION_MAX,
    PROPOSED_EVIDENCE_MAX_CONTROLS,
    PROPOSED_EVIDENCE_TITLE_MAX,
} from '@/lib/agentic/code-execution/proposed-evidence';

interface ControlOption {
    id: string;
    name: string;
    code?: string | null;
    annexId?: string | null;
}

/**
 * "Attach as evidence" for one of a run's code files (agent code execution,
 * Step 5). It QUEUES an EVIDENCE proposal and writes no Evidence: the POST is
 * to the run's `evidence-proposal` route, and the evidence is created only when
 * a person approves the proposal on the proposals page, as themselves. The
 * dialog says so before and after.
 */
export function AttachEvidenceDialog({
    open,
    onClose,
    runId,
    artefactId,
    fileName,
}: {
    open: boolean;
    onClose: () => void;
    runId: string;
    artefactId: string;
    fileName: string;
}) {
    const t = useTranslations('agents');
    const apiUrl = useTenantApiUrl();
    const href = useTenantHref();
    const [title, setTitle] = useState(fileName);
    const [description, setDescription] = useState('');
    const [controlIds, setControlIds] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [queued, setQueued] = useState(false);

    const controlsQuery = useTenantSWR<CappedList<ControlOption>>(open ? CACHE_KEYS.controls.list() : null);
    const options = useMemo<ComboboxOption<ControlOption>[]>(
        () =>
            (controlsQuery.data?.rows ?? []).map((c) => ({
                value: c.id,
                label: `${c.annexId || c.code || '—'}: ${c.name}`,
                keywords: [c.name],
                meta: c,
            })),
        [controlsQuery.data],
    );

    async function submit() {
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(
                apiUrl(`/agent-runs/${encodeURIComponent(runId)}/code-files/${encodeURIComponent(artefactId)}/evidence-proposal`),
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        title: title.trim() || null,
                        description: description.trim() || null,
                        controlIds,
                    }),
                },
            );
            if (!res.ok) {
                setError(apiErrorMessage(await res.json().catch(() => null), t('runs.detail.code.attach.failed')));
                return;
            }
            setQueued(true);
        } catch {
            setError(t('runs.detail.code.attach.failed'));
        } finally {
            setSaving(false);
        }
    }

    const heading = t('runs.detail.code.attach.title');
    const body = t('runs.detail.code.attach.body');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={heading}
            description={body}
        >
            <Modal.Header title={heading} description={body} />
            <Modal.Body>
                {queued ? (
                    <div data-testid="attach-evidence-queued" className="space-y-default">
                        <InlineNotice variant="success">{t('runs.detail.code.attach.queued')}</InlineNotice>
                        <Link href={href('/agents/proposals')} className="text-sm underline underline-offset-2">
                            {t('runs.detail.code.attach.openProposals')}
                        </Link>
                    </div>
                ) : (
                    <div className="space-y-default">
                        <p className="text-sm text-content-muted">
                            {t('runs.detail.code.attach.file')} <span className="font-mono">{fileName}</span>
                        </p>
                        <FormField label={t('runs.detail.code.attach.titleLabel')}>
                            <Input
                                id="attach-evidence-title"
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                maxLength={PROPOSED_EVIDENCE_TITLE_MAX}
                            />
                        </FormField>
                        <FormField label={t('runs.detail.code.attach.descriptionLabel')}>
                            <Textarea
                                id="attach-evidence-description"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                rows={3}
                                maxLength={PROPOSED_EVIDENCE_DESCRIPTION_MAX}
                            />
                        </FormField>
                        <FormField
                            label={t('runs.detail.code.attach.controlsLabel')}
                            description={t('runs.detail.code.attach.controlsHint', { max: PROPOSED_EVIDENCE_MAX_CONTROLS })}
                        >
                            <Combobox<true, ControlOption>
                                id="attach-evidence-controls"
                                multiple
                                options={options}
                                selected={options.filter((o) => controlIds.includes(o.value))}
                                setSelected={(opts) => setControlIds(opts.slice(0, PROPOSED_EVIDENCE_MAX_CONTROLS).map((o) => o.value))}
                                placeholder={t('runs.detail.code.attach.controlsPlaceholder')}
                                searchPlaceholder={t('runs.detail.code.attach.controlsSearch')}
                                emptyState={t('runs.detail.code.attach.controlsEmpty')}
                                matchTriggerWidth
                                forceDropdown
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        {error && (
                            <p className="text-sm text-content-error" role="alert" id="attach-evidence-error">
                                {error}
                            </p>
                        )}
                    </div>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {queued ? t('runs.detail.code.attach.close') : t('runs.detail.code.attach.cancel')}
                    </Button>
                    {!queued && (
                        <Button
                            variant="primary"
                            id="attach-evidence-submit"
                            onClick={() => void submit()}
                            disabled={saving}
                            loading={saving}
                        >
                            {t('runs.detail.code.attach.submit')}
                        </Button>
                    )}
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
