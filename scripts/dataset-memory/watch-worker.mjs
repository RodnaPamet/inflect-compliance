/**
 * Loaded into the measured worker (`--import`): every second, what the process
 * holds and the longest its event loop stood still, one JSON line each.
 */
import { appendFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { isMainThread } from 'node:worker_threads';

const out = process.env.GATE_OUT;
if (out && isMainThread && process.argv[1]?.endsWith('worker.mjs')) {
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const all = monitorEventLoopDelay({ resolution: 10 });
    all.enable();
    const mb = (n) => Math.round(n / 1024 ** 2);
    setInterval(() => {
        const m = process.memoryUsage();
        appendFileSync(`${out}/loop.jsonl`, `${JSON.stringify({
            at: new Date().toISOString(), rss: mb(m.rss), heap: mb(m.heapUsed), heapTotal: mb(m.heapTotal), external: mb(m.external), buffers: mb(m.arrayBuffers),
            maxMs: Math.round(delay.max / 1e6), p99AllMs: Math.round(all.percentile(99) / 1e6), maxAllMs: Math.round(all.max / 1e6),
        })}\n`);
        delay.reset();
    }, 1000).unref();
}
