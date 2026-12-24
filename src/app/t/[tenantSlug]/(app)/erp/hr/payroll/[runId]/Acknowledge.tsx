'use client';

import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

/** One thing a person confirms before a pay run moves, as a tick of its own. */
export function Acknowledge({ id, checked, onChange, label }: { id: string; checked: boolean; onChange: (on: boolean) => void; label: string }) {
    return (
        <span className="flex items-start gap-tight">
            <Checkbox id={id} checked={checked} onCheckedChange={(on) => onChange(on === true)} />
            <Label htmlFor={id} className="leading-normal">
                {label}
            </Label>
        </span>
    );
}
