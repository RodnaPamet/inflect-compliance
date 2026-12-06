'use client';

/**
 * A frozen audit pack, as an auditor reads it (#6043): its header, one tile
 * per kind of item, and every item with what its snapshot recorded. Pure
 * rendering over a `SharedPackView` payload (`buildSharedPackView` in
 * `usecases/audit-readiness/sharing.ts`).
 *
 * Two pages render it: the share-link page (`/audit/shared/[token]`), which
 * adds its return channel below, and the External auditor's pack page, which
 * shows the people-free payload (`omitPeople`).
 */
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { AppIcon, type AppIconName } from '@/components/icons/AppIcon';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { cardVariants } from '@/components/ui/card';
import { cn } from '@inflect/ui/lib/cn';
import { RelianceSnapshotBlock } from '@/components/audits/RelianceSnapshotBlock';
import { humanizeSnakeCase } from '@/lib/audit/activity-humanize';

const ENTITY_ICON: Record<string, AppIconName> = {
    CONTROL: 'controls', POLICY: 'policies', EVIDENCE: 'evidence', FILE: 'overview', ISSUE: 'warning',
    READINESS_REPORT: 'dashboard', FRAMEWORK_COVERAGE: 'frameworks',
};

// The shared-pack payload (`buildSharedPackView`).
export interface SharedPackData {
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

export type PackItem = SharedPackData['items'][number];

/**
 * The name an item is listed by. The Statement of Applicability a freeze
 * attaches (#4129) is named in words, in the auditor's language.
 */
export function itemDisplayName(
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

export function SharedPackView({ data }: { data: SharedPackData }) {
    const t = useTranslations('external.auditShare');
    const soaName = (framework: string) => t('soaItemName', { framework });
    // An item's status by its label, as the pack page shows it (#4129) — the
    // stored value (`IMPLEMENTED`) is a code, not something to show an auditor.
    const tStatus = useTranslations('audits.packs.itemStatus');
    const statusLabel = (status: string) => (tStatus.has(status) ? tStatus(status) : humanizeSnakeCase(status));
    // A frozen ISSUE item carries its task severity; say it as the task pages do (#4651).
    const tSeverity = useTranslations('tasks.severityLabels');
    const severityLabel = (severity: string) => (tSeverity.has(severity) ? tSeverity(severity) : humanizeSnakeCase(severity));

    const { pack, cycle } = data;
    const items = data.items || [];
    // Catalogue text in the workspace's language; anything else as frozen.
    const translations = data.translations ?? {};
    const text = (source: string) => translations[source] ?? source;

    const grouped: Record<string, PackItem[]> = {};
    items.forEach((item) => {
        if (!grouped[item.entityType]) grouped[item.entityType] = [];
        grouped[item.entityType].push(item);
    });

    return (
        <>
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
        </>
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
