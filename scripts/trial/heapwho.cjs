// Preloaded into a build: which code allocated what is alive, asked after the heap has grown.
if (process.argv.some((a) => a === 'build') && require('node:worker_threads').isMainThread && !process.env.JEST_WORKER_ID) {
    const { Session } = require('node:inspector');
    const v8 = require('node:v8');
    const s = new Session();
    s.connect();
    s.post('HeapProfiler.enable');
    s.post('HeapProfiler.startSampling', { samplingInterval: 1 << 20 });
    let next = Number(process.env.HEAPWHO_FROM || 4500);
    const where = (u) => u.replace(/^file:\/\//, '').replace(/.*\/node_modules\//, '').replace(process.cwd(), '.');
    const report = (label) => {
        s.post('HeapProfiler.getSamplingProfile', (err, r) => {
            if (err) return console.log('[heapwho] ' + err.message);
            const self = new Map(), incl = new Map();
            const walk = (n, seen) => {
                const f = n.callFrame, k = `${f.functionName || '(anonymous)'} ${where(f.url)}:${f.lineNumber + 1}:${f.columnNumber}`;
                const first = !seen.has(k); if (first) seen.add(k);
                let t = n.selfSize; self.set(k, (self.get(k) || 0) + n.selfSize);
                for (const c of n.children) t += walk(c, seen);
                if (first) { incl.set(k, (incl.get(k) || 0) + t); seen.delete(k); }
                return t;
            };
            const total = walk(r.profile.head, new Set());
            const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `[heapwho]   ${(v / 1048576).toFixed(0).padStart(6)} MB ${k}`).join('\n');
            console.log(`[heapwho] ${label}: sampled ${(total / 1048576).toFixed(0)} MB alive\n[heapwho] self\n${top(self, 40)}\n[heapwho] with what it called\n${top(incl, 90)}`);
        });
    };
    setInterval(() => {
        const used = v8.getHeapStatistics().used_heap_size / 1048576;
        if (used > next) { next = used + Number(process.env.HEAPWHO_STEP || 700); report(`heap ${used.toFixed(0)} MB`); }
    }, 1000).unref();
    const log = console.error; // the compiler's own debug lines say where one compilation ends
    process.on('exit', () => log('[heapwho] end'));
}
