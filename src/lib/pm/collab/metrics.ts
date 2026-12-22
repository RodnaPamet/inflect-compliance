/**
 * The PM collaboration server's metrics (Islestone module A25; Islestone's
 * `collab.*` in `src/lib/observability/metrics.ts`, sub-phase 4.1b, same
 * licensor; its owner decision 362: "every refusal is a metric").
 *
 *   pm.collab.refusals            refused upgrades, connections, messages and stores, by reason
 *   pm.collab.store.duration      one store of a page, by outcome (ms)
 *   pm.collab.store.state_bytes   the stored state's size, by outcome
 *   pm.collab.connections.open    open connections in this process, by kind (a page, an item's presence room)
 *
 * Never a workspace, page or person id as an attribute. Server-only.
 */
import { metrics, type Counter, type Histogram } from '@opentelemetry/api';

import { bindObservable } from '@/lib/observability/observable-registry';

import type { ConnectionKind } from './limits';

const meter = () => metrics.getMeter('inflect-compliance');

let refusals: Counter | undefined;
let storeDuration: Histogram | undefined;
let storeBytes: Histogram | undefined;

/** A connection, upgrade, message or store the collaboration server refused, by reason. Never throws. */
export function recordCollabRefusal(reason: string): void {
    try {
        refusals ??= meter().createCounter('pm.collab.refusals', {
            description: 'Upgrades, connections, messages and stores the PM collaboration server refused, by reason',
            unit: '1',
        });
        refusals.add(1, { reason });
    } catch {
        // A metric never fails what it describes.
    }
}

/** One store of a page's state: its duration and the state's size. Never throws. */
export function recordCollabStore(attrs: { outcome: 'stored' | 'unchanged' | 'refused' | 'failed'; durationMs: number; stateBytes: number }): void {
    try {
        storeDuration ??= meter().createHistogram('pm.collab.store.duration', {
            description: 'Duration of a PM page store (projections, encryption, the write)',
            unit: 'ms',
        });
        storeBytes ??= meter().createHistogram('pm.collab.store.state_bytes', { description: 'Size of a stored PM page state', unit: 'By' });
        storeDuration.record(attrs.durationMs, { outcome: attrs.outcome });
        storeBytes.record(attrs.stateBytes, { outcome: attrs.outcome });
    } catch {
        // As above.
    }
}

let openConnections: (() => Record<ConnectionKind, number>) | null = null;
let gaugeRegistered = false;

/** Report the server's open connections; the source is read at collection only. Idempotent. */
export function startCollabConnectionsReporting(source: () => Record<ConnectionKind, number>): void {
    openConnections = source;
    if (gaugeRegistered) return;
    gaugeRegistered = true;
    bindObservable(() => {
        meter()
            .createObservableGauge('pm.collab.connections.open', { description: 'Open PM collaboration connections in this process', unit: '1' })
            .addCallback((result) => {
                if (!openConnections) return;
                for (const [kind, open] of Object.entries(openConnections())) result.observe(open, { kind });
            });
    });
}
