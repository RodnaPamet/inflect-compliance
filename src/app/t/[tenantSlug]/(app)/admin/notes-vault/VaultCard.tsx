'use client';

/** What the vault holds. */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { formatBytes } from '@/lib/format-bytes';

import { DeleteVault } from './DeleteVault';
import type { VaultView } from './notes-vault-ui';

export function VaultCard({
    view: { search, vault },
    reading,
    slow,
    mayDelete,
    onDeleted,
}: {
    readonly view: VaultView;
    /** Search has not read every note yet. */
    readonly reading: boolean;
    /** The page has stopped asking whether it has. */
    readonly slow: boolean;
    readonly mayDelete: boolean;
    readonly onDeleted: () => Promise<void>;
}) {
    const t = useTranslations('admin');
    const locale = useLocale();
    const [deleting, setDeleting] = useState(false);
    const last = vault?.lastImport ?? null;

    return (
        <Card as="section" className="space-y-default" aria-labelledby="notes-vault-held" data-testid="notes-vault-held">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="min-w-0 space-y-tight">
                    <Heading level={2} id="notes-vault-held">
                        {t('notesVault.held.title')}
                    </Heading>
                    {vault === null || last === null ? (
                        <p className="text-sm text-content-muted">{t('notesVault.held.none')}</p>
                    ) : (
                        <p className="text-sm text-content-default" data-testid="notes-vault-totals">
                            {t('notesVault.held.notes', { count: vault.notes, size: formatBytes(vault.bytes, locale) })}{' '}
                            {search.searchable
                                ? t('notesVault.held.found', { indexed: vault.indexed, count: vault.notes })
                                : t('notesVault.held.notFound')}
                        </p>
                    )}
                </div>
                {vault !== null && mayDelete && (
                    <Button type="button" variant="destructive" size="sm" id="notes-vault-delete" onClick={() => setDeleting(true)}>
                        {t('notesVault.delete.button')}
                    </Button>
                )}
            </div>
            {reading && (
                <p className="text-sm text-content-muted" role="status" data-testid="notes-vault-reading">
                    {t(slow ? 'notesVault.held.slow' : 'notesVault.held.reading')}
                </p>
            )}
            {vault !== null && last !== null && (
                <div className="space-y-tight text-sm text-content-muted">
                    <p>
                        {t('notesVault.held.finished', { date: formatDateTime(last.finishedAt) })}{' '}
                        {last.choice !== null &&
                            t('notesVault.held.startedBy', {
                                name: last.choice.importedBy.member
                                    ? (last.choice.importedBy.name ?? t('notesVault.held.unnamedMember'))
                                    : t('notesVault.held.formerMember'),
                            })}
                    </p>
                    {vault.passagesLeftOut > 0 && <p>{t('notesVault.held.passages', { count: vault.passagesLeftOut })}</p>}
                    {last.choice !== null && last.choice.refused > 0 && <p>{t('notesVault.held.refused', { count: last.choice.refused })}</p>}
                    {last.choice === null ? (
                        <p>{t('notesVault.held.laterImport')}</p>
                    ) : (
                        <div>
                            <p>{t('notesVault.held.folders')}</p>
                            <ul className="list-disc pl-5" data-testid="notes-vault-folders">
                                {last.choice.folders.map((folder) => (
                                    <li key={folder} className="wrap-anywhere">
                                        {folder === '' ? t('notesVault.mainFolder') : folder}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
            {deleting && vault !== null && (
                <DeleteVault count={vault.notes + (vault.openImport?.stored ?? 0)} onClose={() => setDeleting(false)} onDeleted={onDeleted} />
            )}
        </Card>
    );
}
