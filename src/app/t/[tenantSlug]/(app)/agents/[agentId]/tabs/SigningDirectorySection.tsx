'use client';

/**
 * WHERE THIS AGENT PUBLISHES ITS SIGNING KEYS (Agent Pay 2.4, "Know Your
 * Agent"), inside the agent's Spending authority card, over
 * `/admin/agents/:agentId/signing-directory`.
 *
 * An agent that buys signs its requests, and a merchant checks the signature
 * against the keys its operator publishes. The section says which directory is
 * recorded, whether Inflect could use it when it last read it and why not, and
 * which key ids it held at its last valid read. "Not recorded" is said as such:
 * it is no evidence either way, and it raises no finding.
 *
 * It says what VALID does not mean, because the badge is green: nobody has
 * checked that the keys are this agent's.
 *
 * A write is offered only where the server takes it: `viewerMayWrite` is the
 * server's answer for this viewer and this agent, ANDed with the page's
 * edge-aware answer for the register key. While a removal waits in its undo
 * window nothing else is offered, so the delayed DELETE does not clear a
 * directory recorded here after it.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import type { SigningDirectoryOutcome } from '@/lib/agentic/signing-directory';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** `SigningDirectoryState`, as it arrives over JSON. */
interface DirectoryState {
    agentId: string;
    directory: {
        origin: string;
        directoryUrl: string;
        setByUserId: string;
        setAt: string;
        outcome: SigningDirectoryOutcome | null;
        httpStatus: number | null;
        lastCheckedAt: string | null;
        lastValidAt: string | null;
        keyIds: string[];
    } | null;
    holdsSpendingAuthority: boolean;
    viewerMayWrite: boolean;
}

/** Key ids shown before "and N more": a directory may hold a hundred. */
const KEY_IDS_SHOWN = 5;

export function SigningDirectorySection({
    agentId,
    refreshToken,
    onChanged,
    canManageRegistry,
    nameOf,
}: {
    agentId: string;
    refreshToken?: number;
    onChanged?: () => void;
    canManageRegistry: boolean;
    nameOf: (userId: string | null) => string;
}) {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const path = `/admin/agents/${agentId}/signing-directory`;
    const { data, error, mutate } = useTenantSWR<DirectoryState>(path);
    useEffect(() => {
        void mutate();
    }, [refreshToken, mutate]);

    const [editing, setEditing] = useState(false);
    const [checking, setChecking] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [actError, setActError] = useState<string | null>(null);

    /** One write; null on success, else the sentence to show. */
    const send = async (method: 'PUT' | 'POST', body?: unknown): Promise<string | null> => {
        try {
            const res = await fetch(apiUrl(path), {
                method,
                headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const payload = await res.json().catch(() => null);
            if (!res.ok) return apiErrorMessage(payload, t('agentDetail.spending.directory.failed'));
        } catch {
            return t('agentDetail.spending.directory.failed');
        }
        await mutate();
        onChanged?.();
        return null;
    };

    const check = async () => {
        setChecking(true);
        setActError(await send('POST'));
        setChecking(false);
    };

    const removeDirectory = (origin: string) => {
        setActError(null);
        setRemoving(true);
        triggerUndoToast({
            message: t('agentDetail.spending.directory.removing', { origin }),
            undoMessage: t('agentDetail.spending.directory.undo'),
            action: async () => {
                const res = await fetch(apiUrl(path), { method: 'DELETE' });
                if (!res.ok) {
                    const payload = await res.json().catch(() => null);
                    throw new Error(apiErrorMessage(payload, t('agentDetail.spending.directory.removeFailed')));
                }
            },
            undoAction: () => setRemoving(false),
            onCommit: () => {
                void mutate().finally(() => setRemoving(false));
                onChanged?.();
            },
            onError: (err) => {
                setRemoving(false);
                toast.error(err instanceof Error ? err.message : t('agentDetail.spending.directory.removeFailed'));
            },
        });
    };

    const directory = removing ? null : (data?.directory ?? null);
    const offered = canManageRegistry && data?.viewerMayWrite === true && !removing;
    const failing = directory !== null && directory.outcome !== null && directory.outcome !== 'VALID';

    return (
        <section className="space-y-compact border-t border-border-subtle pt-default" data-testid="agent-signing-directory">
            <div className="flex flex-wrap items-center gap-compact">
                <Heading level={3}>{t('agentDetail.spending.directory.heading')}</Heading>
                {data && (
                    <StatusBadge
                        variant={directory?.outcome === 'VALID' ? 'success' : failing ? 'error' : 'neutral'}
                        size="sm"
                        data-testid="agent-signing-directory-state"
                    >
                        {directory === null
                            ? t('agentDetail.spending.directory.state.notRecorded')
                            : directory.outcome === null
                              ? t('agentDetail.spending.directory.state.notChecked')
                              : failing
                                ? t('agentDetail.spending.directory.state.failing')
                                : t('agentDetail.spending.directory.state.valid')}
                    </StatusBadge>
                )}
            </div>
            <p className="text-sm text-content-muted">{t('agentDetail.spending.directory.intro')}</p>

            {error && !data && (
                <InlineNotice variant="error">{t('agentDetail.spending.directory.loadError')}</InlineNotice>
            )}

            {data && directory === null && (
                <p className="text-sm text-content-muted" data-testid="agent-signing-directory-none">
                    {t('agentDetail.spending.directory.none')}
                </p>
            )}

            {directory !== null && (
                <>
                    {failing && directory.outcome !== null && directory.outcome !== 'VALID' && (
                        <InlineNotice variant="error" data-testid="agent-signing-directory-reason">
                            {t(`agentDetail.spending.directory.reason.${directory.outcome}`, {
                                status: String(directory.httpStatus ?? '—'),
                            })}
                            {data?.holdsSpendingAuthority ? ` ${t('agentDetail.spending.directory.raisesFinding')}` : ''}
                        </InlineNotice>
                    )}
                    <dl className="grid gap-compact text-sm sm:grid-cols-2">
                        <DirectoryFact label={t('agentDetail.spending.directory.address')}>
                            <span className="break-all">{directory.origin}</span>
                        </DirectoryFact>
                        <DirectoryFact label={t('agentDetail.spending.directory.recorded')}>
                            {t('agentDetail.spending.byOn', {
                                who: nameOf(directory.setByUserId),
                                at: formatDateTime(directory.setAt),
                            })}
                        </DirectoryFact>
                        <DirectoryFact label={t('agentDetail.spending.directory.lastChecked')}>
                            {directory.lastCheckedAt
                                ? formatDateTime(directory.lastCheckedAt)
                                : t('agentDetail.spending.directory.never')}
                        </DirectoryFact>
                        <DirectoryFact label={t('agentDetail.spending.directory.lastValid')}>
                            {directory.lastValidAt
                                ? formatDateTime(directory.lastValidAt)
                                : t('agentDetail.spending.directory.never')}
                        </DirectoryFact>
                        {directory.keyIds.length > 0 && (
                            <DirectoryFact
                                label={
                                    failing
                                        ? t('agentDetail.spending.directory.keyIdsAtLastValid')
                                        : t('agentDetail.spending.directory.keyIds')
                                }
                            >
                                <ul data-testid="agent-signing-directory-keys">
                                    {directory.keyIds.slice(0, KEY_IDS_SHOWN).map((id) => (
                                        <li key={id} className="break-all font-mono text-xs">
                                            {id}
                                        </li>
                                    ))}
                                    {directory.keyIds.length > KEY_IDS_SHOWN && (
                                        <li className="text-xs text-content-muted">
                                            {t('agentDetail.spending.directory.moreKeys', {
                                                count: directory.keyIds.length - KEY_IDS_SHOWN,
                                            })}
                                        </li>
                                    )}
                                </ul>
                            </DirectoryFact>
                        )}
                    </dl>
                </>
            )}

            {actError && (
                <InlineNotice variant="error" data-testid="agent-signing-directory-error">
                    {actError}
                </InlineNotice>
            )}

            {offered && (
                <div className="flex flex-wrap items-center gap-tight">
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={checking}
                        onClick={() => {
                            setActError(null);
                            setEditing(true);
                        }}
                        data-testid="agent-signing-directory-edit"
                    >
                        {directory === null
                            ? t('agentDetail.spending.directory.record')
                            : t('agentDetail.spending.directory.change')}
                    </Button>
                    {directory !== null && (
                        <>
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                loading={checking}
                                onClick={() => void check()}
                                data-testid="agent-signing-directory-check"
                            >
                                {t('agentDetail.spending.directory.checkNow')}
                            </Button>
                            <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                disabled={checking}
                                onClick={() => removeDirectory(directory.origin)}
                                data-testid="agent-signing-directory-remove"
                            >
                                {t('agentDetail.spending.directory.remove')}
                            </Button>
                        </>
                    )}
                </div>
            )}

            {editing && (
                <SigningDirectoryModal
                    initial={directory?.origin ?? ''}
                    onClose={() => setEditing(false)}
                    onSubmit={async (directoryUrl) => {
                        const failure = await send('PUT', { directoryUrl });
                        if (failure !== null) return failure;
                        setEditing(false);
                        toast.success(t('agentDetail.spending.directory.saved'));
                        return null;
                    }}
                />
            )}
        </section>
    );
}

function DirectoryFact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div>
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-content-emphasis">{children}</dd>
        </div>
    );
}

/** Record or change the address. The server decides whether it is one; its sentence is shown. */
function SigningDirectoryModal({
    initial,
    onClose,
    onSubmit,
}: {
    initial: string;
    onClose: () => void;
    onSubmit: (directoryUrl: string) => Promise<string | null>;
}) {
    const t = useTranslations('admin');
    const [address, setAddress] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        setBusy(true);
        setError(null);
        const failure = await onSubmit(address.trim());
        if (failure === null) return;
        setError(failure);
        setBusy(false);
    }

    return (
        <Modal showModal setShowModal={(o) => (o ? null : onClose())} size="md" preventDefaultClose={busy}>
            <Modal.Header
                title={
                    initial === ''
                        ? t('agentDetail.spending.directory.recordTitle')
                        : t('agentDetail.spending.directory.changeTitle')
                }
                description={t('agentDetail.spending.directory.formIntro')}
            />
            <Modal.Body>
                <div className="space-y-default" data-testid="agent-signing-directory-form">
                    <FormField
                        label={t('agentDetail.spending.directory.addressLabel')}
                        description={t('agentDetail.spending.directory.addressHint')}
                        required
                    >
                        <Input
                            id="agent-signing-directory-address"
                            type="url"
                            inputMode="url"
                            value={address}
                            maxLength={512}
                            placeholder={t('agentDetail.spending.directory.addressPlaceholder')}
                            onChange={(e) => setAddress(e.target.value)}
                        />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" icon={null} data-testid="agent-signing-directory-form-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose} text={t('agentDetail.spending.cancel')} />
                <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={busy || address.trim() === ''}
                    loading={busy}
                    onClick={() => void submit()}
                    data-testid="agent-signing-directory-save"
                    text={t('agentDetail.spending.directory.save')}
                />
            </Modal.Footer>
        </Modal>
    );
}
