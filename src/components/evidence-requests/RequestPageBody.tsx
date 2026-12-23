'use client';

/**
 * ONE EVIDENCE REQUEST'S PAGE BODY (Infleqt Audit 4Ub, #6445; owner decisions
 * 105-108), shared by the auditor's request page and a client user's.
 *
 *   ┌ facts ───────┐ ┌ notice (returned / submitted) ─────────────┐
 *   │ Audit        │ │ ▾ Description                              │
 *   │ Request      │ │ [Documents] [Discussion] [History]         │
 *   │ Due          │ │ the chosen tab                             │
 *   │ Asked by     │ │                                            │
 *   │ Asked of     │ │                                            │
 *   └──────────────┘ └────────────────────────────────────────────┘
 *
 * On a phone the facts stack above, and tabs that do not fit scroll sideways
 * under a cue. The page header (status, title, the next
 * step) stays the page's own, through `EntityDetailLayout`. A tab can be named
 * in the address (`?tab=discussion`), so a link to a comment can open the
 * discussion; the page keeps the choice in state from there on.
 *
 * Presentation only: every fact, tab and count comes from the page.
 */
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronDown } from 'lucide-react';

import { ScrollCueStrip } from '@/components/ui/scroll-cue-strip';
import { TabSelect } from '@/components/ui/tab-select';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { cn } from '@inflect/ui/lib/cn';
import type { RequestHistoryEntry } from '@/lib/audit-evidence-requests/history';

export type RequestTabKey = 'documents' | 'discussion' | 'history' | 'related';

export const REQUEST_TAB_KEYS: readonly RequestTabKey[] = ['documents', 'discussion', 'history', 'related'];

export interface RequestFact {
    key: string;
    label: string;
    value: ReactNode;
}

export interface RequestTab {
    key: RequestTabKey;
    label: string;
    /** Shown beside the label when known. */
    count?: number;
    content: ReactNode;
}

/** The tab the address names, or the first. Exported for tests. */
export function initialRequestTab(param: string | null, tabs: readonly { key: RequestTabKey }[]): RequestTabKey {
    const named = tabs.find((t) => t.key === param);
    return named ? named.key : (tabs[0]?.key ?? 'documents');
}

export function RequestPageBody({
    idPrefix,
    facts,
    factsFooter,
    notice,
    description,
    besideDescription,
    tabs,
    tab,
    onTabChange,
}: {
    /** `evidence-request` or `client-request`: every id below starts with it. */
    idPrefix: string;
    facts: RequestFact[];
    /** Under the facts: an action that belongs to them (adding colleagues). */
    factsFooter?: ReactNode;
    /** Above the description: why it came back, or that it is with the auditor. */
    notice?: ReactNode;
    description: string | null;
    /** Beside the description on a wide screen, under it otherwise: the firm's notes (4Ue). */
    besideDescription?: ReactNode;
    tabs: RequestTab[];
    /** The chosen tab, for a page that opens one itself; absent, the choice stays here. */
    tab?: RequestTabKey;
    onTabChange?: (tab: RequestTabKey) => void;
}) {
    const t = useTranslations('requestPage');
    const params = useSearchParams();
    const [chosen, setChosen] = useState<RequestTabKey>(() => initialRequestTab(params?.get('tab') ?? null, tabs));
    const active = tab ?? chosen;
    const setActive = (next: RequestTabKey) => {
        setChosen(next);
        onTabChange?.(next);
    };
    const [descriptionOpen, setDescriptionOpen] = useState(true);
    const current = tabs.find((candidate) => candidate.key === active) ?? tabs[0];

    return (
        <div className="grid grid-cols-1 gap-section md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]" data-testid={`${idPrefix}-detail`}>
            <aside className="min-w-0 space-y-default" aria-labelledby={`${idPrefix}-facts-heading`}>
                <Heading level={3} as="h2" id={`${idPrefix}-facts-heading`}>
                    {t('facts')}
                </Heading>
                <dl className="space-y-default text-sm" id={`${idPrefix}-facts`}>
                    {facts.map((f) => (
                        <div key={f.key} className="space-y-tight">
                            <dt className="text-xs font-medium uppercase tracking-wide text-content-subtle">{f.label}</dt>
                            {/* `-fact-`: a fact's own control is often named for it (its people, its tags). */}
                            <dd className="text-content-default wrap-anywhere" id={`${idPrefix}-fact-${f.key}`}>
                                {f.value}
                            </dd>
                        </div>
                    ))}
                </dl>
                {factsFooter}
            </aside>

            <div className="min-w-0 space-y-section">
                {notice}
                <div className={cn(besideDescription && 'grid grid-cols-1 gap-section xl:grid-cols-2')}>
                    <section aria-labelledby={`${idPrefix}-description-heading`} className="space-y-compact">
                        <Heading level={3} as="h2" id={`${idPrefix}-description-heading`}>
                            <button
                                type="button"
                                aria-expanded={descriptionOpen}
                                aria-controls={`${idPrefix}-description`}
                                onClick={() => setDescriptionOpen((v) => !v)}
                                className="flex min-h-6 items-center gap-compact rounded-sm text-left pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <ChevronDown
                                    aria-hidden
                                    className={cn('size-4 shrink-0 text-content-muted transition-transform', !descriptionOpen && '-rotate-90')}
                                />
                                {t('description')}
                            </button>
                        </Heading>
                        {descriptionOpen && (
                            <p className="whitespace-pre-wrap text-sm text-content-default wrap-anywhere" id={`${idPrefix}-description`}>
                                {description || t('noDescription')}
                            </p>
                        )}
                    </section>
                    {besideDescription}
                </div>

                <div className="space-y-default">
                    {/* The scroller is only that: the tablist inside keeps its role and its arrow keys. */}
                    {/* `p-1` is the room the tab's focus ring needs inside a scroller; the margins put the tabs back in line. */}
                    <ScrollCueStrip role="presentation" activeKey={active} listClassName="p-1" className="-mx-1 -mt-1">
                        <TabSelect<RequestTabKey>
                            ariaLabel={t('tabsAria')}
                            className="shrink-0 whitespace-nowrap"
                            idPrefix={`${idPrefix}-tab-`}
                            selected={active}
                            onSelect={setActive}
                            options={tabs.map((option) => ({
                                id: option.key,
                                label: option.label,
                                badge:
                                    option.count !== undefined ? (
                                        <span className="ml-tight rounded-full bg-bg-muted px-tight text-xs tabular-nums text-content-muted">
                                            {option.count}
                                        </span>
                                    ) : undefined,
                            }))}
                        />
                    </ScrollCueStrip>
                    <div role="tabpanel" aria-labelledby={`${idPrefix}-tab-${current?.key}`} id={`${idPrefix}-panel`}>
                        {current?.content}
                    </div>
                </div>
            </div>
        </div>
    );
}

/**
 * The History tab: each step with who took it and when, oldest first, and a
 * return's reason under it.
 */
export function RequestHistoryList({
    idPrefix,
    entries,
    nameOf,
}: {
    idPrefix: string;
    entries: RequestHistoryEntry[];
    /** The person's name, or null when the row names nobody. */
    nameOf: (userId: string | null) => string | null;
}) {
    const t = useTranslations('requestPage');
    if (entries.length === 0) {
        return (
            <p className="text-sm text-content-muted" id={`${idPrefix}-history-empty`}>
                {t('historyEmpty')}
            </p>
        );
    }
    return (
        <ol className="space-y-default border-l border-border-subtle pl-default" id={`${idPrefix}-timeline`}>
            {entries.map((e, i) => {
                const name = nameOf(e.byUserId);
                return (
                    <li key={`${e.step}-${e.at}-${i}`} className="text-sm" data-testid={`${idPrefix}-event`} data-step={e.step}>
                        <span className="text-content-default">
                            {name ? t(`stepBy.${e.step}`, { name }) : t(`step.${e.step}`)}
                        </span>
                        <span className="text-content-muted"> · {formatDateTime(e.at)}</span>
                        {e.note && (
                            <p className="whitespace-pre-wrap text-content-muted wrap-anywhere">
                                {t('returnReason')}: {e.note}
                            </p>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}
