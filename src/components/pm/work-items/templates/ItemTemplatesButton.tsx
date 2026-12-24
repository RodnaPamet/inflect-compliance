'use client';

/**
 * A PM project page's "Templates" button (Islestone module A7c3; Islestone's
 * `ProjectTemplatesButton.tsx`, same licensor), opening the item-templates
 * manager. Rendered only where the server offered `manageItemTemplates`.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { ItemTemplatesManager } from './ItemTemplatesManager';

export function ItemTemplatesButton({ projectId, teamId, projectName }: { projectId: string; teamId: string; projectName: string }) {
    const tButton = useTranslations('modules.pm.workItems.templates');
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button id="pm-item-templates-btn" variant="secondary" text={tButton('open')} onClick={() => setOpen(true)} />
            <ItemTemplatesManager open={open} onOpenChange={setOpen} projectId={projectId} teamId={teamId} projectName={projectName} />
        </>
    );
}
