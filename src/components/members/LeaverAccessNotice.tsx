'use client';

/**
 * What stops, and what goes on, when somebody leaves (owner decisions,
 * 2026-12-29). Shown inside every dialog that ends a membership, from the
 * server's own reading of what the act will stop.
 *
 * It never says less than it knows: while it reads, and when it cannot, it says
 * so and not "nothing". `onChecking` lets the dialog hold its button until the
 * answer is on screen; when the reading failed the button works, because the
 * act stops the same things either way.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { apiGet } from '@/lib/api-client';
import type { LeaverAccessGroup, LeaverAccessItem, LeaverAccessPreview } from '@/lib/leaver-access/kinds';
import { mergePreviews } from '@/lib/leaver-access/preview';
import { formatDate } from '@inflect/ui/lib/format-date';

interface Props {
    /** Where to read it: one address, or several parts of a large selection. */
    urls: readonly string[];
    onChecking?: (checking: boolean) => void;
}

export function LeaverAccessNotice({ urls, onChecking }: Props) {
    const t = useTranslations('leaverAccess');
    const [attempt, setAttempt] = useState(0);
    const asked = `${attempt} ${urls.join(' ')}`;
    const [answer, setAnswer] = useState<{ asked: string; preview: LeaverAccessPreview | null } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        onChecking?.(true);
        void Promise.all(asked.split(' ').slice(1).map((url) => apiGet<LeaverAccessPreview>(url, undefined, { signal: controller.signal })))
            .then((parts) => mergePreviews(parts))
            .catch(() => null)
            .then((preview) => {
                if (controller.signal.aborted) return;
                setAnswer({ asked, preview });
                onChecking?.(false);
            });
        return () => {
            controller.abort();
            onChecking?.(false);
        };
    }, [asked, onChecking]);

    if (answer?.asked !== asked) {
        return <p className="text-sm text-content-muted" role="status" data-testid="leaver-access-checking">{t('checking')}</p>;
    }
    if (!answer.preview) {
        return (
            <div className="space-y-tight" role="alert" data-testid="leaver-access-unread">
                <p className="text-sm text-content-warning">{t('unread')}</p>
                <Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>{t('retry')}</Button>
            </div>
        );
    }
    const { people, skipped, stops, staying } = answer.preview;
    if (people === 0 && skipped === 0 && stops.length === 0) return null;
    return (
        <div className="space-y-compact text-sm text-content-default" data-testid="leaver-access">
            {skipped > 0 && <p data-testid="leaver-access-skipped">{t('skipped', { count: skipped })}</p>}
            {people > 0 && stops.length + staying.length === 0 && (
                <p className="text-content-muted" data-testid="leaver-access-none">{t('none')}</p>
            )}
            {stops.length > 0 && (
                <Groups groups={stops} id="stops">
                    {t('stops')} {stops.some((g) => g.kind === 'API_KEY') && t('stopsKey')}
                </Groups>
            )}
            {staying.length > 0 && (
                <Groups groups={staying} id="staying">
                    {t(staying.some((g) => g.items.some((i) => i.workspace)) ? 'stayingInEach' : 'staying')}
                </Groups>
            )}
        </div>
    );
}

/** Shown before "Show all": a dialog is read, not scrolled. */
const FIRST = 5;

function Groups({ children, groups, id }: { children: ReactNode; groups: readonly LeaverAccessGroup[]; id: string }) {
    return (
        <div data-testid={`leaver-access-${id}`}>
            <p className="text-content-emphasis">{children}</p>
            <ul className="list-disc pl-5">
                {groups.map((group) => <Group key={group.kind} {...group} />)}
            </ul>
        </div>
    );
}

function Group({ kind, count, items }: LeaverAccessGroup) {
    const t = useTranslations('leaverAccess');
    const [all, setAll] = useState(false);
    const lines = useMemo(() => {
        const textOf = ({ name, hint, workspace, lastUsedAt, makerUnknown }: LeaverAccessItem) =>
            [
                name && (hint ? `${name} (${hint}…)` : name),
                workspace,
                lastUsedAt ? t('lastUsed', { date: formatDate(lastUsedAt) }) : kind === 'API_KEY' && t('neverUsed'),
                makerUnknown && t('makerUnknown'),
            ].filter(Boolean).join(' · ');
        // Two that read alike, as several of one workspace that are only counted do, are one line.
        const times = new Map<string, number>();
        for (const item of items) times.set(textOf(item), (times.get(textOf(item)) ?? 0) + 1);
        return [...times].map(([text, n]) => ({ text: n > 1 ? `${text} × ${n}` : text, n }));
    }, [items, kind, t]);
    const shown = all ? lines : lines.slice(0, FIRST);
    const rest = count - shown.reduce((sum, line) => sum + line.n, 0);
    return (
        <li className="wrap-anywhere">
            {t(`count.${kind}`, { count })}
            {lines.length > 0 && (
                <ul className="space-y-tight text-content-muted">
                    {shown.map(({ text }) => <li key={text}>{text}</li>)}
                    {lines.length > shown.length ? (
                        <li>
                            <Button variant="ghost" size="xs" onClick={() => setAll(true)} aria-label={t('showMoreOf', { what: t(`count.${kind}`, { count }) })}>
                                {t('andMore', { count: rest })}
                            </Button>
                        </li>
                    ) : rest > 0 && <li>{t('andMore', { count: rest })}</li>}
                </ul>
            )}
        </li>
    );
}
