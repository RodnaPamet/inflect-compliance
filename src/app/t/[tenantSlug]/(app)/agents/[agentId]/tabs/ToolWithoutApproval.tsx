'use client';

/**
 * Whether the agent may use one of its proposing tools without an approval
 * (Islestone module 6.3e): what holds now in words, the Owner's button, and
 * anybody's button back, on the grant's own row of the Tools tab.
 *
 * It is drawn only for a tool that has the choice at all, which the tools list
 * names (`automatic.tools`). Where the agent's own rules ask for a person, the
 * list names those too, and the row says so in both states: before, as the
 * reason there is nothing to turn on, and afterwards, as the reason that it does
 * nothing although it is on.
 *
 * Turning it on asks first, since nobody sees what is written from then on.
 * Turning it off does not.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** As `AutomaticObstacle` in `usecases/agent-tool-automatic.ts`, which this file may not import. */
const OBSTACLES = ['NO_POLICY_CARD', 'POLICY_CARD', 'NOT_ASSESSED', 'RISK_TIER', 'AUTONOMY_LEVEL'] as const;

interface Props {
    agentId: string;
    toolName: string;
    /** Since when it does without; null while a person approves. */
    since: string | null;
    /** The agent's own rules that ask for a person. */
    obstacles: readonly string[];
    /** The reader is the workspace's Owner. Turning it off takes only what the tab does. */
    mayTurnOn: boolean;
    onChanged: () => Promise<unknown>;
}

export function ToolWithoutApproval({ agentId, toolName, since, obstacles, mayTurnOn, onChanged }: Props) {
    const t = useTranslations('admin.agentDetail.tools.withoutApproval');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const on = since !== null;

    /** Write it and read the list again; a refusal is said here, beside what it is about. */
    async function change(next: boolean) {
        setBusy(true);
        setError(null);
        try {
            const url = apiUrl(`/admin/agents/${agentId}/tools/automatic`);
            const res = next
                ? await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toolName }) })
                : await fetch(`${url}?tool=${encodeURIComponent(toolName)}`, { method: 'DELETE' });
            if (!res.ok) {
                setError(apiErrorMessage(await res.json().catch(() => null), t('failed')));
            } else {
                toast.success(t(next ? 'done' : 'undone', { toolName }));
            }
            // After a refusal too: the rules may have changed since this was drawn.
            await onChanged().catch(() => undefined);
        } catch {
            setError(t('failed'));
        } finally {
            setBusy(false);
        }
    }

    const known = OBSTACLES.filter((o) => obstacles.includes(o));
    return (
        <div className="max-w-prose space-y-tight" data-testid={`agent-tool-approval-${toolName}`}>
            <p className="text-xs text-content-muted">{on ? t('on', { when: formatDateTime(since) }) : t('asks')}</p>
            {known.length > 0 && (
                <div className="text-xs text-content-muted">
                    <p>{t(on ? 'stillAsks' : 'cannot')}</p>
                    <ul className="list-disc pl-4">
                        {known.map((o) => (
                            <li key={o}>{t(`obstacle.${o}`)}</li>
                        ))}
                    </ul>
                </div>
            )}
            {on && (
                <Button variant="secondary" size="sm" loading={busy} onClick={() => void change(false)} data-testid={`agent-tool-ask-again-${toolName}`}>
                    {t('turnOff')}
                </Button>
            )}
            {!on && obstacles.length === 0 && !mayTurnOn && <p className="text-xs text-content-subtle">{t('onlyOwner')}</p>}
            {!on && obstacles.length === 0 && mayTurnOn && (
                <Button variant="secondary" size="sm" loading={busy} onClick={() => setAsking(true)} data-testid={`agent-tool-do-without-${toolName}`}>
                    {t('turnOn')}
                </Button>
            )}
            {error && (
                <InlineNotice variant="error" onDismiss={() => setError(null)}>
                    {error}
                </InlineNotice>
            )}
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="warning"
                title={t('confirmTitle')}
                description={t('confirmBody', { toolName })}
                confirmLabel={t('turnOn')}
                onConfirm={() => change(true)}
            />
        </div>
    );
}
