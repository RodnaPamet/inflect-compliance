'use client';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { SkeletonCard } from '@/components/ui/skeleton';
import { useState, useEffect } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AppIcon, type AppIconName } from '@/components/icons/AppIcon';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { Card, cardVariants } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { cn } from '@inflect/ui/lib/cn';
import { RelianceSnapshotBlock } from '@/components/audits/RelianceSnapshotBlock';
import { apiErrorMessage } from '@/lib/api-error';
import { humanizeSnakeCase } from '@/lib/audit/activity-humanize';
import { ShadedRow } from '@/components/ui/shaded-row';

type ReturnChannelKind = 'COMMENT' | 'EVIDENCE_REQUEST' | 'FINDING' | 'QUESTION';
const KINDS: ReturnChannelKind[] = ['COMMENT', 'EVIDENCE_REQUEST', 'FINDING', 'QUESTION'];
interface SubmittedRow { id: string; kind: ReturnChannelKind; body: string; itemName?: string; }

const ENTITY_ICON: Record<string, AppIconName> = {
    CONTROL: 'controls', POLICY: 'policies', EVIDENCE: 'evidence', FILE: 'overview', ISSUE: 'warning',
    READINESS_REPORT: 'dashboard', FRAMEWORK_COVERAGE: 'frameworks',
};

// getPackByShareToken (audit-readiness/sharing.ts) — public share payload.
interface SharedPackData {
    pack: {
        id: string;
        name: string;
        status: 'DRAFT' | 'FROZEN' | 'EXPORTED';
        frozenAt: string | null;
    };
    cycle: { name: string; frameworkKey: string; frameworkVersion: string };
    items: Array<{
        id: string;
        entityType: 'CONTROL' | 'POLICY' | 'EVIDENCE' | 'FILE' | 'ISSUE' | 'READINESS_REPORT' | 'FRAMEWORK_COVERAGE';
        entityId: string;
        snapshotJson: string;
    }>;
    /** The workspace's language, which the page is shown in (#5996). */
    locale?: string;
    /** Catalogue text in the snapshots, source → translation (#5996). */
    translations?: Record<string, string>;
}

type PackItem = SharedPackData['items'][number];

/**
 * The name an item is listed by. The Statement of Applicability a freeze
 * attaches (#4129) is named in words, in the auditor's language.
 */
function itemDisplayName(
    item: PackItem,
    soaName: (framework: string) => string,
    text: (source: string) => string = (source) => source,
): string {
    try {
        const snap = JSON.parse(item.snapshotJson || '{}');
        if (snap.type === 'SOA_REPORT') return soaName(snap.frameworkName || snap.framework || '');
        if (snap.code) return snap.code;
        const named = snap.title || snap.name;
        return named ? text(named) : item.entityId;
    } catch {
        return item.entityId;
    }
}
/** One row of a frozen Statement of Applicability (`packs.ts`, type SOA_REPORT). */
interface SoaEntrySnapshot {
    code?: string;
    title?: string;
    section?: string | null;
    applicable?: boolean;
    justification?: string | null;
    status?: string | null;
    controlRefs?: string;
    evidenceCount?: number;
}

// Parsed `snapshotJson` blob — heterogeneous per entity type, all optional.
interface PackSnapshot {
    type?: string;
    code?: string;
    title?: string;
    name?: string;
    status?: string;
    description?: string;
    /** A CONTROL snapshot stores its text as `objective`, not `description` (#6031). */
    objective?: string;
    /** A SOA_REPORT snapshot's rows (#6031). */
    entries?: SoaEntrySnapshot[];
    taskCompletion?: { done: number; total: number };
    evidenceCount?: number;
    mappedRequirements?: { code: string }[];
    severity?: string;
}

export default function SharedPackClient() {
    const t = useTranslations('external.auditShare');
    const soaName = (framework: string) => t('soaItemName', { framework });
    // An item's status by its label, as the pack page shows it (#4129) — the
    // stored value (`IMPLEMENTED`) is a code, not something to show an auditor.
    const tStatus = useTranslations('audits.packs.itemStatus');
    const statusLabel = (status: string) => (tStatus.has(status) ? tStatus(status) : humanizeSnakeCase(status));
    // A frozen ISSUE item carries its task severity; say it as the task pages do (#4651).
    const tSeverity = useTranslations('tasks.severityLabels');
    const severityLabel = (severity: string) => (tSeverity.has(severity) ? tSeverity(severity) : humanizeSnakeCase(severity));
    const params = useParams();
    const token = params.token as string;

    const [data, setData] = useState<SharedPackData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // ── Return channel (feat/auditor-return-channel) ──
    const [kind, setKind] = useState<ReturnChannelKind>('COMMENT');
    const [authorLabel, setAuthorLabel] = useState('');
    const [message, setMessage] = useState('');
    const [attachItemId, setAttachItemId] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [submissions, setSubmissions] = useState<SubmittedRow[]>([]);

    const submitFeedback = async () => {
        if (!message.trim() || submitting) return;
        setSubmitting(true);
        setSubmitError(null);
        try {
            const res = await fetch(`/api/audit/shared/${token}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    kind,
                    body: message.trim(),
                    authorLabel: authorLabel.trim() || undefined,
                    auditPackItemId: attachItemId || undefined,
                }),
            });
            if (!res.ok) {
                // An expired link, a rate limit and a validation error each say
                // why; this used to throw the body away and show one sentence (#4651).
                const body: unknown = await res.json().catch(() => null);
                setSubmitError(apiErrorMessage(body, t('returnChannel.submitError')));
                return;
            }
            const created = await res.json();
            const itemName = attachItemId
                ? (data?.items.find((i) => i.id === attachItemId)
                    ? itemDisplayName(data.items.find((i) => i.id === attachItemId)!, soaName, (source) => data.translations?.[source] ?? source)
                    : undefined)
                : undefined;
            setSubmissions((prev) => [{ id: created.id, kind, body: message.trim(), itemName }, ...prev]);
            setMessage('');
            setAttachItemId('');
        } catch {
            setSubmitError(t('returnChannel.submitError'));
        } finally {
            setSubmitting(false);
        }
    };

    useEffect(() => {
        fetch(`/api/audit/shared/${token}`)
            .then(async r => {
                if (!r.ok) {
                    // The reason is under `error.message` ("Share link has
                    // expired", …); `err.message` was never there (#4129).
                    const err = await r.json().catch(() => null);
                    throw new Error(apiErrorMessage(err, t('invalidOrExpired')));
                }
                return r.json();
            })
            .then(setData)
            .catch(e => setError(e.message))
            .finally(() => setLoading(false));
        // `t` is a stable next-intl accessor; excluding it avoids a refetch loop.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token]);

    if (loading) return (
        <div className="min-h-screen bg-bg-page flex items-center justify-center">
            <div className="w-96"><SkeletonCard lines={2} /></div>
        </div>
    );

    if (error) return (
        <div className="min-h-screen bg-bg-page flex items-center justify-center">
            <Card className="max-w-md text-center">
                <div className="mb-4"><AppIcon name="lock" size={48} className="text-content-muted" /></div>
                <Heading level={1} className="mb-2">{t('accessDenied')}</Heading>
                <p className="text-content-muted text-sm">{error}</p>
            </Card>
        </div>
    );

    const pack = data?.pack;
    const cycle = data?.cycle;
    const items = data?.items || [];
    // Catalogue text in the workspace's language; anything else as frozen.
    const translations = data?.translations ?? {};
    const text = (source: string) => translations[source] ?? source;

    // The whole pack, pinned first, then every item by the name it is listed by.
    const attachOptions: ComboboxOption[] = [
        { value: '', label: t('returnChannel.attachWholePack'), first: true },
        ...items.map((item) => ({ value: item.id, label: itemDisplayName(item, soaName, text) })),
    ];

    const grouped: Record<string, PackItem[]> = {};
    items.forEach((item) => {
        if (!grouped[item.entityType]) grouped[item.entityType] = [];
        grouped[item.entityType].push(item);
    });

    return (
        <div className="min-h-screen bg-bg-page text-content-default">
            <div className="max-w-4xl mx-auto p-6 space-y-section">
                {/* Header */}
                <div className="text-center py-4">
                    <div className="text-sm text-content-subtle uppercase tracking-wide mb-2">{t('sharedAuditPack')}</div>
                    <Heading level={1} id="shared-pack-name">{pack?.name}</Heading>
                    <p className="text-content-muted text-sm mt-1">
                        {cycle?.name} · {cycle?.frameworkKey} · {pack?.status ? (t.has(`packStatus.${pack.status}`) ? t(`packStatus.${pack.status}`) : pack.status) : null}
                    </p>
                    {pack?.frozenAt && (
                        <p className="text-xs text-content-subtle mt-1">
                            {t('frozen', { date: formatDateTime(pack.frozenAt) })}
                        </p>
                    )}
                </div>

                {/* Summary */}
                <div className={cardVariants({ density: 'compact' })} id="shared-pack-summary">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-default text-center">
                        {Object.entries(grouped).map(([type, typeItems]) => (
                            <div key={type} className="p-3">
                                <div><AppIcon name={ENTITY_ICON[type] || 'overview'} size={20} /></div>
                                <div className="text-lg font-bold">{typeItems.length}</div>
                                <div className="text-xs text-content-muted">{t(`entityType.${type}`)}</div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Items */}
                {Object.entries(grouped).map(([type, typeItems]) => (
                    <div key={type} className="space-y-tight">
                        <Heading level={3} className="text-content-default flex items-center gap-tight">
                            <AppIcon name={ENTITY_ICON[type] || 'overview'} size={16} />
                            <span>{t(`entityType.${type}`)}</span>
                            <span className="text-content-subtle">({typeItems.length})</span>
                        </Heading>
                        <div className={cn(cardVariants({ density: 'none' }), 'divide-y divide-border-subtle')}>
                            {typeItems.map((item) => {
                                let snap: PackSnapshot = {};
                                try { snap = JSON.parse(item.snapshotJson || '{}'); } catch { /* */ }
                                const name = itemDisplayName(item, soaName, text);
                                return (
                                    <div key={item.id} className="p-3 text-sm">
                                        <div className="flex items-center justify-between">
                                            <span className="font-medium">{name}</span>
                                            {snap.status && <StatusBadge variant="neutral">{statusLabel(snap.status)}</StatusBadge>}
                                        </div>
                                        {/* #6031 — a control's text is its objective; older
                                            snapshots and other entities carry `description`. */}
                                        {(snap.objective || snap.description) && (
                                            <p className="text-xs text-content-subtle mt-1">{text((snap.objective || snap.description)!)}</p>
                                        )}
                                        {snap.type === 'SOA_REPORT' && Array.isArray(snap.entries) && (
                                            <SoaEntries entries={snap.entries} itemId={item.id} text={text} statusLabel={statusLabel} />
                                        )}
                                        <div className="flex gap-default mt-1 text-xs text-content-subtle">
                                            {snap.taskCompletion && <span>{t('tasksLabel', { done: snap.taskCompletion.done, total: snap.taskCompletion.total })}</span>}
                                            {snap.evidenceCount !== undefined && <span>{t('evidenceLabel', { count: snap.evidenceCount })}</span>}
                                            {snap.mappedRequirements && snap.mappedRequirements.length > 0 && (
                                                <span>{t('requirementsLabel', { codes: snap.mappedRequirements.map((r) => r.code).join(', ') })}</span>
                                            )}
                                            {snap.severity && <span>{t('severityLabel', { severity: severityLabel(snap.severity) })}</span>}
                                        </div>
                                        {/* #3681 — an agent-audit reliance item; nothing for any other. */}
                                        <RelianceSnapshotBlock snapshot={snap} itemId={item.id} />
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ))}

                {/* Return channel — auditor → tenant */}
                <div className={cardVariants({ density: 'compact' })} id="return-channel">
                    <Heading level={3} className="mb-1">{t('returnChannel.title')}</Heading>
                    <p className="text-xs text-content-muted mb-4">{t('returnChannel.subtitle')}</p>

                    {/* Kind selector — segmented buttons (no native select).
                        On a phone the four sit in a two-by-two grid of full
                        tap rows; wrapping, they made three ragged lines. */}
                    <div className="mb-3">
                        <span className="block text-xs text-content-muted mb-1">{t('returnChannel.kindLabel')}</span>
                        <div
                            className="flex flex-wrap gap-tight max-md:grid max-md:grid-cols-2"
                            role="group"
                            aria-label={t('returnChannel.kindLabel')}
                            data-testid="return-channel-kinds"
                        >
                            {KINDS.map((k) => (
                                <button
                                    key={k}
                                    type="button"
                                    onClick={() => setKind(k)}
                                    aria-pressed={kind === k}
                                    className={cn(
                                        'px-3 py-1.5 rounded-md text-sm border transition max-md:min-h-11 max-md:leading-tight',
                                        kind === k
                                            ? 'bg-bg-muted border-border-emphasis text-content-emphasis'
                                            : 'bg-bg-default border-border-subtle text-content-default hover:bg-bg-muted',
                                    )}
                                >
                                    {t(`returnChannel.kind.${k}`)}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="mb-3">
                        <span className="block text-xs text-content-muted mb-1">{t('returnChannel.nameLabel')}</span>
                        <input
                            type="text"
                            value={authorLabel}
                            onChange={(e) => setAuthorLabel(e.target.value)}
                            placeholder={t('returnChannel.namePlaceholder')}
                            aria-label={t('returnChannel.nameLabel')}
                            maxLength={200}
                            className="w-full rounded-md bg-bg-default border border-border-subtle px-3 py-2 text-sm text-content-default placeholder:text-content-subtle focus:outline-none focus:border-border-emphasis"
                        />
                    </div>

                    {/* What the comment is about: the whole pack or one item.
                        One chip per item made a large pack a wall of chips;
                        the shared combobox searches, and virtualises a long
                        list (#5897). */}
                    {items.length > 0 && (
                        <div className="mb-3">
                            <span className="block text-xs text-content-muted mb-1" id="return-channel-attach-label">{t('returnChannel.attachLabel')}</span>
                            <Combobox
                                options={attachOptions}
                                selected={attachOptions.find((o) => o.value === attachItemId) ?? attachOptions[0]}
                                setSelected={(opt) => setAttachItemId(opt?.value ?? '')}
                                searchPlaceholder={t('returnChannel.attachSearch')}
                                matchTriggerWidth
                                caret
                                id="return-channel-attach"
                                buttonProps={{
                                    className: 'w-full justify-between',
                                    'aria-label': t('returnChannel.attachLabel'),
                                }}
                            />
                        </div>
                    )}

                    <div className="mb-3">
                        <span className="block text-xs text-content-muted mb-1">{t('returnChannel.messageLabel')}</span>
                        <textarea
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                            placeholder={t('returnChannel.messagePlaceholder')}
                            aria-label={t('returnChannel.messageLabel')}
                            rows={4}
                            maxLength={10000}
                            className="w-full rounded-md bg-bg-default border border-border-subtle px-3 py-2 text-sm text-content-default placeholder:text-content-subtle focus:outline-none focus:border-border-emphasis"
                        />
                    </div>

                    {submitError && <p className="text-xs text-content-error mb-2" id="return-channel-error">{submitError}</p>}

                    <Button
                        variant="primary"
                        onClick={submitFeedback}
                        disabled={!message.trim() || submitting}
                        loading={submitting}
                        id="return-channel-submit"
                    >
                        {submitting ? t('returnChannel.submitting') : t('returnChannel.submit')}
                    </Button>

                    {/* Session-local echo of what the auditor submitted */}
                    <div className="mt-5 border-t border-border-subtle pt-4">
                        <span className="block text-xs uppercase tracking-wide text-content-subtle mb-2">{t('returnChannel.submittedTitle')}</span>
                        {submissions.length === 0 ? (
                            <p className="text-xs text-content-subtle">{t('returnChannel.submittedEmpty')}</p>
                        ) : (
                            <ul className="space-y-tight">
                                {submissions.map((s) => (
                                    <ShadedRow as="li" padding="none" key={s.id} className="text-sm px-3 py-2">
                                        <div className="flex items-center gap-tight mb-0.5">
                                            <StatusBadge variant="info">{t(`returnChannel.kind.${s.kind}`)}</StatusBadge>
                                            {s.itemName && <span className="text-xs text-content-subtle truncate">{s.itemName}</span>}
                                        </div>
                                        <p className="text-content-default whitespace-pre-wrap break-words">{s.body}</p>
                                    </ShadedRow>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>

                <div className="text-center py-8 text-xs text-content-subtle">
                    {t('footer')}
                </div>
            </div>
        </div>
    );
}

/**
 * #6031 — the rows of a frozen Statement of Applicability. They were stored in
 * the snapshot and never shown, so the auditor saw only the item's title.
 * Collapsed by default: a full Annex A runs to about ninety rows. A list rather
 * than a table, so it reads on a phone.
 */
function SoaEntries({
    entries,
    itemId,
    text,
    statusLabel,
}: {
    entries: SoaEntrySnapshot[];
    itemId: string;
    text: (source: string) => string;
    statusLabel: (status: string) => string;
}) {
    // Its own name: the i18n key guard cannot read a file that binds `t` twice.
    const tSoa = useTranslations('external.auditShare.soa');
    const applicable = entries.filter((e) => e.applicable === true).length;
    return (
        <details className="mt-2" data-testid={`soa-entries-${itemId}`}>
            <summary className="cursor-pointer text-xs text-content-muted">
                {tSoa('summary', { count: entries.length, applicable })}
            </summary>
            <ul className="mt-2 space-y-compact">
                {entries.map((e, i) => (
                    <li key={`${e.code ?? ''}-${i}`} className="text-xs border-l-2 border-border-subtle pl-2" data-testid="soa-entry">
                        <div className="flex flex-wrap items-center gap-tight">
                            {e.code && <span className="font-medium tabular-nums">{e.code}</span>}
                            {e.title && <span>{text(e.title)}</span>}
                            <StatusBadge variant={e.applicable ? 'success' : 'neutral'}>
                                {e.applicable ? tSoa('applicable') : tSoa('notApplicable')}
                            </StatusBadge>
                            {e.status && <StatusBadge variant="neutral">{statusLabel(e.status)}</StatusBadge>}
                        </div>
                        {e.justification && (
                            <p className="text-content-subtle mt-tight">{tSoa('justification', { text: e.justification })}</p>
                        )}
                        <div className="flex flex-wrap gap-default text-content-subtle mt-tight">
                            {e.controlRefs && <span>{tSoa('controls', { list: e.controlRefs })}</span>}
                            {typeof e.evidenceCount === 'number' && <span>{tSoa('evidence', { count: e.evidenceCount })}</span>}
                        </div>
                    </li>
                ))}
            </ul>
        </details>
    );
}
