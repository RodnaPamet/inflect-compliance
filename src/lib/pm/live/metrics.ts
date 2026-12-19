/**
 * The PM module's change-notice metric (Islestone; module map, F2):
 * `pm.live.notices`, counted by kind and outcome (`published`, `written` to a stream, `coalesced`,
 * `dropped`, `unbound`, `failed`). No workspace or person id is an
 * attribute. Server-only.
 */
import { metrics } from '@opentelemetry/api';

export type NoticeOutcome = 'published' | 'written' | 'coalesced' | 'dropped' | 'unbound' | 'failed';

let counter: ReturnType<ReturnType<typeof metrics.getMeter>['createCounter']> | undefined;

/** Count `n` notices of `kind` reaching `outcome`. Never throws. */
export function recordPmNotices(kind: string, outcome: NoticeOutcome, n = 1): void {
    if (n <= 0) return;
    try {
        counter ??= metrics.getMeter('inflect-compliance').createCounter('pm.live.notices', {
            description: "The PM module's change notices by kind and outcome",
            unit: '1',
        });
        counter.add(n, { kind, outcome });
    } catch {
        // A metric never fails the write it describes.
    }
}
