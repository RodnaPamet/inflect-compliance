'use client';

/**
 * How a person hands files over (Islestone module A31c; the drop and the button
 * are Islestone's `AttachmentsPanel.tsx`, sub-phase 4.4b, same licensor; the
 * paste is this module's): the "Attach files" button over a hidden file input,
 * and the handlers that take a drop or a paste of files on a section. Both do
 * nothing where the server said the reader may not attach.
 */
import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react';

import { Button } from '@/components/ui/button';

export interface AttachFilesButtonProps {
    label: string;
    variant: 'secondary' | 'ghost';
    onFiles: (files: File[]) => void;
    /** The button's accessible name, where its text alone does not say what the files go to. */
    ariaLabel?: string;
    className?: string;
    /** What the dialog offers first (`accept`); the server decides what it takes. */
    accept?: string;
}

export function AttachFilesButton({ label, variant, onFiles, ariaLabel, className, accept }: AttachFilesButtonProps) {
    const input = useRef<HTMLInputElement>(null);
    return (
        <>
            {/* The button is the control; the input only opens the dialog. */}
            <input
                ref={input}
                type="file"
                multiple
                accept={accept}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="pm-attach-input"
                onChange={(e) => {
                    const chosen = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    onFiles(chosen);
                }}
            />
            <Button variant={variant} size="sm" className={className} text={label} aria-label={ariaLabel} onClick={() => input.current?.click()} />
        </>
    );
}

/**
 * The handlers of a section that takes files dropped or pasted on it, and
 * whether a file is over it now. Text pasted from another program often brings
 * a picture of itself: where there is text, the text is what was meant.
 */
export function useFileIntake(enabled: boolean, onFiles: (files: File[]) => void) {
    const [over, setOver] = useState(false);
    const take = (e: DragEvent | ClipboardEvent, files: File[]) => {
        if (files.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        onFiles(files);
    };
    if (!enabled) return { over: false, handlers: {} };
    return {
        over,
        // Captured, so an editor inside the section does not put the picture into its text.
        handlers: {
            onDragOverCapture: (e: DragEvent) => {
                if (!Array.from(e.dataTransfer.types).includes('Files')) return;
                e.preventDefault();
                setOver(true);
            },
            onDragLeave: () => setOver(false),
            onDropCapture: (e: DragEvent) => {
                setOver(false);
                take(e, Array.from(e.dataTransfer.files));
            },
            onPasteCapture: (e: ClipboardEvent) => {
                if (!Array.from(e.clipboardData.types).includes('text/plain')) take(e, Array.from(e.clipboardData.files));
            },
        },
    };
}
