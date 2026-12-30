'use client';

/**
 * Keys and links made by people who are no members any more, and that still
 * work (owner decision 2026-12-29, 5): on the Members page and the API keys
 * page, above everything else while there are any, and absent when there are
 * none. An administrator stops each one here through its own revoke act, or on
 * the page that owns it.
 */
import { useState } from 'react';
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
import type { LeaverAccessKind, LeftBehind, LeftBehindItem } from '@/lib/leaver-access/kinds';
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
    SCIM_TOKEN: ({ id }) => ({ path: '/admin/scim', method: 'DELETE', body: { tokenId: id } }),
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

export function LeftBehindAccess({ onRevoked }: { onRevoked?: () => void }) {
    const t = useTranslations('leaverAccess');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const { admin } = usePermissions();
    const { data, error, mutate } = useTenantSWR<LeftBehind>(admin.members ? '/admin/members/left-access' : null);
    const [all, setAll] = useState(false);
    const [asking, setAsking] = useState<LeftBehindItem | null>(null);
    const [failure, setFailure] = useState<string | null>(null);

    // A page around this must not fall with it: an answer it cannot read is said, like none.
    if (data ? !Array.isArray(data.items) : error) {
        return (
            <InlineNotice variant="warning" data-testid="left-behind-unread">
                <span>{t('left.unread')}</span>{' '}
                <Button variant="secondary" size="xs" onClick={() => void mutate()}>{t('retry')}</Button>
            </InlineNotice>
        );
    }
    if (!data || data.items.length === 0) return null;

    const titleOf = (item: LeftBehindItem) => (item.name ? t('left.titled', { kind: t(`kind.${item.kind}`), name: item.name }) : t(`kind.${item.kind}`));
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
    const shown = all ? data.items : data.items.slice(0, FIRST);

    return (
        <section className={cardVariants({ density: 'compact', className: 'space-y-default' })} aria-labelledby="left-behind-heading" data-testid="left-behind">
            <div>
                <Heading level={2} id="left-behind-heading">{t('left.heading')}</Heading>
                <p className="text-sm text-content-muted">{t('left.body')}</p>
            </div>
            {failure && <InlineNotice variant="error" onDismiss={() => setFailure(null)}>{failure}</InlineNotice>}
            <ul className="divide-y divide-border-subtle">
                {shown.map((item) => {
                    const page = PAGE[item.kind];
                    return (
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
                            {item.canStop && REVOKE[item.kind] ? (
                                <Button variant="secondary" size="sm" onClick={() => setAsking(item)} aria-label={t('left.revokeWhat', { what: titleOf(item) })}>
                                    {t('left.revoke')}
                                </Button>
                            ) : page ? (
                                <Link href={tenantHref(page)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} aria-label={t('left.openWhat', { what: titleOf(item) })}>
                                    {t('left.open')}
                                </Link>
                            ) : null}
                        </li>
                    );
                })}
            </ul>
            {data.items.length > FIRST && !all && (
                <Button variant="ghost" size="sm" onClick={() => setAll(true)} data-testid="left-behind-all">
                    {t('left.showAll', { count: data.items.length })}
                </Button>
            )}
            {data.truncated && all && <p className="text-xs text-content-muted">{t('left.truncated', { count: data.items.length })}</p>}
            <ConfirmDialog
                showModal={asking !== null}
                setShowModal={(open) => {
                    if (!open) setAsking(null);
                }}
                tone="danger"
                title={asking ? t('left.confirmTitle', { what: titleOf(asking) }) : ''}
                description={t('left.confirmBody')}
                confirmLabel={t('left.revoke')}
                onConfirm={async () => {
                    if (asking) await revoke(asking);
                }}
            />
        </section>
    );
}
