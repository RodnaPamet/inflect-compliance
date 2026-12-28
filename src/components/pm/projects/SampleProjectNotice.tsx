'use client';

/**
 * What a sample project's own page says above its items (Islestone module 8.2):
 * that it is a sample, and, for whoever may delete projects, the button that
 * deletes it. Another project is deleted in the settings, its key typed (f5); the
 * sample has the button here too, because it is there to be thrown away.
 *
 * It is the ordinary delete: a project is kept for 30 days and can be brought
 * back until then (Settings → Projects → Deleted), which the dialog says.
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { refusalText, SETTINGS_PATHS, useSettingsApi } from '../settings/settings-data';

export function SampleProjectNotice({ projectId, canDelete }: { projectId: string; canDelete: boolean }) {
    const t = useTranslations('modules.pm.sampleProject');
    // The dialog's button through the catalogue's root, as the destructive-vocabulary guard reads it.
    const tm = useTranslations('modules');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const toast = useToast();
    const { send } = useSettingsApi();
    const [asking, setAsking] = useState(false);

    const remove = async () => {
        try {
            await send('DELETE', SETTINGS_PATHS.project(projectId));
            toast.success(t('deleted'));
            router.push(tenantHref('/pm'));
        } catch (err) {
            toast.error(refusalText(err, t('failed')));
        }
    };

    return (
        <>
            <InlineNotice variant="info" title={t('title')} data-testid="pm-sample-project-notice">
                <p>{t('body')}</p>
                {canDelete && <Button className="mt-2" variant="secondary" size="sm" text={t('delete')} onClick={() => setAsking(true)} />}
            </InlineNotice>
            {canDelete && (
                <ConfirmDialog
                    showModal={asking}
                    setShowModal={setAsking}
                    tone="danger"
                    title={t('deleteTitle')}
                    description={t('deleteBody')}
                    confirmLabel={tm('pm.sampleProject.delete')}
                    onConfirm={remove}
                />
            )}
        </>
    );
}
