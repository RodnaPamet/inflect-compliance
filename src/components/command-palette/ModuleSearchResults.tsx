'use client';

/**
 * The command palette's results from the modules the workspace holds
 * (Islestone module A11c; Islestone's palette, sub-phases 2.7b and 2.7f, same
 * licensor): one group per module and kind, each row with where it matched and
 * a line of the matched text, a note when only the most recent texts were
 * searched, and, when a module holds more, a last row to its own search page or a
 * line asking for more letters. Each module answers its own route, which gates and filters; this
 * asks and draws.
 *
 * Loaded with `next/dynamic` on the first search in a workspace that holds a
 * module with a provider, so a page of any other workspace never carries it.
 * The query is debounced and its request aborted on every keystroke, as the
 * palette's own search does.
 */
import { Command } from 'cmdk';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_SEARCH_PROVIDERS, moduleSearchPath, type ModuleSearchAnswer, type ModuleSearchHit } from '@/lib/search/module-search';

import { __SEARCH_TUNING__ } from './use-entity-search';

/** A hit found in a text, not in its title or key: the row says where. */
const TEXT_SOURCES: ReadonlySet<string> = new Set(['description', 'comment', 'body', 'attachment']);

export interface ModuleSearchStatus {
    loading: boolean;
    failed: boolean;
    /** The query that was answered, as `EntitySearchState.answeredFor`. */
    answeredFor: string | null;
}

interface ModuleSearchResultsProps {
    tenantSlug: string;
    /** The trimmed query, at least the palette's minimum. */
    query: string;
    modules: readonly GrantedModuleId[];
    onSelect: (href: string) => void;
    /** Told when a search starts and ends, so the palette's empty line never claims "no results" early. */
    onStatus: (status: ModuleSearchStatus) => void;
}

type Answered = Array<{ module: GrantedModuleId; answer: ModuleSearchAnswer }>;

async function ask(tenantSlug: string, provider: string, query: string, signal: AbortSignal): Promise<ModuleSearchAnswer> {
    const res = await fetch(`/api/t/${encodeURIComponent(tenantSlug)}/${moduleSearchPath(provider)}?q=${encodeURIComponent(query)}`, { signal, credentials: 'same-origin' });
    // A person without the provider's key is refused by its route: they are shown nothing from it, not a failure.
    if (res.status === 403 || res.status === 404) return { hits: [], meta: {} };
    if (!res.ok) throw new Error(`module search answered ${res.status}`);
    return (await res.json()) as ModuleSearchAnswer;
}

/** One module's answers as one: the hits in the providers' order, each record once, and the note when any of them asks for it. */
function together(answers: readonly ModuleSearchAnswer[]): ModuleSearchAnswer {
    const found = new Map<string, ModuleSearchHit>();
    for (const hit of answers.flatMap((a) => a.hits)) if (!found.has(`${hit.type}:${hit.id}`)) found.set(`${hit.type}:${hit.id}`, hit);
    return { hits: [...found.values()], meta: { contentMatchesBounded: answers.some((a) => a.meta.contentMatchesBounded && a.hits.length > 0), moreHref: answers.find((a) => a.meta.moreHref)?.meta.moreHref, cut: answers.some((a) => a.meta.cut) } };
}

/** The hits of one answer by kind, in the order each kind first appears (the API ranks). */
function byKind(hits: readonly ModuleSearchHit[]): Array<[string, ModuleSearchHit[]]> {
    const groups = new Map<string, ModuleSearchHit[]>();
    for (const hit of hits) groups.set(hit.type, [...(groups.get(hit.type) ?? []), hit]);
    return [...groups];
}

export default function ModuleSearchResults({ tenantSlug, query, modules, onSelect, onStatus }: ModuleSearchResultsProps) {
    const t = useTranslations('commandPalette');
    const [answered, setAnswered] = useState<Answered | null>(null);
    const asked = modules.join(',');

    useEffect(() => {
        const controller = new AbortController();
        onStatus({ loading: true, failed: false, answeredFor: null });
        const timer = setTimeout(async () => {
            const held = asked.split(',') as GrantedModuleId[];
            const asks = held.flatMap((module) => (MODULE_SEARCH_PROVIDERS[module] ?? []).map((provider) => ({ module, provider })));
            const results = await Promise.allSettled(asks.map(({ provider }) => ask(tenantSlug, provider, query, controller.signal)));
            if (controller.signal.aborted) return;
            const answers = results.flatMap((r, i) => (r.status === 'fulfilled' ? [{ module: asks[i]!.module, answer: r.value }] : []));
            setAnswered(held.map((module) => ({ module, answer: together(answers.filter((a) => a.module === module).map((a) => a.answer)) })));
            onStatus({ loading: false, failed: results.some((r) => r.status === 'rejected'), answeredFor: query });
        }, __SEARCH_TUNING__.DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [asked, onStatus, query, tenantSlug]);

    // Unmounting (the query was cleared) leaves nothing pending.
    useEffect(() => () => onStatus({ loading: false, failed: false, answeredFor: null }), [onStatus]);

    if (!answered) return null;
    return (
        <>
            {answered.map(({ module, answer }) => (
                <div key={module} data-testid={`command-palette-module-${module}`}>
                    {byKind(answer.hits).map(([kind, hits]) => (
                        <Command.Group
                            key={kind}
                            heading={t(`moduleKinds.${module}.${kind}`)}
                            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-content-subtle"
                        >
                            {hits.map((hit) => (
                                <Command.Item
                                    key={hit.id}
                                    value={`${module}:${kind}:${hit.id}`}
                                    onSelect={() => onSelect(hit.href)}
                                    className="flex cursor-pointer items-start gap-compact rounded-md px-2 py-2 text-sm text-content-default data-[selected=true]:bg-bg-muted data-[selected=true]:text-content-emphasis"
                                    data-testid={`command-palette-result-${module}-${kind}`}
                                    data-href={hit.href}
                                >
                                    <span className="min-w-0 flex-1 break-words">
                                        {hit.title || t('noName')}
                                        {TEXT_SOURCES.has(hit.matchedIn) && (
                                            <span className="block text-xs text-content-muted">
                                                {t(`matchedIn.${hit.matchedIn}`)}
                                                {hit.snippet ? `: ${hit.snippet}` : ''}
                                            </span>
                                        )}
                                    </span>
                                    {hit.subtitle && <span className="shrink-0 text-xs text-content-muted">{hit.subtitle}</span>}
                                </Command.Item>
                            ))}
                        </Command.Group>
                    ))}
                    {answer.meta.moreHref && (
                        <Command.Item
                            value={`${module}:more`}
                            onSelect={() => onSelect(answer.meta.moreHref!)}
                            className="cursor-pointer rounded-md px-2 py-2 text-sm text-content-muted data-[selected=true]:bg-bg-muted data-[selected=true]:text-content-emphasis"
                            data-testid={`command-palette-more-${module}`}
                            data-href={answer.meta.moreHref}
                        >
                            {t(`moreIn.${module}`)}
                        </Command.Item>
                    )}
                    {answer.meta.cut && (
                        <p role="note" className="px-2 py-1.5 text-xs text-content-muted">
                            {t('firstMatches')}
                        </p>
                    )}
                    {answer.meta.contentMatchesBounded && (
                        <p role="note" className="px-2 py-1.5 text-xs text-content-muted">
                            {t('recentMatches')}
                        </p>
                    )}
                </div>
            ))}
        </>
    );
}
