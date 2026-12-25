'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading, textLinkVariants } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { usePermissions } from '@/lib/tenant-context-provider';

import { UnalignedMappingsNotice, type UnalignedMappingsView } from './UnalignedMappingsNotice';

/**
 * The EVIDENCE-GAP panel on a framework's Coverage tab (F2, owner decisions
 * 2026-12-18), reading `GET …/frameworks/:key/evidence-gaps`
 * (`usecases/framework/evidence-gaps.ts`).
 *
 * Read-only and advisory. It lists the controls that hold current evidence
 * today and none thirty days from now — once evidence past its retention date
 * has been archived — and the requirements of this framework they reach; and,
 * apart from them, the controls whose remaining evidence passes its review date
 * by then. That list names new evidence and a new scan as the remedies, never a
 * review of the same evidence, which moves no date. It is an evidence gap, never coverage: no figure
 * above it changes, and the description says so.
 *
 * ADMINS ONLY, decided here as the server decides it: the route takes
 * `admin.view`, and this panel asks for it only when the viewer holds that key,
 * so a member's visit to the tab sends no request and writes no `AUTHZ_DENIED`
 * row.
 *
 * NOTHING IS DRAWN UNTIL THE SERVER SAYS THE SWITCH IS ON. Only the answer
 * carries the switch, and it is off by default, so a placeholder while loading,
 * or an error when the first request fails, would show most admins a feature
 * their workspace never turned on. Once there is an answer it stays on screen,
 * also when a later refresh fails, and it always says when it was worked out.
 *
 * The order is the server's: a requirement losing every control that evidences
 * it before one another control still supports, or holds until a review, linked
 * before mapped, and the soonest lapse first. The badge names one way to reach
 * the requirement, and a mapped control that gets there another way says so
 * beside its name. Each evidence item links to its own record, which asks for
 * permission afresh.
 */

type Cause = 'RETENTION_SWEEP' | 'EXPIRY' | 'REVIEW_DUE';
type Strength = 'EQUAL' | 'SUPERSET' | 'SUBSET' | 'INTERSECT' | 'RELATED';

interface GapEvidence {
    evidenceId: string;
    title: string | null;
    retentionUntil: string | null;
    expiredAt: string | null;
    nextReviewDate: string | null;
    cause: Cause;
    /** Its review date passes before `cause` does. */
    reviewFirst?: boolean;
}

interface GapControl {
    controlId: string;
    code: string | null;
    name: string;
    supportNow: number;
    evidence: GapEvidence[];
}

/** How one control reaches the requirement. */
interface GapRoute {
    controlId: string;
    via: 'DIRECT' | 'INHERITED';
    mapping?: { id: string; strength: Strength };
    linkedRequirement?: { frameworkKey: string; code: string };
}

interface GapRequirement {
    requirementId: string;
    frameworkKey: string;
    code: string;
    title: string | null;
    via: 'DIRECT' | 'INHERITED';
    /** FULL: no other linked control keeps its evidence or rests on evidence due for review. Never through a mapping. */
    impact: 'FULL' | 'PARTIAL';
    stillSupportedBy: number;
    othersDueForReview: number;
    controlIds: string[];
    /** Optional on the wire: an older response has none. */
    routes?: GapRoute[];
    witness: {
        controlId: string;
        mapping?: { id: string; strength: Strength };
        linkedRequirement?: { frameworkKey: string; code: string };
    };
}

interface GapClass {
    controls: GapControl[];
    requirements: GapRequirement[];
}

interface EnabledBase {
    enabled: true;
    framework: { key: string; name: string };
    horizonDays: number;
    now: string;
    horizon: string;
}

interface AssessedBase extends EnabledBase {
    unalignedMappings?: UnalignedMappingsView;
}

export type EvidenceGapPayload =
    | { enabled: false }
    | (EnabledBase & { status: 'INCOMPLETE'; truncated: true; truncatedReads: string[]; cap: number })
    | (AssessedBase & {
          status: 'NOT_ASSESSED';
          truncated: false;
          reason: 'NO_QUALIFYING_EVIDENCE' | 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK';
      })
    | (AssessedBase &
          GapClass & {
              status: 'NO_GAPS' | 'GAPS' | 'REVIEW_DUE';
              truncated: false;
              reviewDue: GapClass;
          });

/** These badges carry a phrase, wider in Bulgarian than a phone's card is on one line. */
const WRAPPING_BADGE = 'whitespace-normal rounded-lg';

export function EvidenceGapPanel({ tenantSlug, frameworkKey }: { tenantSlug: string; frameworkKey: string }) {
    const permissions = usePermissions();
    const mayView = permissions.admin.view === true;
    const { data } = useTenantSWR<EvidenceGapPayload>(
        mayView ? `/frameworks/${encodeURIComponent(frameworkKey)}/evidence-gaps` : null,
    );
    if (!mayView || !data || !data.enabled) return null;
    return <EvidenceGapPanelBody tenantSlug={tenantSlug} data={data} />;
}

function EvidenceGapPanelBody({
    tenantSlug,
    data,
}: {
    tenantSlug: string;
    data: Extract<EvidenceGapPayload, { enabled: true }>;
}) {
    const t = useTranslations('frameworks.detail.evidenceGap');
    const tc = useContentText();

    const horizonDate = formatDate(data.horizon);
    const strengthLabel: Record<Strength, string> = {
        EQUAL: t('strength.equal'),
        SUPERSET: t('strength.superset'),
        SUBSET: t('strength.subset'),
        INTERSECT: t('strength.intersect'),
        RELATED: t('strength.related'),
    };

    // The badge and the line above the list name one route, the witness's. A
    // mapped control that gets there another way must say so itself.
    const mappedBeside = (r: GapRequirement, controlId: string): string | null => {
        const route = r.routes?.find((x) => x.controlId === controlId);
        if (route?.via !== 'INHERITED' || !route.mapping) return null;
        const { mapping, linkedRequirement } = r.witness;
        const alreadySaid =
            r.via === 'INHERITED' &&
            route.mapping.strength === mapping?.strength &&
            route.linkedRequirement?.frameworkKey === linkedRequirement?.frameworkKey &&
            route.linkedRequirement?.code === linkedRequirement?.code;
        if (alreadySaid) return null;
        const strength = strengthLabel[route.mapping.strength] ?? route.mapping.strength;
        return route.linkedRequirement
            ? t('controlMappedFrom', {
                  strength,
                  framework: route.linkedRequirement.frameworkKey,
                  code: route.linkedRequirement.code,
              })
            : t('viaMapping', { strength });
    };

    return (
        <Card density="compact" id="evidence-gap-panel" data-testid="evidence-gap-panel">
            <div className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3}>{t('heading', { days: data.horizonDays })}</Heading>
                    <p className="text-sm text-content-muted">{t('description', { date: horizonDate })}</p>
                    <p className="text-xs text-content-muted" data-testid="evidence-gap-assessed-on">
                        {t('assessedOn', { when: formatDateTime(data.now) })}
                    </p>
                </div>

                {data.status !== 'INCOMPLETE' && <UnalignedMappingsNotice unaligned={data.unalignedMappings} />}

                {data.status === 'INCOMPLETE' && (
                    <div data-testid="evidence-gap-incomplete">
                        <InlineEmptyState title={t('notAssessedTitle')} description={t('truncated', { cap: data.cap })} />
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
                                            <StatusBadge variant="neutral" size="sm" icon={null} className={WRAPPING_BADGE}>
                                                {r.via === 'DIRECT'
                                                    ? t('viaDirect')
                                                    : t('viaMapping', {
                                                          strength: r.witness.mapping
                                                              ? strengthLabel[r.witness.mapping.strength] ?? r.witness.mapping.strength
                                                              : '',
                                                      })}
                                            </StatusBadge>
                                            {r.impact === 'FULL' && (
                                                <StatusBadge variant="warning" size="sm" icon={null} className={WRAPPING_BADGE}>
                                                    {t('impactFull')}
                                                </StatusBadge>
                                            )}
                                        </div>
                                        {r.stillSupportedBy > 0 && (
                                            <p className="text-xs text-content-muted">
                                                {t('stillSupported', { count: r.stillSupportedBy })}
                                            </p>
                                        )}
                                        {r.othersDueForReview > 0 && (
                                            <p className="text-xs text-content-muted">
                                                {t('othersDueForReview', { count: r.othersDueForReview })}
                                            </p>
                                        )}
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
                                                const mapped = mappedBeside(r, controlId);
                                                return (
                                                    <li key={controlId} className="min-w-0 max-w-full">
                                                        <Link
                                                            href={`/t/${tenantSlug}/controls/${controlId}`}
                                                            className={cn(textLinkVariants({ tone: 'link' }), 'inline break-words')}
                                                        >
                                                            {control ? controlLabel(control, tc) : controlId}
                                                        </Link>
                                                        {mapped && <span className="text-content-muted"> {mapped}</span>}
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
                            <ControlEvidenceList
                                tenantSlug={tenantSlug}
                                controls={data.controls}
                                testId="evidence-gap-controls"
                            />
                        </section>
                    </>
                )}

                {(data.status === 'GAPS' || data.status === 'REVIEW_DUE') && data.reviewDue.controls.length > 0 && (
                    <section
                        className="space-y-compact border-t border-border-subtle pt-4"
                        aria-label={t('reviewHeading', { count: data.reviewDue.controls.length })}
                        data-testid="evidence-gap-review-due"
                    >
                        <div className="space-y-tight">
                            <p className="text-sm font-medium text-content-default">
                                {t('reviewHeading', { count: data.reviewDue.controls.length })}
                            </p>
                            <p className="text-sm text-content-muted">{t('reviewDescription', { date: horizonDate })}</p>
                        </div>
                        <ControlEvidenceList
                            tenantSlug={tenantSlug}
                            controls={data.reviewDue.controls}
                            requirements={data.reviewDue.requirements}
                            testId="evidence-gap-review-controls"
                        />
                    </section>
                )}
            </div>
        </Card>
    );
}

/** Controls, each with the evidence behind it and what happens to it by the horizon. */
function ControlEvidenceList({
    tenantSlug,
    controls,
    requirements,
    testId,
}: {
    tenantSlug: string;
    controls: readonly GapControl[];
    /** Given, each control also names the requirements here it reaches. */
    requirements?: readonly GapRequirement[];
    testId: string;
}) {
    const t = useTranslations('frameworks.detail.evidenceGap');
    const tc = useContentText();
    // Soonest date first, the one the list is ordered by. The review date alone
    // would offer a scan as the remedy for an item that is archived anyway.
    const causeText = (e: GapEvidence): string => {
        const review = t('causeReview', { date: formatDate(e.nextReviewDate) });
        if (e.cause === 'REVIEW_DUE') return review;
        const gone =
            e.cause === 'RETENTION_SWEEP'
                ? t('causeRetention', { date: formatDate(e.retentionUntil) })
                : t('causeExpiry', { date: formatDate(e.expiredAt) });
        return e.reviewFirst ? `${review}; ${gone}` : gone;
    };

    return (
        <ul className="space-y-compact" data-testid={testId}>
            {controls.map((c) => (
                <li
                    key={c.controlId}
                    className="space-y-tight border-t border-border-subtle pt-3"
                    data-testid={`evidence-gap-control-${c.controlId}`}
                >
                    <Link
                        href={`/t/${tenantSlug}/controls/${c.controlId}`}
                        className={cn(textLinkVariants({ tone: 'link' }), 'inline break-words text-sm')}
                    >
                        {controlLabel(c, tc)}
                    </Link>
                    {requirements && (
                        <p className="text-xs text-content-muted">
                            {t('reviewReaches', {
                                codes: requirements
                                    .filter((r) => r.controlIds.includes(c.controlId))
                                    .map((r) => r.code)
                                    .join(', '),
                            })}
                        </p>
                    )}
                    <ul className="space-y-tight pl-4 text-xs">
                        {c.evidence.map((e) => (
                            <li key={e.evidenceId} className="flex flex-wrap items-baseline gap-compact">
                                <Link
                                    href={`/t/${tenantSlug}/evidence?ev=${encodeURIComponent(e.evidenceId)}`}
                                    className={cn(textLinkVariants({ tone: 'link' }), 'inline min-w-0 max-w-full break-words')}
                                >
                                    {e.title ?? e.evidenceId}
                                </Link>
                                <span className="text-content-muted">{causeText(e)}</span>
                            </li>
                        ))}
                    </ul>
                </li>
            ))}
        </ul>
    );
}

function controlLabel(control: { code: string | null; name: string }, tc: (s: string) => string): string {
    return control.code ? `${control.code} · ${tc(control.name)}` : tc(control.name);
}
