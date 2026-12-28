'use client';

/**
 * The field a hand scanner types into (Inflect Business P25.2c). A scanner
 * is a keyboard that ends with Enter, so scanning and typing are one path:
 * Enter hands the code over, the field empties and keeps the focus, and the
 * next scan lands in it. Codes are resolved in the order they were scanned.
 * One that names nothing comes back into the field, selected, so it can be
 * corrected or simply scanned over. The camera is not used.
 */
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

export function ScanField({ id, label, hint, button, onScan, disabled = false }: {
    id: string;
    label: string;
    hint?: string;
    button: string;
    /** Take the code; false when it named nothing. */
    onScan: (code: string) => Promise<boolean> | boolean;
    disabled?: boolean;
}) {
    const [text, setText] = useState('');
    const field = useRef<HTMLInputElement>(null);
    const line = useRef<Promise<void>>(Promise.resolve());

    function take() {
        const code = text.trim();
        field.current?.focus();
        if (!code) return;
        setText('');
        line.current = line.current.then(async () => {
            const known = await Promise.resolve(onScan(code)).catch(() => false);
            if (known) return;
            // Only into a field nobody has typed in since.
            setText((now) => now || code);
            requestAnimationFrame(() => field.current?.select());
        });
    }

    return (
        <form
            className="space-y-tight"
            onSubmit={(e) => {
                e.preventDefault();
                take();
            }}
        >
            <div className="flex items-end gap-compact">
                <div className="min-w-0 flex-1">
                    <FormField label={label}>
                        <Input
                            id={id}
                            ref={field}
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            aria-describedby={hint ? `${id}-hint` : undefined}
                            autoComplete="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            maxLength={100}
                            enterKeyHint="go"
                            disabled={disabled}
                        />
                    </FormField>
                </div>
                <Button type="submit" variant="secondary" className="shrink-0" disabled={disabled} id={`${id}-go`}>{button}</Button>
            </div>
            {/* Under the row, so the button stands beside the field and not beside this. */}
            {hint && <p className="text-xs text-content-muted" id={`${id}-hint`}>{hint}</p>}
        </form>
    );
}
