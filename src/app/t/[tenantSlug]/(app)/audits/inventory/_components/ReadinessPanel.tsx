'use client';

/**
 * WHAT THIS DATA IS ENOUGH FOR (Infleqt Audit 7a): the four pieces of inventory
 * work, each with what it lacks and what to ask the client for, also where it can
 * be done only in part. Folded, it says how many of them the data is enough for.
 */
import { ArrowUpRight } from '@inflect/ui/components/ui/icons/glyphs/arrow-up-right';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import type { Readiness } from '@/lib/audit-datasets/column-uses';
import { askFor } from '@/lib/audit-inventory/asks';

import { countsHref } from '../counts/_components/count-ui';
import { valuationsHref } from '../valuation/_components/valuation-ui';
import { ageingsHref } from '../ageing/_components/ageing-ui';
import { comparisonsHref } from '../comparison/_components/comparison-ui';
import { cutoffTestsHref } from '../cut-off/_components/cutoff-ui';
import { askHref, useInventoryWords } from './inventory-ui';

export function ReadinessPanel({ tenantSlug, auditId, listId, readiness, mayRequest, closed }: { tenantSlug: string; auditId: string; listId?: string; readiness: readonly Readiness[]; mayRequest: boolean; closed: boolean }) {
    const { t } = useInventoryWords();
    // In an audit that is over a sentence does not say to do what cannot be done.
    const because = (why: string) => (closed && t.has(`whyClosed.${why}`) ? t(`whyClosed.${why}`) : t(`why.${why}`));
    const enough = readiness.filter(({ why }) => why === null).length;
    return (
        <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4" id="inventory-readiness">
            <AccordionItem value="readiness" density="compact">
                <AccordionTrigger size="sm" id="inventory-readiness-open" className="min-h-11">
                    <span className="text-left">{t('readiness.title', { enough, all: readiness.length })}</span>
                </AccordionTrigger>
                <AccordionContent size="sm">
                    <p className="pt-1 text-sm text-content-muted">{t('readiness.later')}</p>
                    <ul className="grid grid-cols-1 gap-compact pt-2 md:grid-cols-2">
                        {readiness.map(({ procedure, why, without }) => {
                            const ask = mayRequest ? ((why === null ? without : [why]).map((lacks) => askFor(lacks, procedure)).find((one) => one !== null) ?? null) : null;
                            return (
                                <ShadedRow as="li" key={procedure} id={`inventory-ready-${procedure}`} className="space-y-tight">
                                    <div className="flex flex-wrap items-center gap-tight">
                                        <span className="font-medium text-content-emphasis">{t(`procedure.${procedure}`)}</span>
                                        <StatusBadge size="sm" variant={why === null ? 'success' : 'neutral'}>
                                            {why === null ? t('readiness.enough') : t('readiness.notEnough')}
                                        </StatusBadge>
                                    </div>
                                    <p className="text-sm text-content-muted">{t(`procedureDesc.${procedure}`)}</p>
                                    {why !== null && <p className="text-sm text-content-default">{because(why)}</p>}
                                    {without.map((lacks) => (
                                        <p key={lacks} className="text-sm text-content-muted">
                                            {t(`without.${lacks}`)}
                                        </p>
                                    ))}
                                    {procedure === 'COUNT' && (
                                        <TextLink href={countsHref(tenantSlug, auditId)} id="inventory-ready-counts" className="inline-flex min-h-11 items-center text-sm">
                                            {t('readiness.toCounts')}
                                        </TextLink>
                                    )}
                                    {procedure === 'COUNT' && (
                                        <TextLink href={comparisonsHref(tenantSlug, auditId)} id="inventory-ready-comparisons" className="inline-flex min-h-11 items-center text-sm">
                                            {t('readiness.toComparisons')}
                                        </TextLink>
                                    )}
                                    {procedure === 'CUT_OFF' && (
                                        <TextLink href={cutoffTestsHref(tenantSlug, auditId)} id="inventory-ready-cutoff" className="inline-flex min-h-11 items-center text-sm">
                                            {t('readiness.toCutoff')}
                                        </TextLink>
                                    )}
                                    {procedure === 'SLOW_MOVING' && (
                                        <TextLink href={ageingsHref(tenantSlug, auditId)} id="inventory-ready-ageings" className="inline-flex min-h-11 items-center text-sm">
                                            {t('readiness.toAgeings')}
                                        </TextLink>
                                    )}
                                    {procedure === 'VALUATION' && (
                                        <TextLink href={valuationsHref(tenantSlug, auditId)} id="inventory-ready-valuations" className="inline-flex min-h-11 items-center text-sm">
                                            {t('readiness.toValuations')}
                                        </TextLink>
                                    )}
                                    {ask && (
                                        <TextLink href={askHref(tenantSlug, auditId, ask, listId)} id={`inventory-ask-${procedure}`} className="inline-flex min-h-11 items-center gap-1 text-sm">
                                            {t(`askAction.${ask}`)}
                                            <ArrowUpRight className="size-3.5" aria-hidden="true" />
                                        </TextLink>
                                    )}
                                </ShadedRow>
                            );
                        })}
                    </ul>
                </AccordionContent>
            </AccordionItem>
        </Accordion>
    );
}
