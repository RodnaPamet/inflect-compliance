'use client';

/**
 * What a person states about the year (Inflect Business P19), in four parts,
 * each changed on its own. Nothing here is guessed: a part nobody stated is
 * shown as not stated, and the checks say when that matters.
 */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CIT_DONATION_FIELDS, CIT_INTEREST_FIELDS } from '@/lib/erp/cit/contract';
import { CompanySection } from './CompanySection';
import type { CitPageProps } from './CorporateTaxClient';
import { Fact, Section } from './fields';
import { CIT_FACT_PARTS, type CitFactPart } from './use-cit-dialog';
import { useCitPeople } from './use-cit-people';

export function FactsView(page: CitPageProps) {
    const { data, tenantSlug, userId } = page;
    const t = useTranslations('modules.erp.corporateTax');
    const nameOf = useCitPeople(tenantSlug, userId);
    const stated = data.facts;
    return (
        <div className="space-y-section">
            {/* The other parts are kept with the first, so it is stated before them. */}
            {CIT_FACT_PARTS.filter((part) => stated !== null || part === 'year').map((part) => (
                <FactsPart key={part} {...page} part={part} />
            ))}
            <CompanySection {...page} />
            {stated && (
                <p className="text-sm text-content-muted" id="erp-cit-facts-by">
                    {t('facts.lastChanged', { name: nameOf(stated.updatedByUserId), day: formatDate(stated.updatedAt) })}
                </p>
            )}
        </div>
    );
}

function FactsPart({ part, data, canManage, money, open, year }: CitPageProps & { part: CitFactPart }) {
    const t = useTranslations('modules.erp.corporateTax');
    const facts = data.facts?.facts ?? null;
    const notStated = t('facts.notStated');
    const rows: Array<{ id: string; label: string; value: string }> | null = (() => {
        if (!facts) return null;
        if (part === 'year') {
            return [
                { id: 'activity', label: t('facts.activity'), value: t(`activity.${facts.activity}`) },
                { id: 'lossElection', label: t('facts.lossElection'), value: facts.lossElection ? t(`lossElection.${facts.lossElection}`) : notStated },
                { id: 'advanceRegime', label: t('facts.advanceRegime'), value: facts.advanceRegime ? t(`advanceRegime.${facts.advanceRegime}`) : notStated },
                { id: 'advancesDetermined', label: t('facts.advancesDetermined'), value: facts.advancesDetermined ? money(facts.advancesDetermined) : t('facts.sameAsPaid') },
                { id: 'overpaidUse', label: t('facts.overpaidUse'), value: facts.overpaidUse ? t(`overpaidUse.${facts.overpaidUse}`) : notStated },
            ];
        }
        if (part === 'donations') return facts.donations && CIT_DONATION_FIELDS.map((f) => ({ id: f, label: t(`donation.${f}`), value: money(facts.donations?.[f] ?? '0') }));
        if (part === 'interest') return facts.interest && CIT_INTEREST_FIELDS.map((f) => ({ id: f, label: t(`interest.${f}`), value: money(facts.interest?.[f] ?? '0') }));
        const next = facts.nextYear;
        return (
            next && [
                { id: 'netSales', label: t('nextYear.netSales', { year: String(Number(year) - 1) }), value: money(next.netSales) },
                { id: 'forecastProfit', label: t('nextYear.forecastProfit', { year: String(Number(year) + 1) }), value: money(next.forecastProfit) },
                { id: 'formedInYear', label: t('field.formedInYear'), value: next.formedInYear === null ? notStated : String(next.formedInYear) },
                { id: 'choosesQuarterly', label: t('nextYear.choosesQuarterly'), value: next.choosesQuarterly ? t('yes') : t('no') },
            ]
        );
    })();
    return (
        <Section
            id={`erp-cit-facts-${part}`}
            title={t(`facts.${part}.title`)}
            description={t(`facts.${part}.desc`)}
            action={
                canManage && data.rules ? (
                    <Button variant="secondary" size="sm" onClick={() => open({ kind: 'facts', part })} aria-label={t('facts.changeNamed', { part: t(`facts.${part}.title`) })} id={`erp-cit-facts-change-${part}`}>
                        {rows ? t('facts.change') : t('facts.stateIt')}
                    </Button>
                ) : undefined
            }
        >
            {rows ? (
                <dl className="grid grid-cols-1 gap-default sm:grid-cols-2 md:grid-cols-3">
                    {rows.map((r) => (
                        <Fact key={r.id} label={r.label} value={r.value} />
                    ))}
                </dl>
            ) : (
                <InlineEmptyState title={notStated} description={t(`facts.${part}.notStatedHint`)} />
            )}
        </Section>
    );
}
