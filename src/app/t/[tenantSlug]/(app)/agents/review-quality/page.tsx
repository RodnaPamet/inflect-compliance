import { PageHeader } from '@/components/layout/PageHeader';
import { AgentsViewsMenu } from '../AgentsViewsMenu';
import { Heading } from '@/components/ui/typography';
import { StatusBadge } from '@/components/ui/status-badge';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayReadAgentActivity } from '@/lib/permissions';
import { viewerAgentMemoryAffordances } from '@/lib/agentic/viewer-agent-memory';
import { getTenantCtx } from '@/app-layer/context';
import { computeAgentReviewQuality, readReviewQualityNames } from '@/app-layer/usecases/agent-review-quality';
import {
    ANSWERABLE_OUTCOMES,
    getSampleAuditDisagreementRate,
    listSampleAuditsForReview,
} from '@/app-layer/usecases/agent-proposal-sample-audit';
import { SAMPLE_AUDIT_DISSENT_CODES } from '@/lib/agentic/proposal-sampling';
import { SampleAuditQueue } from './SampleAuditQueue';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ShadedRow } from '@/components/ui/shaded-row';

export const dynamic = 'force-dynamic';

/**
 * REVIEW QUALITY — the surface for "do these approvals mean anything?".
 *
 * A sibling of `/agents` (which agents may act) and `/agents/proposals` (what
 * they proposed). This page is about the HUMANS: how fast they decide, how
 * often they say no, and whether a run of approvals was one act rather than
 * many.
 *
 * ── REACHABILITY AND THE GATE, BOTH NEW (#2428) ─────────────────────────────
 *
 * This page shipped with ZERO inbound links — no nav entry, no hub card, no row
 * action — no permission gate of its own, and no behavioural test. That is the
 * exact combination that shipped the unreachable agent detail page, and it was
 * here twice over. Both halves are fixed: it is the "Review quality" entry in
 * the agents ViewsMenu, and the gate below is its own rather than an ancestor
 * layout's.
 *
 * `admin.agent_registry` — the same key the endpoint behind the same data has
 * always carried, so the page and its data agree.
 *
 * ── Three renderings that are deliberately NOT the obvious ones ──
 *
 * A REFUSED estimate is PRINTED, not hidden. A reviewer with four decisions
 * shows "Rate and median not reported: 4 of 10 decisions needed" where the
 * percentage would be. Omitting the row would make a reviewer nobody can
 * measure look like a reviewer with nothing to answer for, and dropping the
 * denominator would let 3/3 render as 100%.
 *
 * The FASTEST decision is printed for everybody, at any sample size, because it
 * is an observation rather than an estimate — see the module header in
 * `@/lib/agentic/automation-bias`.
 *
 * There is NO p90 and NO mean anywhere on this page. Both would be real
 * numbers, both would move, and neither would mean anything: the gap this page
 * measures is propose-to-decide, which is queue latency PLUS review time, so
 * only its lower tail bounds how long anybody actually looked. The note under
 * the header says so on the page rather than only in the code.
 *
 * The alert is written by the usecase when a pattern is outstanding, and
 * deduplicated on a digest — so opening this page twice does not write two rows
 * into a log that is never erased.
 */
export default async function AgentReviewQualityPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const tenantHref = (path: string) => `/t/${tenantSlug}${path}`;

    const ctx = await getTenantCtx({ tenantSlug });
    const t = await getTranslations('admin');
    const tAgents = await getTranslations('agents');

    if (!ctx.appPermissions.admin.agent_registry) {
        return (
            <ForbiddenPage
                title={tAgents('reviewQuality.accessTitle')}
                message={tAgents('reviewQuality.accessMessage')}
            />
        );
    }

    // AFTER the gate: computing the report writes an alert row when an
    // outstanding pattern is found, so a refused caller must not reach it.
    const report = await computeAgentReviewQuality(ctx);

    /*
        The answering queue, read here rather than fetched by the panel.

        The per-row verdict on whether THIS viewer may answer is a server fact —
        it reads the proposal's approvers — so the page that offers the control
        is the page that has to ask for it (#4467). Read before the name lookup
        below so the queue's agents are resolved in the same query.
    */
    const sampleAudits = await listSampleAuditsForReview(ctx);

    /*
        THE NUMBER (#5738), read with no window.

        Lifetime rather than `report.windowDays`: that window is about DECISIONS
        made in it, and a sample audit's population is every approval ever drawn.
        One block mixing the two would make a rate over all time look like a rate
        over thirty days, which is the kind of number nobody can check.
    */
    const sampleAuditRate = await getSampleAuditDisagreementRate(ctx);

    // Names, not ids: the page judges how PEOPLE review (#4932).
    const names = await readReviewQualityNames(ctx, {
        reviewerUserIds: [
            ...report.reviewers.map((r) => r.reviewerUserId),
            ...report.signals.filter((s) => s.scope === 'REVIEWER' && s.subjectId).map((s) => s.subjectId as string),
            // Whoever the sampler asked (#5738), resolved in the same lookup
            // rather than a second query.
            ...sampleAudits.map((a) => a.assignedToUserId).filter((id): id is string => !!id),
        ],
        agentIds: [
            ...report.agents.map((a) => a.agentId).filter((id): id is string => !!id),
            ...report.signals.filter((s) => s.scope === 'AGENT' && s.subjectId).map((s) => s.subjectId as string),
            ...sampleAudits.map((a) => a.agentId).filter((id): id is string => !!id),
        ],
    });
    const reviewerName = (id: string) => names.reviewers[id] ?? t('reviewQuality.formerMember');
    const agentLabel = (id: string | null) =>
        id === null ? t('reviewQuality.unattributed') : (names.agents[id] ?? t('reviewQuality.formerAgent'));
    const RUNGS = ['SECOND_APPROVER', 'SINGLE_APPROVER', 'AUTO_APPROVAL', 'UNPINNED'] as const;
    const rungName = (rung: string) =>
        (RUNGS as readonly string[]).includes(rung)
            ? t(`reviewQuality.rungName.${rung as (typeof RUNGS)[number]}`)
            : rung;
    /** A signal's subject: a reviewer named, an agent named and linked. */
    const signalSubject = (scope: string, id: string | null) => {
        if (!id) return null;
        if (scope === 'AGENT') {
            return names.agents[id] ? (
                <Link href={tenantHref(`/agents/${id}`)} className="text-content-info hover:underline">
                    {names.agents[id]}
                </Link>
            ) : (
                t('reviewQuality.formerAgent')
            );
        }
        return reviewerName(id);
    };

    /*
        Both labels are resolved HERE, not in the panel: the kind catalogue is
        `agents.proposals.kind.*`, which the proposal queue already owns, and the
        agent names come from the lookup above. The panel renders strings, so it
        needs neither catalogue and holds no label logic of its own.
    */
    const sampleAuditRows = sampleAudits.map((a) => ({
        id: a.id,
        agentLabel: agentLabel(a.agentId),
        kindLabel: tAgents(`proposals.kind.${a.proposalKind}`),
        sampledAt: a.sampledAt.toISOString(),
        approvedAt: a.approvedAt ? a.approvedAt.toISOString() : null,
        refusal: a.refusal,
        /*
            WHO WAS ASKED — #5738, and `null` claims nothing.

            The sampler leaves the column NULL for three reasons this row cannot
            tell apart: the proposal had no agent, the agent had no registered
            owner, or that owner was one of the approvers (#5307). So the panel
            says "not assigned" and never invents which of the three it was. A
            non-null id that will not resolve is a different case, and gets the
            page's existing former-member label.
        */
        assigneeLabel: a.assignedToUserId ? reviewerName(a.assignedToUserId) : null,
        /*
            The approval under review. The reviewer has to be able to read what
            they are judging, and the proposals page renders each row's rationale
            and diff — it just reads PENDING, so the link names the proposal and
            that page fetches it by id.
        */
        proposalHref: tenantHref(`/agents/proposals?proposal=${encodeURIComponent(a.proposalId)}`),
    }));

    const pct = (rate: number) => Math.round(rate * 100);
    const secs = (n: number) => Math.round(n * 10) / 10;

    return (
        <div className="space-y-section animate-fadeIn">
            <PageHeader
                back={{ smart: true }}
                breadcrumbs={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: tAgents('register.breadcrumb'), href: tenantHref('/agents') },
                    { label: t('crumb.reviewQuality') },
                ]}
                title={t('reviewQuality.title')}
                description={t('reviewQuality.pageDesc')}
                actions={
                    <AgentsViewsMenu
                        current="review-quality"
                        tenantSlug={tenantSlug}
                        canReviewProposals={mayReadAgentActivity(ctx.appPermissions.admin)}
                        canCompose={ctx.appPermissions.admin.view}
                        canInvestigate
                        canSetOrphanPass={Boolean(ctx.appPermissions?.admin?.tenant_lifecycle)}
                        canReadMemories={(await viewerAgentMemoryAffordances(ctx, tenantSlug)).canRead}
                    />
                }
            />

            <p className="text-sm text-content-muted" data-testid="review-quality-summary">
                {t('reviewQuality.summaryLine', {
                    days: report.windowDays,
                    decided: report.decided,
                    approved: report.approved,
                    rejected: report.rejected,
                })}
            </p>
            <p className="text-xs text-content-subtle">{t('reviewQuality.upperTailNote')}</p>

            {report.truncated && (
                <InlineNotice variant="warning">
                    {t('reviewQuality.truncated', { max: report.decided })}
                </InlineNotice>
            )}

            <section className="space-y-default">
                <Heading level={3} as="h2">
                    {t('reviewQuality.unobservableTitle')}
                </Heading>
                {/* Rendered ABOVE the numbers, and unconditionally — including on
                    an empty tenant. A blind spot mentioned only in a footnote is
                    a blind spot a reader assumes is not there. */}
                <ul className="space-y-tight">
                    {report.unobservable.map((code) => (
                        <li key={code} className="text-sm text-content-muted">
                            {t(`reviewQuality.unobservable.${code}`)}
                        </li>
                    ))}
                </ul>
            </section>

            {/*
                OUTSIDE the `decided === 0` branch below, deliberately. That
                branch is about the DECISION window; a sample audit drawn weeks
                ago is still open and still somebody's to answer, so hiding the
                queue on a quiet window would hide exactly the backlog this
                surface exists to show.
            */}
            <section className="space-y-default" data-testid="sample-audit-section">
                <Heading level={3} as="h2">
                    {tAgents('sampleAudit.title')}
                </Heading>
                <p className="text-sm text-content-muted">{tAgents('sampleAudit.intro')}</p>

                {/*
                    THE NUMBER, and the four renderings are the whole point of it.

                    `disagreementRate` is `null`, never 0, when nothing has been
                    answered — a tenant with a perfect record and a tenant nobody
                    ever reviewed must not read alike. So a null is PRINTED as not
                    reported, with its reason, rather than omitted or shown as 0%.

                    And `null` has TWO causes that are different facts: nothing
                    drawn, and nothing answered of what was drawn. A sampler that
                    has never run and a backlog of forty unanswered audits both
                    give a null, and only the second is somebody's to act on, so
                    they get their own sentences.

                    The percentage never appears without `answered` beside it. The
                    usecase's own docstring is explicit: 0% over 2 answers and 0%
                    over 200 are the same number and completely different
                    evidence, and "a caller that renders the percentage without it
                    is rendering a number that cannot be wrong".

                    `pending` is printed too and never folded into the
                    denominator — it is the one figure here that is about the
                    queue's correctness rather than the reviewers'.
                */}
                <div className="space-y-tight" data-testid="sample-audit-rate">
                    {sampleAuditRate.sampled === 0 ? (
                        <p className="text-sm text-content-muted">
                            {tAgents('sampleAudit.rate.neverDrawn')}
                        </p>
                    ) : sampleAuditRate.disagreementRate === null ? (
                        <p className="text-sm text-content-muted">
                            {tAgents('sampleAudit.rate.notReported', {
                                sampled: sampleAuditRate.sampled,
                            })}
                        </p>
                    ) : (
                        <p className="text-sm">
                            <span className="font-medium">
                                {tAgents('sampleAudit.rate.headline', {
                                    pct: pct(sampleAuditRate.disagreementRate),
                                })}
                            </span>{' '}
                            <span className="text-content-muted">
                                {tAgents('sampleAudit.rate.over', {
                                    answered: sampleAuditRate.answered,
                                    sampled: sampleAuditRate.sampled,
                                })}
                            </span>
                        </p>
                    )}
                    {sampleAuditRate.sampled > 0 && (
                        <p className="text-xs text-content-subtle" data-testid="sample-audit-rate-breakdown">
                            {tAgents('sampleAudit.rate.breakdown', {
                                concurred: sampleAuditRate.concurred,
                                dissented: sampleAuditRate.dissented,
                                indeterminate: sampleAuditRate.indeterminate,
                                pending: sampleAuditRate.pending,
                            })}
                        </p>
                    )}
                    {/*
                        The denominator is stated on the page, not only in a
                        docstring. An INDETERMINATE answer is IN it, so it pulls
                        the percentage down — and a reader comparing this with the
                        workpaper-review rate, which excludes its own
                        indeterminates, would otherwise read two differently
                        constructed figures as one kind of thing.
                    */}
                    {sampleAuditRate.answered > 0 && (
                        <p className="text-xs text-content-subtle">
                            {tAgents('sampleAudit.rate.denominatorNote')}
                        </p>
                    )}
                </div>

                <SampleAuditQueue
                    rows={sampleAuditRows}
                    outcomes={ANSWERABLE_OUTCOMES}
                    dissentCodes={[...SAMPLE_AUDIT_DISSENT_CODES]}
                />
            </section>

            {report.decided === 0 ? (
                <p className="text-sm text-content-muted">{t('reviewQuality.empty')}</p>
            ) : (
                <>
                    <section className="space-y-default">
                        <Heading level={3} as="h2">
                            {t('reviewQuality.signalsTitle')}
                        </Heading>
                        {report.signals.length === 0 ? (
                            <p className="text-sm text-content-muted">
                                {t('reviewQuality.signalsNone')}
                            </p>
                        ) : (
                            <ul className="space-y-default">
                                {report.signals.map((s) => (
                                    <ShadedRow as="li" padding="lg"
                                        key={`${s.code}:${s.subjectId ?? '-'}`}
                                        className="flex flex-col gap-tight"
                                    >
                                        <span className="flex items-center gap-compact">
                                            <StatusBadge variant="warning">
                                                {t(`reviewQuality.signal.${s.code}`)}
                                            </StatusBadge>
                                            {s.subjectId && (
                                                <span className="text-sm text-content-muted" data-testid="review-quality-signal-subject">
                                                    {signalSubject(s.scope, s.subjectId)}
                                                </span>
                                            )}
                                        </span>
                                        <span className="text-sm text-content-muted">
                                            {t('reviewQuality.signalMeasure', {
                                                observed: secs(s.observed),
                                                threshold: s.threshold,
                                                sample: s.sampleSize,
                                            })}
                                        </span>
                                    </ShadedRow>
                                ))}
                            </ul>
                        )}
                    </section>

                    <section className="space-y-default">
                        <Heading level={3} as="h2">
                            {t('reviewQuality.reviewersTitle')}
                        </Heading>
                        <ul className="space-y-default">
                            {report.reviewers.map((r) => (
                                <ShadedRow as="li" padding="lg"
                                    key={r.reviewerUserId}
                                    className="flex flex-col gap-tight"
                                >
                                    <span className="font-medium text-content-emphasis" data-testid="review-quality-reviewer">
                                        {reviewerName(r.reviewerUserId)}
                                    </span>
                                    <span className="text-sm text-content-muted">
                                        {r.estimates.reported
                                            ? t('reviewQuality.estimateReported', {
                                                  rate: pct(r.estimates.approvalRate),
                                                  decided: r.decided,
                                                  median: secs(r.estimates.medianSeconds),
                                                  p10: secs(r.estimates.p10Seconds),
                                              })
                                            : t('reviewQuality.estimateRefused', {
                                                  observed: r.estimates.observed,
                                                  required: r.estimates.required,
                                              })}
                                    </span>
                                    <span className="text-sm text-content-muted">
                                        {r.fastestSeconds === null
                                            ? ''
                                            : t('reviewQuality.fastest', {
                                                  seconds: secs(r.fastestSeconds),
                                              })}
                                        {r.bursts.length > 0
                                            ? ` · ${t('reviewQuality.burstCount', { count: r.bursts.length })}`
                                            : ''}
                                    </span>
                                </ShadedRow>
                            ))}
                        </ul>
                    </section>

                    <section className="space-y-default">
                        <Heading level={3} as="h2">
                            {t('reviewQuality.agentsTitle')}
                        </Heading>
                        <ul className="space-y-default">
                            {report.agents.map((a) => (
                                <ShadedRow as="li" padding="lg"
                                    key={a.agentId ?? 'unattributed'}
                                    className="flex flex-col gap-tight"
                                >
                                    <span className="font-medium text-content-emphasis" data-testid="review-quality-agent">
                                        {a.agentId && names.agents[a.agentId] ? (
                                            <Link href={tenantHref(`/agents/${a.agentId}`)} className="hover:underline">
                                                {names.agents[a.agentId]}
                                            </Link>
                                        ) : (
                                            agentLabel(a.agentId)
                                        )}
                                    </span>
                                    <span className="text-sm text-content-muted">
                                        {a.estimates.reported
                                            ? t('reviewQuality.estimateReported', {
                                                  rate: pct(a.estimates.approvalRate),
                                                  decided: a.decided,
                                                  median: secs(a.estimates.medianSeconds),
                                                  p10: secs(a.estimates.p10Seconds),
                                              })
                                            : t('reviewQuality.estimateRefused', {
                                                  observed: a.estimates.observed,
                                                  required: a.estimates.required,
                                              })}
                                    </span>
                                    <span className="text-sm text-content-muted">
                                        {Object.entries(a.rungCounts)
                                            .map(([rung, count]) =>
                                                t('reviewQuality.rungLabel', { rung: rungName(rung), count }),
                                            )
                                            .join(' · ')}
                                    </span>
                                    {a.secondApproverDeclared > 0 && (
                                        <span className="text-sm text-content-muted">
                                            {t('reviewQuality.secondApprover', {
                                                count: a.secondApproverDeclared,
                                            })}
                                        </span>
                                    )}
                                </ShadedRow>
                            ))}
                        </ul>
                    </section>
                </>
            )}
        </div>
    );
}
