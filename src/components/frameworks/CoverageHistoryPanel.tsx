'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { ErrorState } from '@/components/ui/error-state';
import { FormField } from '@/components/ui/form-field';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading, textLinkVariants } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ApiClientError } from '@/lib/api-client';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

/**
 * "Coverage on two dates" on a framework's Coverage tab, reading
 * `?action=history` (`usecases/framework/coverage-history.ts`).
 *
 * The reader chooses the first date; the second starts as today. Nothing is
 * worked out before that, and nothing is drawn until the server says the
 * workspace's switch is on, for the reason the evidence-gap panel gives: only
 * the answer carries the switch.
 *
 * Every figure is the server's. A date with none reads "Not assessed", never
 * nought, and a cut read shows no figure at all. What is deleted since has no
 * name and no link, and neither has a control the reader's role does not show.
 */

type Reach = 'DIRECT' | 'PARTIALLY_COVERED' | 'REVIEW_NEEDED' | 'NOT_COVERED';
type Strength = 'EQUAL' | 'SUPERSET' | 'SUBSET' | 'INTERSECT' | 'RELATED';
type Direction = 'DOWN' | 'UP' | 'SAME';

interface Figures {
    total: number;
    covered: number;
    evidenced: number | null;
    partiallyCovered: number;
    reviewNeeded: number;
    notCovered: number;
}
interface NamedControl {
    controlId: string;
    control: { code: string | null; name: string } | null;
    controlWithheld: boolean;
}
interface NamedEvidence extends NamedControl {
    evidenceId: string;
    title: string | null;
}
interface Change {
    requirementId: string;
    code: string;
    title: string;
    direction: Direction;
    before: { covered: boolean; evidenced: boolean | null; reach: Reach };
    after: { covered: boolean; evidenced: boolean | null; reach: Reach };
    controlsAdded: NamedControl[];
    controlsRemoved: (NamedControl & { cause: 'UNLINKED' | 'CONTROL_DELETED' })[];
    applicabilityChanged: (NamedControl & { applicable: boolean })[];
    evidenceGained: NamedEvidence[];
    evidenceLost: (NamedEvidence & { cause: 'DELETED' | 'UNLINKED' | 'EXPIRED' | 'ARCHIVED' | 'STATUS' })[];
    routes: {
        framework: { key: string; name: string };
        code: string;
        title: string;
        before: Strength | null;
        after: Strength | null;
        because: 'MAPPING' | 'CONTROLS' | 'BOTH';
        /** Where the controls were linked, when that is not `code` alone. */
        linkedCodes?: string[];
    }[];
}
type Comparison = { from: string; to: string } & (
    | { status: 'INCOMPLETE'; read: string; cap: number }
    | { status: 'COMPARED' | 'NOT_ASSESSED'; evidence: 'SHOWN' | 'WITHHELD'; before: Figures | null; after: Figures | null; changes: Change[] }
);
export type CoverageHistoryPayload =
    | { enabled: false }
    | { enabled: true; framework: { key: string; name: string }; startsOn: string | null; today: string; comparison: Comparison | null };

const DIRECTION_VARIANT: Record<Direction, StatusBadgeVariant> = { DOWN: 'warning', UP: 'success', SAME: 'neutral' };

export function CoverageHistoryPanel({ tenantSlug, frameworkKey }: { tenantSlug: string; frameworkKey: string }) {
    const path = `/frameworks/${encodeURIComponent(frameworkKey)}?action=history`;
    const { data } = useTenantSWR<CoverageHistoryPayload>(path, { revalidateOnFocus: false });
    if (!data?.enabled) return null;
    return <CoverageHistoryBody key={frameworkKey} tenantSlug={tenantSlug} path={path} startsOn={data.startsOn} today={data.today} />;
}

function CoverageHistoryBody({ tenantSlug, path, startsOn, today }: { tenantSlug: string; path: string; startsOn: string | null; today: string }) {
    const t = useTranslations('frameworks.detail.history');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState(today);
    const nothingYet = !startsOn || startsOn >= today;
    const ready = from !== '' && to !== '' && from < to;

    return (
        <Card density="compact" id="coverage-history-panel" data-testid="coverage-history-panel">
            <div className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3}>{t('heading')}</Heading>
                    <p className="text-sm text-content-muted">{t('description')}</p>
                    {startsOn && <p className="text-xs text-content-muted">{t('startsOn', { date: formatDate(startsOn) })}</p>}
                </div>
                {nothingYet ? (
                    <InlineEmptyState title={t('nothingYetTitle')} description={t('nothingYetDescription')} />
                ) : (
                    <>
                        <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                            {(
                                [
                                    ['from', from, setFrom],
                                    ['to', to, setTo],
                                ] as const
                            ).map(([name, value, set]) => (
                                <FormField key={name} label={t(name)}>
                                    <DatePicker
                                        id={`coverage-history-${name}`}
                                        className="w-full"
                                        placeholder={t('chooseDate')}
                                        value={parseYMD(value)}
                                        onChange={(date) => set(toYMD(date) ?? '')}
                                        disabledDays={[{ before: parseYMD(startsOn)! }, { after: parseYMD(today)! }]}
                                    />
                                </FormField>
                            ))}
                        </div>
                        {ready ? (
                            <Compared tenantSlug={tenantSlug} path={`${path}&from=${from}&to=${to}`} />
                        ) : (
                            <p className="text-sm text-content-subtle">{from !== '' && to !== '' ? t('notInOrder') : t('chooseHint')}</p>
                        )}
                    </>
                )}
            </div>
        </Card>
    );
}

function Compared({ tenantSlug, path }: { tenantSlug: string; path: string }) {
    const t = useTranslations('frameworks.detail.history');
    const { data, error, isLoading, mutate } = useTenantSWR<CoverageHistoryPayload>(path, { revalidateOnFocus: false });
    if (error) {
        return (
            <ErrorState
                title={(error instanceof ApiClientError && error.reason) || t('errorLoad')}
                onRetry={() => void mutate()}
                retryLabel={t('retry')}
            />
        );
    }
    if (isLoading || !data) return <SkeletonCard lines={4} />;
    const comparison = data.enabled ? data.comparison : null;
    return comparison && <ComparisonView tenantSlug={tenantSlug} comparison={comparison} />;
}

function ComparisonView({ tenantSlug, comparison }: { tenantSlug: string; comparison: Comparison }) {
    const t = useTranslations('frameworks.detail.history');
    if (comparison.status === 'INCOMPLETE') {
        return (
            <div data-testid="coverage-history-incomplete">
                <InlineEmptyState title={t('notAssessed')} description={t('incomplete', { cap: comparison.cap })} />
            </div>
        );
    }
    if (comparison.status === 'NOT_ASSESSED') {
        return (
            <div data-testid="coverage-history-not-assessed">
                <InlineEmptyState title={t('notAssessed')} description={t('nothingOnEither')} />
            </div>
        );
    }
    const { before, after, changes, evidence } = comparison;
    const figure = (figures: Figures | null, key: keyof Figures) => {
        const value = figures?.[key] ?? null;
        return value === null || !figures ? t('notAssessed') : t('ofTotal', { count: value, total: figures.total });
    };
    const rows = (['covered', 'evidenced', 'partiallyCovered', 'reviewNeeded', 'notCovered'] as const).filter((key) => key !== 'evidenced' || evidence === 'SHOWN');

    return (
        <div className="space-y-default" data-testid="coverage-history-result">
            <dl className="space-y-compact">
                {rows.map((key) => (
                    <div key={key} className="space-y-tight border-t border-border-subtle pt-3" data-testid={`coverage-history-${key}`}>
                        <dt className="text-sm text-content-muted">{t(`figure.${key}`)}</dt>
                        <dd className="flex flex-wrap gap-default text-sm text-content-default">
                            <span>{t('onDate', { date: formatDate(comparison.from), value: figure(before, key) })}</span>
                            <span>{t('onDate', { date: formatDate(comparison.to), value: figure(after, key) })}</span>
                        </dd>
                    </div>
                ))}
            </dl>
            {evidence === 'WITHHELD' && changes.length > 0 && <p className="text-xs text-content-muted">{t('evidenceWithheld')}</p>}
            {changes.length === 0 ? (
                <InlineEmptyState
                    title={t(evidence === 'WITHHELD' ? 'noChangeShownTitle' : 'noChangeTitle')}
                    description={t(evidence === 'WITHHELD' ? 'evidenceWithheld' : 'noChangeDescription')}
                />
            ) : (
                <section className="space-y-compact" aria-label={t('changes')}>
                    <p className="text-sm font-medium text-content-default">{t('changes')}</p>
                    <ul className="space-y-compact" data-testid="coverage-history-changes">
                        {changes.map((change) => (
                            <ChangeItem key={change.requirementId} tenantSlug={tenantSlug} change={change} />
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}

function ChangeItem({ tenantSlug, change }: { tenantSlug: string; change: Change }) {
    const t = useTranslations('frameworks.detail.history');
    const tc = useContentText();
    const standing = ({ evidenced, reach }: Change['before']) => t(`standing.${evidenced ? 'EVIDENCED' : reach}`);
    const link = cn(textLinkVariants({ tone: 'link' }), 'inline break-words');
    const control = ({ controlId, control: named, controlWithheld }: NamedControl) =>
        named ? (
            <Link href={`/t/${tenantSlug}/controls/${controlId}`} className={link}>
                {named.code ? `${named.code} · ${tc(named.name)}` : tc(named.name)}
            </Link>
        ) : (
            t(controlWithheld ? 'withheldControl' : 'deletedControl')
        );
    const evidence = (item: NamedEvidence) =>
        item.title === null ? (
            t('deletedEvidence')
        ) : (
            <Link href={`/t/${tenantSlug}/evidence?ev=${encodeURIComponent(item.evidenceId)}`} className={link}>
                {item.title}
            </Link>
        );
    const strength = (value: Strength | null) => (value ? t(`strength.${value}`) : t('noRoute'));

    return (
        <li className="space-y-tight border-t border-border-subtle pt-3" data-testid={`coverage-history-change-${change.code}`}>
            <div className="flex flex-wrap items-baseline gap-compact">
                <code className="font-mono text-xs text-content-subtle">{change.code}</code>
                <span className="text-sm text-content-default">{tc(change.title)}</span>
                <StatusBadge variant={DIRECTION_VARIANT[change.direction]} size="sm" icon={null} className="whitespace-normal">
                    {change.direction === 'SAME'
                        ? t('unchanged', { state: standing(change.after) })
                        : t('moved', { before: standing(change.before), after: standing(change.after) })}
                </StatusBadge>
            </div>
            <ul className="space-y-tight pl-4 text-xs text-content-muted">
                {change.controlsRemoved.map((c) => (
                    <li key={`r${c.controlId}`}>{t.rich(`controlRemoved.${c.cause}`, { control: () => control(c) })}</li>
                ))}
                {change.controlsAdded.map((c) => (
                    <li key={`a${c.controlId}`}>{t.rich('controlAdded', { control: () => control(c) })}</li>
                ))}
                {change.applicabilityChanged.map((c) => (
                    <li key={`n${c.controlId}`}>{t.rich(c.applicable ? 'nowApplicable' : 'nowNotApplicable', { control: () => control(c) })}</li>
                ))}
                {change.evidenceLost.map((e) => (
                    <li key={`l${e.controlId}${e.evidenceId}`}>
                        {t.rich(`evidenceLost.${e.cause}`, { evidence: () => evidence(e), control: () => control(e) })}
                    </li>
                ))}
                {change.evidenceGained.map((e) => (
                    <li key={`g${e.controlId}${e.evidenceId}`}>{t.rich('evidenceGained', { evidence: () => evidence(e), control: () => control(e) })}</li>
                ))}
                {change.routes.map((r) => (
                    <li key={`m${r.framework.key}${r.code}`}>
                        {t(`route.${r.because}`, { framework: r.framework.name, code: r.code, before: strength(r.before), after: strength(r.after) })}
                        {r.linkedCodes && <span className="block text-content-subtle">{t('routeLinkedTo', { codes: r.linkedCodes.join(', ') })}</span>}
                    </li>
                ))}
            </ul>
        </li>
    );
}
