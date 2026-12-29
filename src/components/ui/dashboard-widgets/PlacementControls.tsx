"use client";

/**
 * The controls that move and resize a `<DashboardGrid>` widget without a
 * pointer's drag (#6905). A widget's button picks it up; the bar that opens at
 * the widget then takes the arrow keys (with Shift, its size), Space to put it
 * down and Escape to put it back, and has a button for every step, for a touch
 * screen reader and for whoever cannot drag. The layout, the writes and the
 * announcements are the grid's.
 */
import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    FoldHorizontal,
    FoldVertical,
    Move,
    UnfoldHorizontal,
    UnfoldVertical,
    type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useId, useRef, type KeyboardEvent } from 'react';

import { cn } from '@inflect/ui/lib/cn';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { MOVE_STEPS, SIZE_STEPS, type PlacementStep } from './placement';

/** Marks the controls of one widget; the grid never starts a drag from them. */
export const PLACEMENT_CONTROLS = 'data-widget-placement';

const STEP_ICONS: Record<PlacementStep, LucideIcon> = {
    left: ArrowLeft,
    right: ArrowRight,
    up: ArrowUp,
    down: ArrowDown,
    narrower: FoldHorizontal,
    wider: UnfoldHorizontal,
    shorter: FoldVertical,
    taller: UnfoldVertical,
};

const KEY_STEPS: Record<string, { move: PlacementStep; size: PlacementStep }> = {
    ArrowLeft: { move: 'left', size: 'narrower' },
    ArrowRight: { move: 'right', size: 'wider' },
    ArrowUp: { move: 'up', size: 'shorter' },
    ArrowDown: { move: 'down', size: 'taller' },
};

/** What the grid gives its widgets' buttons, past the content the host renders. */
export const PlacementContext = createContext<{ heldId: string | null; onToggle: (id: string) => void }>({
    heldId: null,
    onToggle: () => undefined,
});

/** The button among a widget's actions that picks it up and puts it down. */
export function PlacementTrigger({ id, name }: { id: string; name: string }) {
    const t = useTranslations('common.dashboardGrid');
    const { heldId, onToggle } = useContext(PlacementContext);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const held = heldId === id;
    const label = t('moveOrResize', { name });

    // The bar took the focus. When it closes, the button has it again, unless
    // the person went on to something else.
    useEffect(() => {
        if (!held) return;
        const button = buttonRef.current;
        return () => {
            if (document.activeElement === document.body) button?.focus();
        };
    }, [held]);

    return (
        <Tooltip content={label}>
            <Button
                ref={buttonRef}
                variant="ghost"
                size="icon"
                icon={<Move aria-hidden="true" />}
                aria-label={label}
                aria-pressed={held}
                onClick={() => onToggle(id)}
                {...{ [PLACEMENT_CONTROLS]: id }}
            />
        </Tooltip>
    );
}

export interface PlacementBarProps {
    id: string;
    name: string;
    /** The widget's cells; a new place is brought into view. */
    place: { x: number; y: number; w: number; h: number };
    /** The side of the widget the bar opens from, so that it stays on the grid. */
    side: 'left' | 'right';
    onStep: (step: PlacementStep) => void;
    onPutDown: () => void;
    onCancel: () => void;
}

/** The bar of a widget that is picked up. It takes the focus when it opens. */
export function PlacementBar({ id, name, place, side, onStep, onPutDown, onCancel }: PlacementBarProps) {
    const t = useTranslations('common.dashboardGrid');
    const helpId = useId();
    const barRef = useRef<HTMLDivElement>(null);
    const putDownRef = useRef<HTMLButtonElement>(null);
    const { x, y, w, h } = place;

    useEffect(() => putDownRef.current?.focus(), []);

    // The widget glides to its new place: bring it into view now, and again when it has arrived.
    useEffect(() => {
        const tile = barRef.current?.parentElement;
        const show = (e?: Event) => {
            if (e && e.target !== tile) return;
            tile?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            barRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        };
        show();
        tile?.addEventListener('transitionend', show);
        return () => tile?.removeEventListener('transitionend', show);
    }, [x, y, w, h]);

    // Whoever goes on to something else has put the widget down where it is seen.
    useEffect(() => {
        const leave = (e: Event) => {
            const controls = e.target instanceof Element ? e.target.closest(`[${PLACEMENT_CONTROLS}]`) : null;
            if (controls?.getAttribute(PLACEMENT_CONTROLS) !== id) onPutDown();
        };
        document.addEventListener('focusin', leave);
        document.addEventListener('pointerdown', leave);
        return () => {
            document.removeEventListener('focusin', leave);
            document.removeEventListener('pointerdown', leave);
        };
    }, [id, onPutDown]);

    const onKeyDown = (e: KeyboardEvent) => {
        const steps = KEY_STEPS[e.key];
        if (steps) onStep(e.shiftKey ? steps.size : steps.move);
        else if (e.key === 'Escape') onCancel();
        else return;
        e.preventDefault();
        e.stopPropagation();
    };

    const stepButton = (step: PlacementStep) => {
        const Icon = STEP_ICONS[step];
        const label = t(`steps.${step}`, { name });
        return (
            <Tooltip key={step} content={label}>
                <Button variant="ghost" size="icon" icon={<Icon aria-hidden="true" />} aria-label={label} onClick={() => onStep(step)} />
            </Tooltip>
        );
    };

    return (
        <div
            ref={barRef}
            role="group"
            aria-label={t('moveOrResize', { name })}
            onKeyDown={onKeyDown}
            className={cn(
                'surface-popup-texture absolute top-full z-10 mt-1 flex w-max max-w-80 flex-wrap items-center gap-1 rounded-lg p-2',
                side === 'left' ? 'left-0' : 'right-0',
            )}
            {...{ [PLACEMENT_CONTROLS]: id }}
        >
            <Button ref={putDownRef} variant="secondary" size="sm" text={t('putDown')} aria-label={t('putDownAria', { name })} aria-describedby={helpId} onClick={onPutDown} />
            <Button variant="ghost" size="sm" text={t('cancel')} aria-label={t('cancelAria', { name })} onClick={onCancel} />
            <div className="flex">{MOVE_STEPS.map(stepButton)}</div>
            <div className="flex">{SIZE_STEPS.map(stepButton)}</div>
            <p id={helpId} className="sr-only">
                {t('help')}
            </p>
        </div>
    );
}
