'use client';

/**
 * A PM project's monthly token budget for the agents that work on its items
 * (Islestone module 6.3f): the project page's "Agent budget" action, shown to
 * whoever may edit the project (`mayEditProject`, asked on the server). It says
 * what the month's runs used beside the setting, and that an agent working
 * elsewhere is not counted. The fields are the ones the workspace's budget and
 * an agent's are entered with.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { MonthlyBudgetFields, useMonthlyBudgetDraft } from '@/components/agentic/MonthlyBudgetFields';
import { refusalText, SETTINGS_PATHS, useSettingsApi } from '@/components/pm/settings/settings-data';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ModuleRunUse } from '@/lib/modules/agent-run-types';

export function ProjectTokenBudget({ projectId, projectName }: { projectId: string; projectName: string }) {
    const tBudget = useTranslations('modules.pm.workItems.projects.tokenBudget');
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                id="pm-project-token-budget"
                variant="secondary"
                size="sm"
                text={tBudget('open')}
                aria-label={tBudget('openNamed', { name: projectName })}
                onClick={() => setOpen(true)}
            />
            {open && <ProjectTokenBudgetDialog projectId={projectId} projectName={projectName} onClose={() => setOpen(false)} />}
        </>
    );
}

/** Mounted while it is open, so the figures are the moment's and a change that was not saved is gone. */
function ProjectTokenBudgetDialog({ projectId, projectName, onClose }: { projectId: string; projectName: string; onClose: () => void }) {
    const tBudget = useTranslations('modules.pm.workItems.projects.tokenBudget');
    const toast = useToast();
    const { send, revalidate } = useSettingsApi();
    const path = SETTINGS_PATHS.projectTokenBudget(projectId);
    const { data, error } = useTenantSWR<{ budget: number | null } & ModuleRunUse>(path);
    const draft = useMonthlyBudgetDraft(data?.budget ?? null);

    const submit = async (): Promise<string | null> => {
        try {
            await send('PUT', path, { budget: draft.next });
        } catch (err) {
            return refusalText(err, tBudget('failed'));
        }
        toast.success(tBudget('saved'));
        void revalidate(path);
        return null;
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={tBudget('title', { name: projectName })}
            description={tBudget('description')}
            submitLabel={tBudget('save')}
            onSubmit={submit}
            submitDisabled={!data || !draft.savable}
        >
            {error && !data && (
                <p role="alert" className="text-sm text-content-error">
                    {tBudget('loadFailed')}
                </p>
            )}
            {data && (
                <>
                    <p className="text-sm text-content-default">
                        {tBudget('used', { used: data.used })} {data.held > 0 && tBudget('held', { held: data.held })}
                    </p>
                    <div className="space-y-tight text-sm">
                        <MonthlyBudgetFields
                            draft={draft}
                            idPrefix="pm-project-token-budget"
                            modeLabel={tBudget('modeLabel')}
                            hint={tBudget('hint', { ceiling: draft.ceiling })}
                            zero={tBudget('zero')}
                        />
                    </div>
                    <p className="text-xs text-content-muted">{tBudget('elsewhere')}</p>
                </>
            )}
        </SettingsFormModal>
    );
}
