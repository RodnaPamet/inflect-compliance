'use client';

/**
 * The folders of a ZIP with a tick for each. A folder's subfolders are drawn
 * only once it is opened, so hundreds of folders cost nothing until then.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@inflect/ui/lib/cn';

import { tick, tickOf, type Folder, type Ticked } from './notes-vault-import';

interface TreeProps {
    readonly ticked: Ticked;
    readonly onTicked: (next: Ticked) => void;
}

export function FolderTree({ main, ...tree }: { readonly main: Folder } & TreeProps) {
    const t = useTranslations('admin');
    return (
        <ul className="space-y-tight" aria-label={t('notesVault.folders.title')} data-testid="notes-folder-tree">
            {main.own > 0 && <Row folder={{ ...main, name: t('notesVault.mainFolder'), all: main.own, folders: [] }} {...tree} />}
            {main.folders.map((folder) => (
                <Row key={folder.path} folder={folder} {...tree} />
            ))}
        </ul>
    );
}

function Row({ folder, ticked, onTicked }: { readonly folder: Folder } & TreeProps) {
    const t = useTranslations('admin');
    const [open, setOpen] = useState(false);
    return (
        <li>
            <div className="flex min-w-0 items-center gap-tight">
                {folder.folders.length > 0 ? (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        icon={<ChevronRight className={cn('transition-transform', open && 'rotate-90')} aria-hidden="true" />}
                        aria-label={t('notesVault.folders.expand', { name: folder.name })}
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                    />
                ) : (
                    <span className="w-7 shrink-0 pointer-coarse:w-11" aria-hidden="true" />
                )}
                <label className="flex min-w-0 items-center gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                    <Checkbox checked={tickOf(folder, ticked)} onCheckedChange={(next) => onTicked(tick(folder, ticked, next === true))} />
                    <span className="min-w-0 wrap-anywhere">{folder.name}</span>{' '}
                    <span className="shrink-0 text-xs text-content-muted">{t('notesVault.count', { count: folder.all })}</span>
                </label>
            </div>
            {open && (
                <ul className="space-y-tight pl-4">
                    {folder.folders.map((child) => (
                        <Row key={child.path} folder={child} ticked={ticked} onTicked={onTicked} />
                    ))}
                </ul>
            )}
        </li>
    );
}
