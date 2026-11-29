'use client';

/**
 * One of the auditor agent's workpapers, as recorded (#6034, extracted from
 * internal audit's review sheet, #3677): the facts, the agent's narrative, each
 * sampled unit's outcome and the exceptions, every code read as words.
 *
 * Shared by the review sheet (`audits/workpaper-reviews`) and the workpapers
 * page (`audits/workpapers`). A route directory is not a module another surface
 * imports from (`tests/guards/route-import-boundaries.test.ts`), so it lives
 * here. Read-only: nothing here writes.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useWorkpaperLabels } from './workpaper-labels';

export interface WorkpaperItemOutcome {
    unitId: string;
    outcome: string;
    code: string | null;
}

export interface WorkpaperExceptionRow {
    unitId: string | null;
    code: string;
    proposalId?: string;
}

/** A workpaper as the reads return it (dates as ISO strings over the wire). */
export interface WorkpaperRecordData {
    id: string;
    procedureId: string;
    catalogueVersion: number;
    periodLabel: string;
    populationDefinition: string;
    populationCount: number;
    populationDigest: string;
    sampleEpoch: string | null;
    seedFingerprint: string | null;
    sampleSize: number | null;
    sampledUnitIds: string[];
    parametersJson: Record<string, unknown> | null;
    attributesTested: string[];
    itemOutcomesJson: WorkpaperItemOutcome[];
    exceptionsJson: WorkpaperExceptionRow[];
    conclusion: string;
    conclusionBasis: string;
    evidenceRefs: string[];
    proposalIds: string[];
    auditorAgentId: string;
    controlTestRunId: string;
    createdAt: string;
    findingLinks?: { findingId: string; createdAt: string }[];
}

export interface WorkpaperNarrative {
    text: string;
    exceptionCodes: string[];
    runId: string;
    createdAt: string;
}

/** Shown, and capped: a population can hold 5,000 units. */
export const UNIT_ROW_CAP = 200;

export function WorkpaperRecord({
    workpaper: wp,
    narrative,
    auditorAgent,
    extraFacts,
    testIdPrefix = 'workpaper',
}: {
    workpaper: WorkpaperRecordData;
    narrative: WorkpaperNarrative | null;
    /** The auditor agent that wrote it, or null when the register no longer holds it. */
    auditorAgent?: { id: string; name: string } | null;
    /** Further facts a surface adds at the end of the record (the review sheet's draw). */
    extraFacts?: React.ReactNode;
    testIdPrefix?: string;
}) {
    const t = useTranslations('audits');
    const labels = useWorkpaperLabels();
    const tenantHref = useTenantHref();
    return (
        <>
            <section className="space-y-tight">
                <Heading level={3} as="h3">{t('workpaperReviews.sectionRecord')}</Heading>
                <dl className="space-y-tight" data-testid={`${testIdPrefix}-facts`}>
                    <Field label={t('workpaperReviews.fieldProcedure')}>
                        {t('workpaperReviews.procedureValue', {
                            procedure: labels.procedure(wp.procedureId),
                            version: wp.catalogueVersion,
                        })}
                    </Field>
                    <Field label={t('workpaperReviews.fieldPeriod')}>{wp.periodLabel}</Field>
                    <Field label={t('workpaperReviews.fieldPopulation')}>
                        {t('workpaperReviews.populationValue', { count: wp.populationCount })}
                    </Field>
                    <Field label={t('workpaperReviews.fieldPopulationDefinition')}>
                        {wp.populationDefinition}
                    </Field>
                    <Field label={t('workpaperReviews.fieldPopulationDigest')}>
                        <span className="font-mono text-xs break-all">{wp.populationDigest}</span>
                    </Field>
                    <Field label={t('workpaperReviews.fieldSample')}>
                        {wp.sampleEpoch
                            ? t('workpaperReviews.sampleValue', {
                                  size: wp.sampleSize ?? 0,
                                  epoch: wp.sampleEpoch,
                              })
                            : t('workpaperReviews.noSample')}
                    </Field>
                    {wp.seedFingerprint && (
                        <Field label={t('workpaperReviews.fieldSeedFingerprint')}>
                            <span className="font-mono text-xs break-all">{wp.seedFingerprint}</span>
                        </Field>
                    )}
                    <Field label={t('workpaperReviews.fieldAttributes')}>
                        {wp.attributesTested.length > 0 ? wp.attributesTested.join(', ') : '—'}
                    </Field>
                    <Field label={t('workpaperReviews.fieldParameters')}>
                        {labels.parameters(wp.parametersJson)}
                    </Field>
                    <Field label={t('workpaperReviews.fieldConclusion')}>
                        {labels.conclusion(wp.conclusion, wp.conclusionBasis)}
                    </Field>
                    <Field label={t('workpaperReviews.fieldEvidence')}>
                        {wp.evidenceRefs.length > 0 ? wp.evidenceRefs.join(', ') : '—'}
                    </Field>
                    <Field label={t('workpaperReviews.fieldAuditor')}>
                        {auditorAgent ? (
                            <Link
                                href={tenantHref(`/agents/${auditorAgent.id}`)}
                                className="text-content-info hover:underline"
                                data-testid={`${testIdPrefix}-auditor-link`}
                            >
                                {auditorAgent.name}
                            </Link>
                        ) : (
                            t('workpaperReviews.auditorUnknown')
                        )}
                    </Field>
                    <Field label={t('workpaperReviews.fieldWritten')}>{formatDateTime(wp.createdAt)}</Field>
                    {extraFacts}
                </dl>
            </section>

            <section className="space-y-tight" data-testid={`${testIdPrefix}-narrative`}>
                <Heading level={3} as="h3">{t('workpaperReviews.sectionNarrative')}</Heading>
                {narrative ? (
                    <>
                        <InlineNotice variant="info" icon={null}>
                            {t('workpaperReviews.narrativeNotice')}
                        </InlineNotice>
                        <p className="text-sm whitespace-pre-wrap" data-testid={`${testIdPrefix}-narrative-text`}>
                            {narrative.text}
                        </p>
                        <p className="text-xs text-content-muted">
                            {t('workpaperReviews.narrativeMeta', {
                                at: formatDateTime(narrative.createdAt),
                                run: narrative.runId,
                            })}
                        </p>
                    </>
                ) : (
                    <p className="text-sm text-content-muted">{t('workpaperReviews.noNarrative')}</p>
                )}
            </section>

            <section className="space-y-tight">
                <Heading level={3} as="h3">
                    {t('workpaperReviews.sectionOutcomes', { count: wp.itemOutcomesJson.length })}
                </Heading>
                <ul className="space-y-tight text-sm" data-testid={`${testIdPrefix}-outcomes`}>
                    {wp.itemOutcomesJson.slice(0, UNIT_ROW_CAP).map((o) => (
                        <li key={o.unitId} className="text-xs">
                            <span className="font-mono">{o.unitId}</span> · {labels.outcome(o.outcome)}
                            {o.code ? ` · ${labels.code(o.code)}` : ''}
                        </li>
                    ))}
                </ul>
                {wp.itemOutcomesJson.length > UNIT_ROW_CAP && (
                    <p className="text-xs text-content-muted">
                        {t('workpaperReviews.moreRows', { more: wp.itemOutcomesJson.length - UNIT_ROW_CAP })}
                    </p>
                )}
            </section>

            <section className="space-y-tight">
                <Heading level={3} as="h3">
                    {t('workpaperReviews.sectionExceptions', { count: wp.exceptionsJson.length })}
                </Heading>
                {wp.exceptionsJson.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('workpaperReviews.noExceptions')}</p>
                ) : (
                    <ul className="space-y-tight text-sm" data-testid={`${testIdPrefix}-exceptions`}>
                        {wp.exceptionsJson.slice(0, UNIT_ROW_CAP).map((e, i) => (
                            <li key={`${e.unitId ?? 'POPULATION'}-${e.code}-${i}`} className="text-xs">
                                {e.unitId ? (
                                    <span className="font-mono">{e.unitId}</span>
                                ) : (
                                    t('workpaperReviews.populationLevel')
                                )}{' '}
                                · {labels.code(e.code)}
                                {e.proposalId ? ` · ${t('workpaperReviews.exceptionProposed')}` : ''}
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {wp.findingLinks !== undefined && (
                <section className="space-y-tight">
                    <Heading level={3} as="h3">
                        {t('workpapers.sectionFindings', { count: wp.findingLinks.length })}
                    </Heading>
                    {wp.findingLinks.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('workpapers.noFindings')}</p>
                    ) : (
                        <ul className="space-y-tight text-sm" data-testid={`${testIdPrefix}-findings`}>
                            {wp.findingLinks.map((f) => (
                                <li key={f.findingId}>
                                    <Link
                                        href={tenantHref(`/findings?finding=${encodeURIComponent(f.findingId)}`)}
                                        className="text-content-info hover:underline font-mono text-xs"
                                    >
                                        {f.findingId}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            )}
        </>
    );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-tight sm:flex-row sm:items-baseline sm:gap-compact">
            <dt className="min-w-[10rem] text-xs uppercase tracking-wide text-content-subtle">{label}</dt>
            <dd className="min-w-0 break-words text-sm text-content-default">{children}</dd>
        </div>
    );
}

export { Field as WorkpaperField };
