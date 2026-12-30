'use client';

/**
 * Keys and links made by people who are no members any more, and that still
 * work (owner decision 2026-12-29, 5): on the Members page, and on the API keys
 * page for the keys alone; absent when there are none. An administrator stops
 * each one here through its own revoke act, or on the page that owns it.
 *
 * Two things are not asked for: a directory sync token is replaced on its own
 * page, never revoked from here, because the whole company's sync ends with it;
 * and what is meant to go on without its maker is folded, so that this empties
 * once the rest is dealt with.
 */
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { cardVariants } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { USUALLY_KEPT, type LeaverAccessKind, type LeftBehind, type LeftBehindItem } from '@/lib/leaver-access/kinds';
import { usePermissions, useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';

/** Shown before "Show all": the page's own content stays in reach. */
const FIRST = 3;

type Revoke = (item: LeftBehindItem) => { path: string; method: 'DELETE' | 'POST'; body?: Record<string, string> };

/** Each kind's existing revoke act. */
const REVOKE: Partial<Record<LeaverAccessKind, Revoke>> = {
    API_KEY: ({ id }) => ({ path: `/admin/api-keys/${id}`, method: 'DELETE' }),
    AUDIT_PACK_LINK: ({ id, parentId }) => ({ path: `/audits/packs/${parentId}?action=revoke-share`, method: 'POST', body: { shareId: id } }),
    INVITATION: ({ id }) => ({ path: `/admin/invites/${id}`, method: 'DELETE' }),
    DEVICE_TOKEN: ({ id }) => ({ path: `/admin/device-tokens/${id}`, method: 'DELETE' }),
    SUPPLIER_LINK: ({ id }) => ({ path: `/vendor-assessment-reviews/${id}/revoke`, method: 'POST' }),
    HOST_CONSUMER: ({ id }) => ({ path: `/admin/a2a/host-consumers/${id}?action=revoke`, method: 'POST' }),
};

/** Where the rest are stopped. */
const PAGE: Partial<Record<LeaverAccessKind, string>> = {
    PUBLIC_LINK: '/admin/pm/public-links',
    IMPORT_SOURCE: '/admin/pm/import',
    PEER_CREDENTIAL: '/agents/peers',
    SCANNER_KEY: '/agents/reports?tab=harness',
    PROBER_KEY: '/agents/reports?tab=probes',
    APPROVER_KEY: '/agents/reports?tab=probes',
};

export function LeftBehindAccess({ only, onRevoked }: { only?: LeaverAccessKind; onRevoked?: () => void }) {
    const t = useTranslations('leaverAccess');
    const apiUrl = useTenantApiUrl();
    const { admin } = usePermissions();
    const { data, error, mutate } = useTenantSWR<LeftBehind>(admin.members ? '/admin/members/left-access' : null);
    const [showKept, setShowKept] = useState(false);
    const [asking, setAsking] = useState<LeftBehindItem | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const titleOf = useTitleOf();

    // A page around this must not fall with it: an answer it cannot read is said, like none.
    if (data ? !Array.isArray(data.items) : error) {
        return (
            <InlineNotice variant="warning" data-testid="left-behind-unread">
                <span>{t('left.unread')}</span>{' '}
                <Button variant="secondary" size="xs" onClick={() => void mutate()}>{t('retry')}</Button>
            </InlineNotice>
        );
    }
    const items = (data?.items ?? []).filter((item) => !only || item.kind === only);
    if (items.length === 0) return null;
    const open = items.filter((item) => !USUALLY_KEPT.has(item.kind));
    const kept = items.filter((item) => USUALLY_KEPT.has(item.kind));

    const revoke = async (item: LeftBehindItem) => {
        setFailure(null);
        const act = REVOKE[item.kind]!(item);
        try {
            const res = await fetch(apiUrl(act.path), {
                method: act.method,
                headers: { 'Content-Type': 'application/json' },
                body: act.method === 'POST' || act.body ? JSON.stringify(act.body ?? {}) : undefined,
            });
            if (!res.ok) setFailure(apiErrorMessage(await res.json().catch(() => null), t('left.failed')));
            else onRevoked?.();
        } catch {
            setFailure(t('left.failed'));
        }
        await mutate();
    };

    return (
        <section className={cardVariants({ density: 'compact', className: 'space-y-default' })} aria-labelledby="left-behind-heading" data-testid="left-behind">
            <div>
                <Heading level={2} id="left-behind-heading">{t('left.heading')}</Heading>
                {open.length > 0 && <p className="text-sm text-content-muted">{t('left.body')}</p>}
            </div>
            {failure && <InlineNotice variant="error" onDismiss={() => setFailure(null)}>{failure}</InlineNotice>}
            {open.length > 0 && <Items items={open} onAsk={setAsking} />}
            {kept.length > 0 && (
                <div className="space-y-tight">
                    <Button variant="ghost" size="sm" aria-expanded={showKept} onClick={() => setShowKept((v) => !v)} data-testid="left-behind-kept">
                        {t('left.kept', { count: kept.length })}
                    </Button>
                    {showKept && (
                        <>
                            <p className="text-sm text-content-muted">{t('left.keptBody')}</p>
                            <Items items={kept} onAsk={setAsking} />
                        </>
                    )}
                </div>
            )}
            {data?.truncated && <p className="text-xs text-content-muted">{t('left.truncated', { count: data.items.length })}</p>}
            <ConfirmDialog
                showModal={asking !== null}
                setShowModal={(shown) => {
                    if (!shown) setAsking(null);
                }}
                tone="danger"
                title={asking ? t('left.confirmTitle', { what: titleOf(asking) }) : ''}
                description={t(asking?.kind === 'DEVICE_TOKEN' ? 'left.confirmDevices' : 'left.confirmBody')}
                confirmLabel={t('left.revoke')}
                onConfirm={async () => {
                    if (asking) await revoke(asking);
                }}
            />
        </section>
    );
}

function useTitleOf(): (item: LeftBehindItem) => string {
    const t = useTranslations('leaverAccess');
    return ({ kind, name, hint }) => (name ? t('left.titled', { kind: t(`kind.${kind}`), name: hint ? `${name} (${hint}…)` : name }) : t(`kind.${kind}`));
}

/** The first few, and the rest when asked. */
function Items({ items, onAsk }: { items: readonly LeftBehindItem[]; onAsk: (item: LeftBehindItem) => void }) {
    const t = useTranslations('leaverAccess');
    const tenantHref = useTenantHref();
    const titleOf = useTitleOf();
    const [all, setAll] = useState(false);

    const linkTo = (page: string, label: ReactNode, name: string) => (
        <Link href={tenantHref(page)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} aria-label={name}>
            {label}
        </Link>
    );
    const actOn = (item: LeftBehindItem) => {
        const what = titleOf(item);
        const page = PAGE[item.kind];
        if (page) return linkTo(page, t('left.open'), t('left.openWhat', { what }));
        if (!item.canStop) return null;
        if (item.kind === 'SCIM_TOKEN') return linkTo('/admin/scim', t('left.replace'), t('left.replaceWhat', { what }));
        return (
            <Button variant="secondary" size="sm" onClick={() => onAsk(item)} aria-label={t('left.revokeWhat', { what })}>
                {t('left.revoke')}
            </Button>
        );
    };
    return (
        <>
            <ul className="divide-y divide-border-subtle">
                {(all ? items : items.slice(0, FIRST)).map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-tight py-2" data-testid={`left-behind-${item.id}`}>
                        <div className="min-w-48 flex-1">
                            <p className="text-sm text-content-emphasis wrap-anywhere">{titleOf(item)}</p>
                            <p className="text-xs text-content-muted wrap-anywhere">
                                {t(item.lastUsedAt ? 'left.madeAndUsed' : 'left.made', {
                                    name: item.madeBy.name ?? t('left.somebody'),
                                    date: formatDate(item.createdAt),
                                    used: item.lastUsedAt ? formatDate(item.lastUsedAt) : '',
                                })}
                            </p>
                        </div>
                        {actOn(item)}
                    </li>
                ))}
            </ul>
            {items.length > FIRST && !all && (
                <Button variant="ghost" size="sm" onClick={() => setAll(true)} data-testid="left-behind-all">
                    {t('left.showAll', { count: items.length })}
                </Button>
            )}
        </>
    );
}
