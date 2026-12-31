'use client';

/**
 * A symbol linked to a work item (Islestone module A34f; Islestone's
 * `src/components/canvas/electrical/LinkedItem.tsx`, sub-phase 4.6d, same
 * licensor; its owner decision 409; its `docs/electrical.md`, "Work items"). The
 * link is the item's id on the symbol, never a key or a title, and the store path
 * records it as one of the canvas's item mentions.
 *
 *   - `LinkedItemKey`: the item's key under the symbol on the canvas, as this
 *     reader may see it; nothing for an item they cannot see. An exported
 *     drawing carries none.
 *   - `LinkedItemSection`: the inspector's "Work item": the item (a link to its
 *     page, or "No access") and, where the canvas's affordances say so and it
 *     takes edits, "Link…", "Unlink" and "Create work item".
 *   - `LinkWorkItemDialog`: one item from the module's own picker.
 *
 * No tldraw here: `electrical-tldraw.tsx` draws the key.
 */
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import Link from '@/components/pm/links';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { WorkItemPicker } from '@/components/pm/work-items/WorkItemPicker';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { TEXT_LINK_HIT_AREA } from '@/components/ui/text-link';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';

import { useCanvasItemRefs } from '../CanvasItems';

/** The linked item's key under a symbol, in the drawing's SVG. */
export function LinkedItemKey({ workItemId, y }: { workItemId: string; y: number }) {
    const ref = useCanvasItemRefs().get(workItemId);
    if (ref?.access !== 'read') return null;
    return (
        <text x={0} y={y} fontSize={10} fill="currentColor" fontFamily="inherit" opacity={0.75} data-linked-item={ref.key}>
            {ref.key}
        </text>
    );
}

export interface LinkedItemSectionProps {
    workItemId: string | undefined;
    /** The canvas takes the person's edits now. */
    editable: boolean;
    /** May the person link an item they can see (the canvas's `placeItems`)? */
    mayLink: boolean;
    /** May the person make an item from the symbol (the canvas's `createWorkItems`)? */
    mayCreate: boolean;
    /** How many more work items the canvas takes. */
    room: number;
    onLink: () => void;
    onUnlink: () => void;
    onCreate: () => void;
}

export function LinkedItemSection({ workItemId, editable, mayLink, mayCreate, room, onLink, onUnlink, onCreate }: LinkedItemSectionProps) {
    const tLink = useTranslations('modules.pm.electrical.workItem');
    const tenantHref = useTenantHref();
    const refs = useCanvasItemRefs();
    const headingId = useId();
    const ref = workItemId ? refs.get(workItemId) : undefined;
    if (!workItemId && !(editable && (mayLink || mayCreate))) return null;
    return (
        <section aria-labelledby={headingId} className="space-y-tight rounded-md border border-border-subtle p-2" data-testid="electrical-linked-item">
            <Heading level={3} as="h4" id={headingId}>
                {tLink('heading')}
            </Heading>
            {ref?.access === 'read' ? (
                <Link href={tenantHref(`/pm/work-items/${encodeURIComponent(ref.key)}`)} prefetch={false} className={cn(TEXT_LINK_HIT_AREA, 'inline-block max-w-full text-xs text-content-emphasis wrap-anywhere hover:underline')}>
                    <span className="font-mono text-content-muted">{ref.key}</span> {ref.title}
                </Link>
            ) : (
                <p className="text-xs text-content-muted">{!workItemId ? tLink('none') : ref ? tLink('noAccess') : tLink('loading')}</p>
            )}
            {editable && (
                <div className="flex flex-wrap gap-tight">
                    {workItemId && mayLink && <Button variant="secondary" size="sm" text={tLink('unlink')} onClick={onUnlink} />}
                    {!workItemId && mayLink && <Button variant="secondary" size="sm" text={tLink('link')} disabled={room < 1} onClick={onLink} />}
                    {!workItemId && mayCreate && <Button variant="secondary" size="sm" text={tLink('create')} disabled={room < 1} onClick={onCreate} />}
                </div>
            )}
            {editable && !workItemId && room < 1 && <p className="text-xs text-content-muted">{tLink('full')}</p>}
        </section>
    );
}

/** One work item to link the symbol to. */
export function LinkWorkItemDialog({ onLink, onClose }: { onLink: (workItemId: string) => void; onClose: () => void }) {
    const tDialog = useTranslations('modules.pm.electrical.workItem');
    const [chosen, setChosen] = useState<{ id: string; label: string } | null>(null);
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={tDialog('linkTitle')}
            description={tDialog('linkDescription')}
            submitLabel={tDialog('linkSubmit')}
            submitDisabled={!chosen}
            onSubmit={async () => {
                if (chosen) onLink(chosen.id);
                return null;
            }}
        >
            <FormField label={tDialog('searchLabel')}>
                <WorkItemPicker id="electrical-link-item" value={chosen} onChange={setChosen} label={tDialog('searchLabel')} />
            </FormField>
        </SettingsFormModal>
    );
}
