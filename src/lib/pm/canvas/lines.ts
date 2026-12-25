/**
 * The canvas's lines, a connector and a conductor (Islestone module A34d;
 * Islestone's `components/canvas/auto-layout-host.ts`, sub-phases 4.2d and 4.6a,
 * same licensor): each follows the two shapes it joins, so "Tidy up" reads it as
 * an order and never places it. Apart from `tidy-up.ts`, whose layout the editor
 * loads only when a person tidies. Client-safe and pure.
 */
import { CONDUCTOR_SHAPE_TYPE, TERMINAL_BINDING_TYPE } from '@/lib/pm/electrical/spec';

/** Each line's binding, and the prop of the binding that names the end it holds. */
export const LINES: Readonly<Partial<Record<string, { binding: 'arrow' | typeof TERMINAL_BINDING_TYPE; end: 'terminal' | 'end' }>>> = {
    arrow: { binding: 'arrow', end: 'terminal' },
    [CONDUCTOR_SHAPE_TYPE]: { binding: TERMINAL_BINDING_TYPE, end: 'end' },
};

export const isLine = (shape: { type: string }): boolean => LINES[shape.type] !== undefined;

/** A shape "Tidy up" may place: not a line, and not locked. */
export const isPlaced = (shape: { type: string; isLocked?: boolean }): boolean => !isLine(shape) && shape.isLocked !== true;
