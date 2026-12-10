'use client';

/**
 * An audit firm's Clients page (Infleqt Audit 1a): the workspaces under the
 * firm, each a client, with the client's financial year end. The compliance
 * health columns of the workspaces table mean nothing to a firm, so it has
 * its own list. Removing a client stays where it is for Inflect: the owner's
 * API, not offered here yet.
 */
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Building2, Plus, Users } from 'lucide-react';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableEmptyState } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { Button, buttonVariants } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useOrgPermissions } from '@/lib/org-context-provider';
import type { FirmClientRow } from '@/app-layer/usecases/org-tenants';

// A client's team (1b) is opened from its row, so the sheet loads on demand.
const ClientTeamSheet = dynamic(() => import('./ClientTeamSheet'), { ssr: false });

interface Props {
    rows: FirmClientRow[];
    truncated: boolean;
    orgSlug: string;
}

export function ClientsTable({ rows, truncated, orgSlug }: Props) {
    const t = useTranslations('org');
    const tYearEnd = useTranslations('financialYearEnd');
    const locale = useLocale();
    const perms = useOrgPermissions();
    const [teamOf, setTeamOf] = useState<FirmClientRow | null>(null);

    const yearEndLabel = useMemo(() => {
        const fmt = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', timeZone: 'UTC' });
        return (row: FirmClientRow) =>
            row.financialYearEnd
                ? fmt.format(new Date(Date.UTC(2001, row.financialYearEnd.month - 1, row.financialYearEnd.day)))
                : tYearEnd('notSet');
    }, [locale, tYearEnd]);

    const columns = useMemo(
        () =>
            createColumns<FirmClientRow>([
                {
                    id: 'name',
                    header: t('clients.colClient'),
                    cell: ({ row }) => (
                        <TableTitleCell>
                            <Link href={`/t/${row.original.slug}/dashboard`} className="hover:underline">
                                {row.original.name}
                            </Link>
                        </TableTitleCell>
                    ),
                },
                {
                    id: 'slug',
                    header: t('clients.colAddress'),
                    cell: ({ row }) => <span className="text-content-muted">/t/{row.original.slug}</span>,
                },
                {
                    id: 'yearEnd',
                    header: tYearEnd('title'),
                    cell: ({ row }) => yearEndLabel(row.original),
                },
                {
                    id: 'createdAt',
                    header: t('clients.colOpened'),
                    cell: ({ row }) => formatDate(row.original.createdAt),
                },
                // A partner or manager puts the firm's staff on a client (1b).
                ...(perms.canManageMembers
                    ? [
                          {
                              id: 'team',
                              header: t('clients.colTeam'),
                              cell: ({ row }: { row: { original: FirmClientRow } }) => (
                                  <Button
                                      variant="secondary"
                                      size="sm"
                                      icon={<Users className="size-4" aria-hidden="true" />}
                                      onClick={(e) => {
                                          e.stopPropagation();
                                          setTeamOf(row.original);
                                      }}
                                      aria-label={t('clients.teamFor', { client: row.original.name })}
                                      data-testid={`org-client-team-${row.original.tenantId}`}
                                  >
                                      {t('clients.team')}
                                  </Button>
                              ),
                          },
                      ]
                    : []),
            ]),
        [t, tYearEnd, yearEndLabel, perms.canManageMembers],
    );

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <div className="flex items-end justify-between gap-default flex-wrap">
                    <div>
                        <Heading level={1}>{t('clients.title')}</Heading>
                        <p className="text-sm text-content-muted mt-1">{t('clients.subtitle', { count: rows.length })}</p>
                    </div>
                    {perms.canCreateTenants && (
                        <Link
                            href={`/org/${orgSlug}/tenants/new`}
                            className={buttonVariants({ variant: 'primary', size: 'sm' })}
                            data-testid="org-clients-new-link"
                        >
                            <Plus className="w-4 h-4" aria-hidden="true" />
                            {t('clients.newClient')}
                        </Link>
                    )}
                </div>
                {truncated && (
                    <InlineNotice variant="info" className="mt-default">
                        {t('clients.truncated', { count: rows.length })}
                    </InlineNotice>
                )}
            </ListPageShell.Header>
            <ListPageShell.Body>
                <DataTable<FirmClientRow>
                    fillBody
                    data={rows}
                    columns={columns}
                    getRowId={(r) => r.tenantId}
                    resourceName={(plural) => (plural ? t('clients.resourceMany') : t('clients.resourceOne'))}
                    emptyState={
                        <TableEmptyState
                            title={t('clients.emptyTitle')}
                            description={t('clients.emptyDesc')}
                            icon={<Building2 className="size-10" />}
                        />
                    }
                    data-testid="org-clients-table"
                />
            </ListPageShell.Body>
            {teamOf && (
                <ClientTeamSheet
                    orgSlug={orgSlug}
                    tenantId={teamOf.tenantId}
                    clientName={teamOf.name}
                    onClose={() => setTeamOf(null)}
                />
            )}
        </ListPageShell>
    );
}
