'use client';

/**
 * THE VERSION HISTORY BESIDE THE AGENT-FLOW CANVAS (Phase 3.1 of
 * `docs/ai-architecture/langflow.md`).
 *
 * Every row is a plain link to the same page at `?version=<id>`, which draws
 * that version read-only; the newest version's row carries no parameter,
 * because the newest is the one the editor opens. The rows come from
 * `getAgentProfile`, the read the page already makes, so this panel reads
 * nothing, writes nothing, and shows a person exactly as the Behaviour tab does
 * (a name, "you", or "a former member"), in the same words.
 *
 * It is not the process canvas's `CanvasHistorySidebar`. That one fetches a
 * process map's snapshots by map id and offers Restore, which writes the map's
 * graph back; an agent's version is never written back. It is edited into a
 * new DRAFT that a second person approves.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { agentFlowHref } from '@/lib/processes/agent-view/agent-canvas-link';

/** A person as the profile read shows them: never an id. */
interface HistoryPerson {
    label: string | null;
    isViewer: boolean;
}

/** One version of the profile, as `getAgentProfile` returns it, narrowed to what the panel shows. */
export interface AgentFlowHistoryEntry {
    id: string;
    version: number;
    status: string;
    author: HistoryPerson;
    createdAt: string;
    decidedBy: HistoryPerson | null;
    decidedAt: string | null;
}

/** The tone of each status, as on the Behaviour tab. APPROVED is the version in force. */
const STATUS_VARIANT = {
    DRAFT: 'neutral',
    SUBMITTED: 'info',
    APPROVED: 'success',
    REJECTED: 'error',
    RETIRED: 'warning',
} as const satisfies Record<string, StatusBadgeVariant>;

type VersionStatus = keyof typeof STATUS_VARIANT;

function isVersionStatus(status: string): status is VersionStatus {
    return Object.hasOwn(STATUS_VARIANT, status);
}

/** A version's status in the Behaviour tab's words, or the stored value for one this build does not know. */
export function useVersionStatus(): (status: string) => { label: string; variant: StatusBadgeVariant } {
    const tStatus = useTranslations('agents.behaviour');
    return (status) =>
        isVersionStatus(status)
            ? { label: tStatus(`status.${status}`), variant: STATUS_VARIANT[status] }
            : { label: status, variant: 'neutral' };
}

export function AgentFlowHistory({
    tenantSlug,
    agentId,
    versions,
    openedVersion,
    olderNotListed,
}: {
    tenantSlug: string;
    agentId: string;
    /** Newest first, as the read returns them. */
    versions: readonly AgentFlowHistoryEntry[];
    openedVersion: number;
    /** The profile has versions the read does not return (it returns the newest 50). */
    olderNotListed: boolean;
}) {
    const t = useTranslations('agentFlow');
    const tBehaviour = useTranslations('agents.behaviour');
    const statusOf = useVersionStatus();
    const byOn = (p: HistoryPerson, at: string | null) =>
        tBehaviour('history.byOn', {
            who: p.isViewer ? tBehaviour('you') : (p.label ?? tBehaviour('unknownMember')),
            when: at ? formatDateTime(at) : '',
        });

    return (
        <nav className="space-y-compact" aria-label={tBehaviour('history.heading')} data-testid="agent-flow-history">
            <Heading level={2}>{tBehaviour('history.heading')}</Heading>
            <ul className="max-h-96 space-y-tight overflow-y-auto">
                {versions.map((v, i) => {
                    const status = statusOf(v.status);
                    const opened = v.version === openedVersion;
                    return (
                        <ShadedRow
                            key={v.id}
                            as="li"
                            padding="sm"
                            interactive
                            selected={opened}
                            className="relative space-y-tight"
                            data-testid={`agent-flow-history-${v.version}`}
                        >
                            <div className="flex flex-wrap items-center justify-between gap-tight">
                                {/* The whole row answers to the link, so a thumb does not have to find the words. */}
                                <Link
                                    href={agentFlowHref(tenantSlug, agentId, { version: i === 0 ? null : v.id })}
                                    prefetch={false}
                                    aria-current={opened ? 'page' : undefined}
                                    className="text-sm font-medium text-content-emphasis after:absolute after:inset-0"
                                >
                                    {tBehaviour('version', { version: v.version })}
                                </Link>
                                <StatusBadge variant={status.variant}>{status.label}</StatusBadge>
                            </div>
                            <p className="break-words text-xs text-content-muted">
                                {tBehaviour('history.author')} {byOn(v.author, v.createdAt)}
                            </p>
                            {v.decidedBy && (
                                <p className="break-words text-xs text-content-muted">
                                    {tBehaviour('history.decider')} {byOn(v.decidedBy, v.decidedAt)}
                                </p>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
            {olderNotListed && <p className="text-xs text-content-subtle">{t('history.olderNotListed')}</p>}
        </nav>
    );
}
