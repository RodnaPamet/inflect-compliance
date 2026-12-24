'use client';

/**
 * A PM work item's detail in a sheet beside the list (Islestone module A3;
 * Islestone's `WorkItemSheet.tsx`, same licensor): the list's row opens it,
 * a sub-item or the parent switches it, a delete closes it.
 */
import { useTranslations } from 'next-intl';

import { Sheet } from '@/components/ui/sheet';

import { WorkItemDetail } from './WorkItemDetail';

export function WorkItemSheet({ workItemId, onClose, onOpenItem }: { workItemId: string | null; onClose: () => void; onOpenItem: (row: { id: string; key: string }) => void }) {
    const t = useTranslations('modules.pm.workItems');
    return (
        <Sheet
            open={workItemId !== null}
            onOpenChange={(open: boolean) => {
                if (!open) onClose();
            }}
            title={t('detail.sheetTitle')}
            size="lg"
        >
            <Sheet.Header title={t('detail.sheetTitle')} />
            <Sheet.Body>{workItemId && <WorkItemDetail key={workItemId} workItemId={workItemId} variant="sheet" onOpenItem={onOpenItem} onDeleted={onClose} />}</Sheet.Body>
        </Sheet>
    );
}
