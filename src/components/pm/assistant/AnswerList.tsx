'use client';

/**
 * The list a person asked the assistant for, below its answer (roadmap 7.3):
 * what it holds in one sentence, its filters in the look the list gives them,
 * how many work items it has now, and what no filter says. Two links lead on:
 * to the list itself, and to the same list with its own "Save view" open, so a
 * view is saved by the person, on the page that saves views.
 *
 * The assistant sends the list's address, what was left out and codes. The
 * names are read here as the reader (`GET /pm/work-items/shown-list`), so
 * nothing on the card is a model's account of the filters. If that read fails,
 * the rest stands: what was left out is never the part that is missing.
 */
import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { AnswerPageLink, type ModuleListProps } from '@/components/assistant/answer-links';
import { filterIcon } from '@/components/pm/work-items/filter-icons';
import { FilterChip } from '@/components/ui/filter/filter-chip';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { savingAddress } from '@/lib/pm/work-items/list-address';
import { isListNote, listChips, listSentence, type ListTeller, type ShownList } from '@/lib/pm/work-items/list-words';

/** A finger's height for a link that stands alone. */
const LINK = 'pointer-coarse:min-h-11';

export function AnswerList({ shown, tenantHref }: ModuleListProps) {
    const tItems = useTranslations('modules.pm.workItems');
    const tList = useTranslations('modules.pm.assistant.list');
    const { data, error } = useTenantSWR<ShownList>(`/pm/work-items/shown-list?address=${encodeURIComponent(shown.path)}`);
    const tell: ListTeller = { list: (key, values) => tItems(key, values), says: (key, values) => tList(key, values) };
    const chips = data ? listChips(tell, data) : [];
    return (
        <section aria-label={tList('label')} className="flex flex-col gap-compact rounded-md border border-border-subtle p-3 text-sm text-content-default" data-testid="pm-answer-list">
            <p className={data ? 'wrap-anywhere text-content-emphasis' : 'text-content-muted'} aria-live="polite">
                {data ? listSentence(tell, data) : error ? tList('failed') : tList('loading')}
            </p>
            {chips.length > 0 && (
                <ul aria-label={tList('filters')} className="flex flex-wrap gap-tight">
                    {chips.map((chip) => (
                        <li key={chip.key} className="flex min-w-0 max-w-full">
                            <FilterChip icon={chip.key === 'q' ? Search : filterIcon(chip)} label={chip.label} value={chip.value} />
                        </li>
                    ))}
                </ul>
            )}
            {data && <p className="text-xs text-content-muted">{tList('count', { count: data.count })}</p>}
            {shown.leftOut.length > 0 && (
                <div data-testid="pm-answer-list-left-out">
                    <p>{tList('leftOut')}</p>
                    <ul className="list-disc ps-5">
                        {shown.leftOut.map((part) => (
                            <li key={part} className="wrap-anywhere">
                                {part}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {shown.notes.filter(isListNote).map((note) => (
                <p key={note} className="text-xs text-content-muted">
                    {tList(`notes.${note}`)}
                </p>
            ))}
            <p className="flex flex-wrap gap-tight">
                <AnswerPageLink href={tenantHref(shown.path)} className={LINK}>
                    {tList('open')}
                </AnswerPageLink>
                {data?.maySave && (
                    <AnswerPageLink href={tenantHref(savingAddress(shown.path))} className={LINK}>
                        {tList('save')}
                    </AnswerPageLink>
                )}
            </p>
        </section>
    );
}
