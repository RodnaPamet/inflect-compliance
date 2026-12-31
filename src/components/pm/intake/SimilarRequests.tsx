'use client';

/**
 * "Similar", under a request a person may triage (roadmap 7.2a): up to five work
 * items and open requests that look like it, each with why, and "Merge into
 * this", which opens the page's own merge dialog with that one chosen. No model
 * takes part, and nothing is merged here.
 *
 * It is asked for after the request is there and stands below its buttons, so
 * nothing moves under a pointer. Nothing alike, or a read that failed, shows
 * nothing: the page promised none. A screen reader is told when it comes.
 *
 * Titles, words and lines are what people wrote, outsiders among them: text,
 * never markup.
 */
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { formatDate } from '@inflect/ui/lib/format-date';
import { TextLink } from '@/components/pm/links';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { TextButton } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { SimilarToRequest } from '@/lib/pm/intake/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useSimilarToRequest } from './data/intake-data';

const TITLE = 'max-w-full text-left text-sm wrap-anywhere';

function SimilarRow({ hit, onOpen, onMerge }: { hit: SimilarToRequest; onOpen: (id: string) => void; onMerge: (hit: SimilarToRequest) => void }) {
    const tSimilar = useTranslations('modules.pm.intake.similar');
    const tStatus = useTranslations('modules.pm.intake.status');
    const { projectById } = useWorkConfig();
    const tenantHref = useTenantHref();
    const about =
        hit.type === 'workItem'
            ? hit.stateName
            : [tSimilar('request'), projectById.get(hit.projectId)?.keyPrefix, formatDate(hit.createdAt), hit.status === 'SNOOZED' ? tStatus('SNOOZED') : null].filter(Boolean).join(' · ');
    return (
        <li className="flex flex-col items-start gap-tight border-t border-border-subtle py-3 first:border-t-0 first:pt-0 last:pb-0 sm:flex-row sm:justify-between sm:gap-default">
            <div className="min-w-0 max-w-full space-y-1">
                {hit.type === 'workItem' ? (
                    <TextLink href={tenantHref(`/pm/work-items/${encodeURIComponent(hit.key)}`)} className={TITLE}>
                        <span className="shrink-0 self-start whitespace-nowrap tabular-nums">{hit.key}</span> {hit.title}
                    </TextLink>
                ) : (
                    <TextButton onClick={() => onOpen(hit.id)} className={TITLE}>
                        {hit.title}
                    </TextButton>
                )}
                <p className="text-xs text-content-muted">{about}</p>
                {hit.words.length > 0 && <p className="text-sm text-content-default wrap-anywhere">{tSimilar('words', { words: hit.words.join(', ') })}</p>}
                {hit.near && <p className="text-sm text-content-default wrap-anywhere">{hit.near.line === null ? tSimilar('nearTitle') : tSimilar('near', { line: hit.near.line })}</p>}
            </div>
            <Button variant="secondary" size="sm" className="shrink-0" text={tSimilar('merge')} aria-label={tSimilar('mergeLabel', { title: hit.title })} onClick={() => onMerge(hit)} />
        </li>
    );
}

export function SimilarRequests({ requestId, onOpen, onMerge }: { requestId: string; onOpen: (id: string) => void; onMerge: (hit: SimilarToRequest) => void }) {
    const t = useTranslations('modules.pm.intake.similar');
    const { data, error } = useSimilarToRequest(requestId);
    const headingId = useId();
    const hits = data && !error ? data.hits : [];
    return (
        <>
            {/* There before the answer, so that what comes into it is read out. */}
            <p role="status" className="sr-only">
                {hits.length > 0 ? t('arrived', { count: hits.length }) : ''}
            </p>
            {hits.length > 0 && (
                <section aria-labelledby={headingId} className="space-y-default rounded-lg border border-border-subtle p-4" data-testid="pm-intake-similar">
                    <div className="space-y-1">
                        <Heading level={3} id={headingId}>
                            {t('title')}
                        </Heading>
                        <p className="text-xs text-content-muted">{t('note')}</p>
                    </div>
                    <ul>
                        {hits.map((hit) => (
                            <SimilarRow key={`${hit.type}:${hit.id}`} hit={hit} onOpen={onOpen} onMerge={onMerge} />
                        ))}
                    </ul>
                </section>
            )}
        </>
    );
}
