'use client';
/**
 * An auditor's own switch for evidence-request status bells (Infleqt Audit 3c,
 * #6238; owner decision 69). Shown on the notifications page in an audit
 * edition workspace only: the server says whether the switch exists here.
 * Off by default. Comment bells are always on and are not this switch's.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';

interface View {
    available: boolean;
    on: boolean;
}

function isView(b: unknown): b is View {
    return !!b && typeof b === 'object' && typeof (b as View).available === 'boolean' && typeof (b as View).on === 'boolean';
}

export function RequestStatusBellsSwitch({ url }: { url: string }) {
    const t = useTranslations('notifications.requestStatusBells');
    const [view, setView] = useState<View | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let live = true;
        fetch(url)
            .then((r) => (r.ok ? r.json() : null))
            .then((b) => { if (live && isView(b)) setView(b); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [url]);

    if (!view?.available) return null;

    async function flip(on: boolean) {
        setBusy(true);
        setFailed(false);
        try {
            const res = await fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ on }),
            });
            const body: unknown = await res.json().catch(() => null);
            if (!res.ok || !isView(body)) throw new Error(String(res.status));
            setView(body);
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className={cn(cardVariants({ density: 'compact' }), 'space-y-tight')} aria-labelledby="request-status-bells-title">
            <Heading level={3} id="request-status-bells-title">{t('title')}</Heading>
            <div className="flex flex-wrap items-center gap-compact">
                <Switch
                    id="request-status-bells"
                    checked={view.on}
                    disabled={busy}
                    onCheckedChange={(on) => void flip(on)}
                    aria-describedby="request-status-bells-hint"
                />
                <Label htmlFor="request-status-bells" className="min-w-0 text-content-default">
                    {t(view.on ? 'on' : 'off')}
                </Label>
            </div>
            <p id="request-status-bells-hint" className="text-xs text-content-muted">{t('hint')}</p>
            {failed && (
                <InlineNotice variant="error" icon={null}>
                    {t('saveFailed')}
                </InlineNotice>
            )}
        </section>
    );
}
