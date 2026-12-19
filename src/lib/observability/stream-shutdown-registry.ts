/**
 * Stream closers a subsystem registers for the graceful shutdown (Islestone
 * module map, F2d).
 *
 * The shutdown handler (`./shutdown.ts`) ends the long-lived streams this
 * process holds before Next.js drains its HTTP server, so an open response
 * neither holds the drain to the grace period nor ends without telling its
 * client to reconnect. Legacy subsystems' closers are called by name there.
 * A module's code cannot be imported by Platform's (the module-boundary rule),
 * so a module registers its closer here when its stream module loads, and the
 * handler calls every registered closer in one stage.
 *
 * A closer is synchronous and never throws by contract, like the named stages;
 * the stage still guards each one, so one closer that breaks its contract
 * never skips the rest. Registering a name twice replaces the closer (a
 * hot-reloaded module), never adds a second.
 */
import { logger } from './logger';

export type StreamCloser = () => { closed: number };

const closers = new Map<string, StreamCloser>();

/** Register (or replace) the closer `name` for the shutdown's stream stage. */
export function registerStreamCloser(name: string, closer: StreamCloser): void {
    closers.set(name, closer);
}

/** Close every registered subsystem's streams. Never throws; answers how many each closed. */
export function closeRegisteredStreams(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, closer] of closers) {
        try {
            out[name] = closer().closed;
        } catch (err) {
            out[name] = 0;
            logger.warn('shutdown: a registered stream closer threw', {
                component: 'shutdown',
                closer: name,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return out;
}

/** @internal test seam. */
export function _resetStreamClosersForTesting(): void {
    closers.clear();
}
