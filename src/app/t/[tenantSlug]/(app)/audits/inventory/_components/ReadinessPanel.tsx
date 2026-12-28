'use client';

/**
 * WHAT THIS DATA IS ENOUGH FOR (Infleqt Audit 7a): the four pieces of inventory
 * work, each with what it lacks and what to ask the client for. Closed, it says
 * how many of them the data is enough for.
 */
import { ArrowUpRight } from '@inflect/ui/components/ui/icons/glyphs/arrow-up-right';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import type { Readiness } from '@/lib/audit-datasets/column-uses';
import { askFor } from '@/lib/audit-inventory/asks';

import { askHref, useInventoryWords } from './inventory-ui';

export function ReadinessPanel({ tenantSlug, auditId, readiness, mayRequest }: { tenantSlug: string; auditId: string; readiness: readonly Readiness[]; mayRequest: boolean }) {
    const { t } = useInventoryWords();
    const enough = readiness.filter(({ why }) => why === null).length;
    return (
        <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4" id="inventory-readiness">
            <AccordionItem value="readiness" density="compact">
                <AccordionTrigger size="sm" id="inventory-readiness-open" className="min-h-11">
                    <span className="text-left">{t('readiness.title', { enough, all: readiness.length })}</span>
                </AccordionTrigger>
                <AccordionContent size="sm">
                    <ul className="grid grid-cols-1 gap-compact pt-2 md:grid-cols-2">
                        {readiness.map(({ procedure, why, without }) => {
                            const ask = why && mayRequest ? askFor(why, procedure) : null;
                            return (
                                <ShadedRow as="li" key={procedure} id={`inventory-ready-${procedure}`} className="space-y-tight">
                                    <div className="flex flex-wrap items-center gap-tight">
                                        <span className="font-medium text-content-emphasis">{t(`procedure.${procedure}`)}</span>
                                        <StatusBadge size="sm" variant={why === null ? 'success' : 'neutral'}>
                                            {why === null ? t('readiness.enough') : t('readiness.notEnough')}
                                        </StatusBadge>
                                    </div>
                                    <p className="text-sm text-content-muted">{t(`procedureDesc.${procedure}`)}</p>
                                    {why !== null && <p className="text-sm text-content-default">{t(`why.${why}`)}</p>}
                                    {without.map((lacks) => (
                                        <p key={lacks} className="text-sm text-content-muted">
                                            {t(`without.${lacks}`)}
                                        </p>
                                    ))}
                                    {ask && (
                                        <TextLink href={askHref(tenantSlug, auditId, ask)} id={`inventory-ask-${procedure}`} className="inline-flex min-h-11 items-center gap-1 text-sm">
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
