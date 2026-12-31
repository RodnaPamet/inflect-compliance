'use client';

/**
 * "New canvas"'s kind choice (Islestone module A34e; Islestone's
 * `src/components/pages/CanvasKindChoice.tsx`, sub-phase 4.6a, same licensor;
 * its owner decisions 401 and 412): Whiteboard, Electrical design, or the Solar
 * single-line diagram, an electrical design that starts with one drawn. Shown
 * only where the server offers electrical design, and loaded on demand by
 * `PageTitleDialog`, so the page tree's first load carries neither it nor the
 * radio group.
 */
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

/** `solar` is an electrical design opened with the starter drawn. */
export const CANVAS_CHOICES = ['whiteboard', 'electricalDesign', 'solar'] as const;
export type CanvasChoice = (typeof CANVAS_CHOICES)[number];

export default function CanvasKindChoice({ value, onChange }: { value: CanvasChoice; onChange: (choice: CanvasChoice) => void }) {
    const tChoice = useTranslations('modules.pm.pages.form.canvasKinds');
    const id = useId();
    return (
        <div className="space-y-tight" data-testid="pm-canvas-kind-choice">
            <p id={id} className="text-sm font-medium text-content-default">
                {tChoice('label')}
            </p>
            <RadioGroup value={value} onValueChange={(v) => onChange(v as CanvasChoice)} aria-labelledby={id}>
                {CANVAS_CHOICES.map((c) => (
                    <div key={c} className="flex items-start gap-tight">
                        <RadioGroupItem id={`${id}-${c}`} value={c} aria-describedby={`${id}-${c}-hint`} />
                        <div>
                            <Label htmlFor={`${id}-${c}`}>{tChoice(`${c}.label`)}</Label>
                            <p id={`${id}-${c}-hint`} className="text-xs text-content-muted">
                                {tChoice(`${c}.hint`)}
                            </p>
                        </div>
                    </div>
                ))}
            </RadioGroup>
        </div>
    );
}
