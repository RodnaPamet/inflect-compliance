'use client';

/**
 * What the checks found (Inflect Business P19): what stops the filing first,
 * then what to look at, each as a sentence with its figures and the place to
 * put it right.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { citComputed, citFindingKey, citFindingPlace, citFindingsSorted, type CitComputedWire, type CitPlace } from '@/lib/erp/cit/cit-ui';
import { CIT_ADVANCE_REGIMES } from '@/lib/erp/cit/contract';
import { CIT_ROW_OF } from '@/lib/erp/cit/rows';
import { closeRunHref } from '@/lib/erp/close/close-ui';
import { useFilingPeriod } from '../use-filing-words';
import type { CitPageProps } from './CorporateTaxClient';
import { Section } from './fields';
import { useRowLabel } from './use-row-label';

type Finding = CitComputedWire['findings'][number];
const ANNEXES = ['1011', '1012', '1013'] as const;

export function CitFindings({ findings, ...page }: CitPageProps & { findings: readonly Finding[] }) {
    const t = useTranslations('modules.erp.corporateTax');
    const labelOf = useRowLabel();
    const period = useFilingPeriod();
    const { money } = page;

    /** What the finding is about, in words: a line, a year, an annex, an asset or a way of paying. */
    function aboutOf(subject: string | undefined): string {
        if (!subject) return '';
        const annex = ANNEXES.find((a) => a === subject);
        if (annex) return t(`annex.${annex}`);
        const regime = CIT_ADVANCE_REGIMES.find((r) => r === subject);
        if (regime) return t(`advanceRegime.${regime}`);
        return CIT_ROW_OF.has(subject) ? labelOf(subject) : subject;
    }
    function sentence(f: Finding): string {
        const values = Object.entries(f.values ?? {}).map(([key, value]) => (key.endsWith('Minor') ? [key.slice(0, -5), money(value)] : [key, key === 'periodCode' ? period(value, true) : value]));
        const about = aboutOf(f.subject);
        // Past the first assets the server names only how many more there are.
        if (f.values?.more) return t('finding.moreAssets', { about: t(`findingTitle.${citFindingKey(f.code)}`), more: f.values.more });
        return t(`finding.${citFindingKey(f.code)}`, { about, ...Object.fromEntries(values) } as never);
    }

    return (
        <Section id="erp-cit-findings" title={t('findings.title')}>
            {findings.length === 0 ? (
                <InlineEmptyState title={t('findings.clean')} description={t('findings.cleanDesc')} />
            ) : (
                <ul className="space-y-compact text-sm">
                    {citFindingsSorted(findings).map((f, i) => {
                        const place = citFindingPlace(f.code);
                        return (
                            <ShadedRow as="li" key={i} className="space-y-tight" data-testid={`erp-cit-finding-${f.code}`}>
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={f.severity === 'BLOCKER' ? 'error' : 'warning'}>{t(`severity.${f.severity === 'BLOCKER' ? 'BLOCKER' : 'WARNING'}`)}</StatusBadge>
                                    <span className="min-w-0 break-words font-medium text-content-emphasis">{t(`findingTitle.${citFindingKey(f.code)}`)}</span>
                                </div>
                                <p className="break-words text-content-default">{sentence(f)}</p>
                                {place && <FindingPlace {...page} place={place} index={i} />}
                            </ShadedRow>
                        );
                    })}
                </ul>
            )}
        </Section>
    );
}

function FindingPlace({ place, index, tenantSlug, bookId, year, data, go }: CitPageProps & { place: CitPlace; index: number }) {
    const t = useTranslations('modules.erp.corporateTax');
    const label = t(`place.${place}`);
    if (place === 'facts' || place === 'amounts') {
        return (
            <Button variant="ghost" size="sm" onClick={() => go(place)} id={`erp-cit-finding-place-${index}`}>
                {label}
            </Button>
        );
    }
    const book = encodeURIComponent(bookId);
    const runId = citComputed(data)?.close.frozen?.closeRunId;
    const href =
        place === 'assets'
            ? `/t/${tenantSlug}/erp/assets?book=${book}`
            : place === 'statements'
              ? `/t/${tenantSlug}/erp/financial-statements?book=${book}&year=${year}`
              : place === 'yearEnd'
                ? `/t/${tenantSlug}/erp/year-end?book=${book}&year=${year}`
              : runId
                ? closeRunHref(tenantSlug, bookId, runId)
                : `/t/${tenantSlug}/erp/close?book=${book}`;
    return (
        <Link href={href} prefetch={false} className="inline-block text-content-emphasis underline" id={`erp-cit-finding-place-${index}`}>
            {label}
        </Link>
    );
}
