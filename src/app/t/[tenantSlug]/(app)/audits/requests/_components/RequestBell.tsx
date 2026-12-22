'use client';

/**
 * A person's own bell for one evidence request (Infleqt Audit 4Uk; owner
 * decisions 143-147). Three choices: the usual rules (no choice made), every
 * step and comment of this request, or nothing from it. The server keeps the
 * choice; this control reads it and sets it, and shows nothing until it knows.
 * The audit edition's only (decision 168): the page mounts it nowhere else.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, BellOff, BellRing, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover } from '@/components/ui/popover';
import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { EVIDENCE_REQUESTS_ENDPOINT, refusalMessage } from './request-types';

export type RequestBellState = 'DEFAULT' | 'ON' | 'OFF';

export interface RequestBellView {
    state: RequestBellState;
    onRequest: boolean;
}

const ICON = { DEFAULT: <Bell />, ON: <BellRing />, OFF: <BellOff /> } as const;
const ORDER: readonly RequestBellState[] = ['ON', 'DEFAULT', 'OFF'];

export function RequestBell({ requestId }: { requestId: string }) {
    const t = useTranslations('audits.evidenceRequests.bell');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const path = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/bell`;
    const { data, mutate } = useTenantSWR<RequestBellView>(path);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    if (!data) return null;

    async function choose(state: RequestBellState) {
        setOpen(false);
        if (!data || state === data.state) return;
        setBusy(true);
        try {
            const res = await fetch(apiUrl(path), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ state }),
            });
            if (!res.ok) {
                toast.error(await refusalMessage(res, t('failed')));
                return;
            }
            await mutate((await res.json()) as RequestBellView, { revalidate: false });
            toast.success(t(`saved.${state}`));
        } finally {
            setBusy(false);
        }
    }

    const defaultHint = data.onRequest ? t('hint.DEFAULT_ON_REQUEST') : t('hint.DEFAULT_OFF_REQUEST');

    return (
        <Popover
            openPopover={open}
            setOpenPopover={setOpen}
            align="end"
            contentLabel={t('menuLabel')}
            content={
                <Popover.Menu data-testid="evidence-request-bell-menu">
                    {ORDER.map((state) => (
                        <Popover.Item
                            key={state}
                            id={`evidence-request-bell-${state.toLowerCase()}`}
                            icon={ICON[state]}
                            selected={data.state === state}
                            right={data.state === state ? <Check aria-hidden /> : undefined}
                            onClick={() => void choose(state)}
                        >
                            <span className="block">{t(`option.${state}`)}</span>
                            <span className="block text-xs text-content-muted">
                                {state === 'DEFAULT' ? defaultHint : t(`hint.${state}`)}
                            </span>
                        </Popover.Item>
                    ))}
                </Popover.Menu>
            }
        >
            <Button
                variant="secondary"
                icon={ICON[data.state]}
                disabled={busy}
                aria-label={t('buttonLabel', { state: t(`state.${data.state}`) })}
                // A phone's header holds the next step too: the bell alone there, named by its label.
                textWrapperClassName="max-md:hidden"
                className="pointer-coarse:min-w-11"
                id="evidence-request-bell"
            >
                {t(`state.${data.state}`)}
            </Button>
        </Popover>
    );
}
