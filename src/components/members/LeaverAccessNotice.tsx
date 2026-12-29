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
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { apiGet } from '@/lib/api-client';
import type { LeaverAccessGroup, LeaverAccessPreview } from '@/lib/leaver-access/kinds';
import { mergePreviews } from '@/lib/leaver-access/preview';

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
        Promise.all(asked.split(' ').slice(1).map((url) => apiGet<LeaverAccessPreview>(url, undefined, { signal: controller.signal })))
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
    const { people, stops, staying } = answer.preview;
    if (people === 0) return null;
    if (stops.length === 0 && staying.length === 0) {
        return <p className="text-sm text-content-muted" data-testid="leaver-access-none">{t('none')}</p>;
    }
    return (
        <div className="space-y-compact text-sm text-content-default" data-testid="leaver-access">
            {stops.length > 0 && <Groups heading={t('stops')} groups={stops} id="stops" />}
            {staying.length > 0 && <Groups heading={t('staying')} groups={staying} id="staying" />}
        </div>
    );
}

function Groups({ heading, groups, id }: { heading: string; groups: readonly LeaverAccessGroup[]; id: string }) {
    const t = useTranslations('leaverAccess');
    return (
        <div data-testid={`leaver-access-${id}`}>
            <p className="text-content-emphasis">{heading}</p>
            <ul className="list-disc pl-5">
                {groups.map(({ kind, count, names }) => {
                    const what = t(`count.${kind}`, { count });
                    const list = names.join(', ');
                    const more = count - names.length;
                    return (
                        <li key={kind} className="wrap-anywhere">
                            {names.length === 0 ? what : more > 0 ? t('namedAndMore', { what, names: list, more }) : t('named', { what, names: list })}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
