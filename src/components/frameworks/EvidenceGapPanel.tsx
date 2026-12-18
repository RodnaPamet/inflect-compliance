'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { KPIStat } from '@/components/ui/metric';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { Heading, textLinkVariants } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { usePermissions } from '@/lib/tenant-context-provider';

/**
 * The EVIDENCE-GAP panel on a framework's Coverage tab (F2, owner decisions
 * 2026-12-18), reading `GET …/frameworks/:key/evidence-gaps`
 * (`usecases/framework/evidence-gaps.ts`).
 *
 * Read-only and advisory. It lists the controls that hold current evidence
 * today and none thirty days from now — once evidence past its retention date
 * has been archived — and the requirements of this framework they reach. It is
 * an evidence gap, never coverage: no figure above it changes, and the
 * description says so.
 *
 * ADMINS ONLY, decided here as the server decides it: the route takes
 * `admin.view`, and this panel asks for it only when the viewer holds that key,
 * so a member's visit to the tab sends no request and writes no `AUTHZ_DENIED`
 * row. With the workspace's switch off the answer is `{ enabled: false }` and
 * the panel renders nothing.
 */

type Cause = 'RETENTION_SWEEP' | 'EXPIRY';
type Strength = 'EQUAL' | 'SUPERSET' | 'SUBSET' | 'INTERSECT' | 'RELATED';

interface GapEvidence {
    evidenceId: string;
    title: string | null;
    retentionUntil: string | null;
    expiredAt: string | null;
    cause: Cause;
}

interface GapControl {
    controlId: string;
    code: string | null;
    name: string;
    supportNow: number;
    evidence: GapEvidence[];
}

interface GapRequirement {
    requirementId: string;
    frameworkKey: string;
    code: string;
    title: string | null;
    via: 'DIRECT' | 'INHERITED';
    controlIds: string[];
    witness: {
        controlId: string;
        mapping?: { id: string; strength: Strength };
        linkedRequirement?: { frameworkKey: string; code: string };
    };
}

interface EnabledBase {
    enabled: true;
    framework: { key: string; name: string };
    horizonDays: number;
    now: string;
    horizon: string;
}

export type EvidenceGapPayload =
    | { enabled: false }
    | (EnabledBase & { status: 'INCOMPLETE'; truncated: true; truncatedReads: string[]; cap: number })
    | (EnabledBase & {
          status: 'NOT_ASSESSED';
          truncated: false;
          reason: 'NO_QUALIFYING_EVIDENCE' | 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK';
      })
    | (EnabledBase & {
          status: 'NO_GAPS' | 'GAPS';
          truncated: false;
          controls: GapControl[];
          requirements: GapRequirement[];
      });

export function EvidenceGapPanel({ tenantSlug, frameworkKey }: { tenantSlug: string; frameworkKey: string }) {
    const permissions = usePermissions();
    const mayView = permissions.admin.view === true;
    const { data, error, isLoading, mutate } = useTenantSWR<EvidenceGapPayload>(
        mayView ? `/frameworks/${encodeURIComponent(frameworkKey)}/evidence-gaps` : null,
    );
    if (!mayView) return null;
    return (
        <EvidenceGapPanelBody
            tenantSlug={tenantSlug}
            data={data}
            error={error}
            isLoading={isLoading}
            onRetry={() => void mutate()}
        />
    );
}

function EvidenceGapPanelBody({
    tenantSlug,
    data,
    error,
    isLoading,
    onRetry,
}: {
    tenantSlug: string;
    data: EvidenceGapPayload | undefined;
    error: unknown;
    isLoading: boolean;
    onRetry: () => void;
}) {
    const t = useTranslations('frameworks.detail.evidenceGap');
    const tc = useContentText();

    if (error) {
        return <ErrorState title={t('errorTitle')} description={t('errorLoad')} onRetry={onRetry} retryLabel={t('retry')} />;
    }
    if (isLoading || !data) return <SkeletonCard lines={3} />;
    // Switched off: nothing to show, and nothing was computed.
    if (!data.enabled) return null;

    const horizonDate = formatDate(data.horizon);
    const strengthLabel: Record<Strength, string> = {
        EQUAL: t('strength.equal'),
        SUPERSET: t('strength.superset'),
        SUBSET: t('strength.subset'),
        INTERSECT: t('strength.intersect'),
        RELATED: t('strength.related'),
    };

    return (
        <Card density="compact" id="evidence-gap-panel" data-testid="evidence-gap-panel">
            <div className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3}>{t('heading', { days: data.horizonDays })}</Heading>
                    <p className="text-sm text-content-muted">{t('description', { date: horizonDate })}</p>
                </div>

                {data.status === 'INCOMPLETE' && (
                    <div data-testid="evidence-gap-incomplete">
                        <TruncationBanner truncated cap={data.cap} hint={t('truncated')} />
                    </div>
                )}

                {data.status === 'NOT_ASSESSED' && (
                    <div data-testid="evidence-gap-not-assessed">
                        <InlineEmptyState
                            title={t('notAssessedTitle')}
                            description={
                                data.reason === 'NO_QUALIFYING_EVIDENCE'
                                    ? t('notAssessedNoEvidence')
                                    : t('notAssessedNoEvidenceOnFramework')
                            }
                        />
                    </div>
                )}

                {data.status === 'NO_GAPS' && (
                    <div data-testid="evidence-gap-none">
                        <InlineEmptyState title={t('noneTitle', { days: data.horizonDays })} description={t('noneDescription', { date: horizonDate })} />
                    </div>
                )}

                {data.status === 'GAPS' && (
                    <>
                        <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                            <KPIStat value={data.controls.length} label={t('countControls')} tone="attention" />
                            <KPIStat value={data.requirements.length} label={t('countRequirements')} />
                        </div>

                        <section className="space-y-compact" aria-label={t('requirementsHeading')}>
                            <p className="text-sm font-medium text-content-default">{t('requirementsHeading')}</p>
                            <ul className="space-y-compact" data-testid="evidence-gap-requirements">
                                {data.requirements.map((r) => (
                                    <li
                                        key={r.requirementId}
                                        className="space-y-tight border-t border-border-subtle pt-3"
                                        data-testid={`evidence-gap-requirement-${r.code}`}
                                    >
                                        <div className="flex flex-wrap items-baseline gap-compact">
                                            <code className="font-mono text-xs text-content-subtle">{r.code}</code>
                                            {r.title && <span className="text-sm text-content-default">{tc(r.title)}</span>}
                                            <StatusBadge variant="neutral" size="sm" icon={null}>
                                                {r.via === 'DIRECT'
                                                    ? t('viaDirect')
                                                    : t('viaMapping', {
                                                          strength: r.witness.mapping
                                                              ? strengthLabel[r.witness.mapping.strength] ?? r.witness.mapping.strength
                                                              : '',
                                                      })}
                                            </StatusBadge>
                                        </div>
                                        {r.via === 'INHERITED' && r.witness.linkedRequirement && (
                                            <p className="text-xs text-content-muted">
                                                {t('mappedFrom', {
                                                    framework: r.witness.linkedRequirement.frameworkKey,
                                                    code: r.witness.linkedRequirement.code,
                                                })}
                                            </p>
                                        )}
                                        <ul className="flex flex-wrap gap-compact text-xs">
                                            {r.controlIds.map((controlId) => {
                                                const control = data.controls.find((c) => c.controlId === controlId);
                                                return (
                                                    <li key={controlId}>
                                                        <Link
                                                            href={`/t/${tenantSlug}/controls/${controlId}`}
                                                            className={cn(textLinkVariants({ tone: 'link' }), 'truncate')}
                                                        >
                                                            {control ? controlLabel(control, tc) : controlId}
                                                        </Link>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    </li>
                                ))}
                            </ul>
                        </section>

                        <section className="space-y-compact" aria-label={t('controlsHeading')}>
                            <p className="text-sm font-medium text-content-default">{t('controlsHeading')}</p>
                            <ul className="space-y-compact" data-testid="evidence-gap-controls">
                                {data.controls.map((c) => (
                                    <li
                                        key={c.controlId}
                                        className="space-y-tight border-t border-border-subtle pt-3"
                                        data-testid={`evidence-gap-control-${c.controlId}`}
                                    >
                                        <Link
                                            href={`/t/${tenantSlug}/controls/${c.controlId}`}
                                            className={cn(textLinkVariants({ tone: 'link' }), 'text-sm')}
                                        >
                                            {controlLabel(c, tc)}
                                        </Link>
                                        <ul className="space-y-tight pl-4 text-xs">
                                            {c.evidence.map((e) => (
                                                <li key={e.evidenceId} className="flex flex-wrap items-baseline gap-compact">
                                                    <span className="text-content-default">{e.title ?? e.evidenceId}</span>
                                                    <span className="text-content-muted">
                                                        {e.cause === 'RETENTION_SWEEP'
                                                            ? t('causeRetention', { date: formatDate(e.retentionUntil) })
                                                            : t('causeExpiry', { date: formatDate(e.expiredAt) })}
                                                    </span>
                                                </li>
                                            ))}
                                        </ul>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    </>
                )}
            </div>
        </Card>
    );
}

function controlLabel(control: { code: string | null; name: string }, tc: (s: string) => string): string {
    return control.code ? `${control.code} · ${tc(control.name)}` : tc(control.name);
}
