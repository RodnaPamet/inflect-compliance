'use client';

/**
 * Vendor posture-monitoring panel — the continuous-assurance surface.
 *
 * Shows the monitor's current state (last run, TLS grade, breach date,
 * attestation expiry), a "Run monitor now" trigger, and the posture timeline:
 * the full history of monitored signals (breaches, cert expiries, TLS grades,
 * triggered reassessments) — the continuous-assurance record, not just the
 * latest questionnaire.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { cardVariants } from '@/components/ui/card';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

interface Monitor {
    enabled: boolean;
    checkAttestation: boolean;
    checkBreach: boolean;
    checkTls: boolean;
    materializeFindings: boolean;
    lastRunAt: string | null;
    lastRunStatus: string | null;
    breachLastSeenAt: string | null;
    breachCount: number;
    tlsGrade: string | null;
    tlsCheckedAt: string | null;
    /** What the latest TLS-grade fetch came to; NULL before the first one. */
    tlsFetchOutcome?: 'GRADED' | 'REFUSED' | 'UNREACHABLE' | 'BLOCKED' | null;
    tlsFetchOutcomeAt?: string | null;
    /** Why a REFUSED fetch was refused, when the site's own policy said so. */
    tlsRefusalReason?: 'ROBOTS' | null;
    attestationExpiresAt: string | null;
}
interface PostureEvent {
    id: string;
    eventType: string;
    severity: string;
    source: string;
    summary: string;
    occurredAt: string;
}
interface Providers {
    breach: 'stub' | 'hibp-domain';
    tls: 'stub' | 'header-grade';
}
interface Posture {
    monitor: Monitor | null;
    events: PostureEvent[];
    providers?: Providers;
    /** The server's verdict: a grade is stale once the latest fetch did not grade. */
    tlsGradeStale?: boolean;
    /** The ISA 402 SOC 1 report-coverage verdict (#6017), decided on the server. */
    reportCoverage?: ReportCoverage;
}
/** Mirrors `ReportCoverageView` in `usecases/vendor-monitoring.ts`. */
interface ReportCoverage {
    grade: 'NOT_APPLICABLE' | 'NOT_MEASURED' | 'COVERED' | 'GAP' | 'GAP_OVER_THREE_MONTHS' | 'NO_TYPE2';
    yearStart: string | null;
    yearEnd: string | null;
    coveredUntil: string | null;
    gapDays: number | null;
    reportsWithoutPeriod: number;
}
const COVERAGE_VARIANT: Record<ReportCoverage['grade'], StatusBadgeVariant> = {
    NOT_APPLICABLE: 'neutral',
    NOT_MEASURED: 'neutral',
    COVERED: 'success',
    GAP: 'warning',
    GAP_OVER_THREE_MONTHS: 'error',
    NO_TYPE2: 'error',
};

/** The five monitor booleans the PATCH endpoint accepts. */
type MonitorToggleField =
    | 'enabled'
    | 'checkAttestation'
    | 'checkBreach'
    | 'checkTls'
    | 'materializeFindings';

const SEVERITY_VARIANT: Record<string, StatusBadgeVariant> = {
    CRITICAL: 'error', HIGH: 'error', MEDIUM: 'warning', LOW: 'neutral', INFO: 'info',
};
const VENDOR_EVENT_KEYS = ['BREACH_DETECTED','ATTESTATION_EXPIRED','ATTESTATION_EXPIRING','TLS_GRADE','REASSESSMENT_TRIGGERED','MONITOR_RUN','STATUS_CHANGED','REPORT_COVERAGE_GAP'] as const;
const buildEventLabels = (t: (k: string) => string): Record<string, string> => Object.fromEntries(VENDOR_EVENT_KEYS.map(k => [k, t(`eventLabels.${k}`)]));
const GRADE_VARIANT = (g: string | null): StatusBadgeVariant =>
    g == null ? 'neutral' : g === 'A' || g === 'B' ? 'success' : g === 'C' ? 'warning' : 'error';

function isExpired(d: string | null): boolean {
    return !!d && new Date(d).getTime() < Date.now();
}

export function VendorMonitoringPanel({
    tenantSlug,
    vendorId,
    canWrite,
    onChange,
}: {
    tenantSlug: string;
    vendorId: string;
    canWrite: boolean;
    onChange?: () => void;
}) {
    const t = useTranslations('vendors');
    const EVENT_LABELS = buildEventLabels(t);
    const apiUrl = useCallback((p: string) => `/api/t/${tenantSlug}${p}`, [tenantSlug]);
    const [posture, setPosture] = useState<Posture | null>(null);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [saving, setSaving] = useState<MonitorToggleField | null>(null);
    // Two kinds of failure (#5313). A failed READ with nothing to show yet
    // replaces the panel; a failed toggle or "Run now" is a notice inside it,
    // cleared by the next action. They shared one `error`, so one refused
    // toggle replaced the whole panel for good.
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch(apiUrl(`/vendors/${vendorId}/monitor`));
            if (!res.ok) throw new Error(t('monitoring.loadFailed'));
            setPosture(await res.json());
            setLoadError(null);
        } catch {
            // The panel's own sentence: the only other message here is the
            // browser's network error, which is English and says nothing (#4696).
            setLoadError(t('monitoring.loadFailed'));
        } finally {
            setLoading(false);
        }
    }, [apiUrl, vendorId, t]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void load(); }, [load]);

    const runNow = async () => {
        setRunning(true);
        setActionError(null);
        try {
            const res = await fetch(apiUrl(`/vendors/${vendorId}/monitor/run`), { method: 'POST' });
            if (!res.ok) throw new Error(t('monitoring.runFailed'));
            await load();
            onChange?.();
        } catch {
            // The panel's own sentence: the only other message here is the
            // browser's network error, which is English and says nothing (#4696).
            setActionError(t('monitoring.runFailed'));
        } finally {
            setRunning(false);
        }
    };

    /** PATCH a single monitor boolean, then reload posture. */
    const patchMonitor = async (field: MonitorToggleField, value: boolean) => {
        setSaving(field);
        setActionError(null);
        try {
            const res = await fetch(apiUrl(`/vendors/${vendorId}/monitor`), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ [field]: value }),
            });
            if (!res.ok) throw new Error(t('monitoring.settingsSaveFailed'));
            await load();
            onChange?.();
        } catch {
            // The panel's own sentence: the only other message here is the
            // browser's network error, which is English and says nothing (#4696).
            setActionError(t('monitoring.settingsSaveFailed'));
        } finally {
            setSaving(null);
        }
    };

    // A reload after an action keeps the panel on screen.
    if (loading && !posture) {
        return <div className={cn(cardVariants(), 'text-sm text-content-muted')}>{t('monitoring.loading')}</div>;
    }
    if (loadError && !posture) {
        return <div className={cn(cardVariants(), 'text-sm text-content-error')}>{loadError}</div>;
    }
    const notice = actionError ?? loadError;

    const m = posture?.monitor;
    const events = posture?.events ?? [];
    const providers = posture?.providers;
    const toggles: { field: MonitorToggleField; label: string; hint?: string }[] = [
        { field: 'enabled', label: t('monitoring.toggleEnabled'), hint: t('monitoring.toggleEnabledHint') },
        { field: 'checkAttestation', label: t('monitoring.toggleAttestation') },
        { field: 'checkBreach', label: t('monitoring.toggleBreach') },
        { field: 'checkTls', label: t('monitoring.toggleTls') },
        { field: 'materializeFindings', label: t('monitoring.toggleMaterializeFindings'), hint: t('monitoring.materializeFindingsHint') },
    ];

    return (
        <div className="space-y-section">
            {notice && (
                <InlineNotice variant="error" id="vendor-monitor-error">
                    {notice}
                </InlineNotice>
            )}
            {/* Monitor state card */}
            <div className={cn(cardVariants(), 'space-y-default')}>
                <div className="flex items-center justify-between">
                    <Heading level={3}>{t('monitoring.title')}</Heading>
                    {canWrite && (
                        <Button variant="secondary" onClick={runNow} disabled={running} id="run-vendor-monitor-btn">
                            {running ? t('monitoring.running') : t('monitoring.runNow')}
                        </Button>
                    )}
                </div>
                <div className="grid grid-cols-2 gap-default text-sm md:grid-cols-4">
                    <div>
                        <div className="text-content-muted">{t('monitoring.status')}</div>
                        <StatusBadge variant={m?.enabled ? 'success' : 'neutral'}>{m?.enabled ? t('monitoring.enabled') : t('monitoring.off')}</StatusBadge>
                    </div>
                    <div>
                        <div className="text-content-muted">{t('monitoring.tlsGrade')}</div>
                        <div className="mt-1 flex items-center gap-tight">
                            <StatusBadge variant={GRADE_VARIANT(m?.tlsGrade ?? null)}>{m?.tlsGrade ?? '—'}</StatusBadge>
                            {posture?.tlsGradeStale && (
                                <StatusBadge variant="warning" id="vendor-tls-grade-stale">{t('monitoring.tlsStale')}</StatusBadge>
                            )}
                            {providers?.tls === 'stub' && (
                                <span className="text-xs font-medium uppercase tracking-wide text-content-subtle">
                                    {t('monitoring.stubMode')}
                                </span>
                            )}
                        </div>
                        {/* Why the grade did not move: a refusal is shown, never read as no change. */}
                        {m?.tlsFetchOutcome && m.tlsFetchOutcome !== 'GRADED' && m.tlsFetchOutcomeAt && (
                            <div className="mt-1 text-xs text-content-muted" id="vendor-tls-last-fetch">
                                {t('monitoring.tlsLastFetch', {
                                    date: formatDateTime(m.tlsFetchOutcomeAt),
                                    // An opt-out is the site's choice, not a block to work around.
                                    outcome:
                                        m.tlsFetchOutcome === 'REFUSED' && m.tlsRefusalReason === 'ROBOTS'
                                            ? t('monitoring.tlsRefusalReason.ROBOTS')
                                            : t(`monitoring.tlsFetchOutcome.${m.tlsFetchOutcome}`),
                                })}
                            </div>
                        )}
                    </div>
                    <div>
                        <div className="text-content-muted">{t('monitoring.breachLastSeen')}</div>
                        <div className={cn('mt-1', m?.breachLastSeenAt && 'text-content-error')}>
                            {m?.breachLastSeenAt ? formatDateTime(m.breachLastSeenAt) : '—'}
                        </div>
                        {providers?.breach === 'stub' && (
                            <div className="mt-1 text-xs font-medium uppercase tracking-wide text-content-subtle">
                                {t('monitoring.stubMode')}
                            </div>
                        )}
                    </div>
                    <div>
                        <div className="text-content-muted">{t('monitoring.attestationExpires')}</div>
                        <div className={cn('mt-1', isExpired(m?.attestationExpiresAt ?? null) && 'text-content-error')}>
                            {m?.attestationExpiresAt ? formatDateTime(m.attestationExpiresAt) : '—'}
                            {isExpired(m?.attestationExpiresAt ?? null) && ` (${t('monitoring.expired')})`}
                        </div>
                    </div>
                </div>
                {/* ISA 402 report coverage (#6017). Not shown for a vendor that
                    has no SOC 1 report or bridge letter on record. */}
                {posture?.reportCoverage && posture.reportCoverage.grade !== 'NOT_APPLICABLE' && (() => {
                    const rc = posture.reportCoverage;
                    const day = (d: string | null) => (d ? formatDate(d) : '—');
                    const sentence =
                        rc.grade === 'NOT_MEASURED'
                            ? t('monitoring.coverage.notMeasured')
                            : rc.grade === 'NO_TYPE2'
                              ? t('monitoring.coverage.noType2', { yearEnd: day(rc.yearEnd) })
                              : rc.grade === 'COVERED'
                                ? t('monitoring.coverage.covered', { coveredUntil: day(rc.coveredUntil), yearEnd: day(rc.yearEnd) })
                                : t('monitoring.coverage.gap', { coveredUntil: day(rc.coveredUntil), days: rc.gapDays ?? 0, yearEnd: day(rc.yearEnd) });
                    return (
                        <div className="text-sm" id="vendor-report-coverage">
                            <div className="text-content-muted">{t('monitoring.coverage.title')}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={COVERAGE_VARIANT[rc.grade]} id="vendor-report-coverage-grade">
                                    {t(`monitoring.coverage.grade.${rc.grade}`)}
                                </StatusBadge>
                                <span>{sentence}</span>
                            </div>
                            {rc.reportsWithoutPeriod > 0 && (
                                <div className="mt-1 text-xs text-content-muted" id="vendor-report-coverage-no-period">
                                    {t('monitoring.coverage.withoutPeriod', { count: rc.reportsWithoutPeriod })}
                                </div>
                            )}
                        </div>
                    );
                })()}
                <div className="text-xs text-content-muted">
                    {m?.lastRunAt ? t('monitoring.lastRun', { date: formatDateTime(m.lastRunAt) }) : t('monitoring.neverRun')}
                    {' · '}{t('monitoring.monitorsLabel')}: {[m?.checkAttestation && t('monitoring.monAttestation'), m?.checkBreach && t('monitoring.monBreach'), m?.checkTls && t('monitoring.monTls')].filter(Boolean).join(', ') || t('monitoring.monNone')}
                    {m?.materializeFindings ? ` · ${t('monitoring.autoFindings')}` : ''}
                </div>
            </div>

            {/* Monitoring settings — signal toggles (write-gated) */}
            {canWrite && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    <Heading level={3}>{t('monitoring.settingsTitle')}</Heading>
                    <div className="space-y-default">
                        {toggles.map(({ field, label, hint }) => (
                            <div key={field} className="flex items-start justify-between gap-default">
                                <div className="space-y-tight">
                                    <span className="text-sm text-content-default">{label}</span>
                                    {hint && <p className="text-xs text-content-muted">{hint}</p>}
                                </div>
                                <Switch
                                    checked={!!m?.[field]}
                                    loading={saving === field}
                                    disabled={saving !== null}
                                    onCheckedChange={(c) => patchMonitor(field, c)}
                                    aria-label={label}
                                />
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Posture timeline */}
            <div className={cn(cardVariants(), 'space-y-default')}>
                <Heading level={3}>{t('monitoring.timelineTitle')}</Heading>
                {events.length === 0 ? (
                    <InlineEmptyState title={t('monitoring.timelineEmpty')} />
                ) : (
                    <ol className="space-y-tight">
                        {events.map((e) => (
                            <li key={e.id} className="flex items-start gap-default border-b border-border-subtle pb-2 text-sm last:border-0">
                                <StatusBadge variant={SEVERITY_VARIANT[e.severity] ?? 'neutral'}>
                                    {EVENT_LABELS[e.eventType] ?? e.eventType}
                                </StatusBadge>
                                <div className="flex-1">
                                    <div>{e.summary}</div>
                                    <div className="text-xs text-content-muted">
                                        {formatDateTime(e.occurredAt)} · {e.source}
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ol>
                )}
            </div>
        </div>
    );
}
