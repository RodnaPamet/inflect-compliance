const createNextIntlPlugin = require('next-intl/plugin');

// Bundle analyzer — only active when ANALYZE=true (npm run analyze).
// Writes HTML reports to .next/analyze/ (git-ignored); a no-op for normal
// builds. See docs/implementation-notes/2026-06-26-perf-baseline.md.
const withBundleAnalyzer = require('@next/bundle-analyzer')({
    enabled: process.env.ANALYZE === 'true',
});

// Bump EventEmitter cap before Next loads any HTTP/socket modules so the
// undici keep-alive socket pool doesn't trigger spurious
// MaxListenersExceededWarning lines for per-socket
// unpipe/error/close/finish listeners that accumulate across pooled
// requests. Set here (not in src/instrumentation.ts) because the dev
// server starts listening on the port before instrumentation.ts runs,
// so sockets created during early bootstrap miss the bump otherwise.
require('node:events').EventEmitter.defaultMaxListeners = Math.max(
    require('node:events').EventEmitter.defaultMaxListeners ?? 10,
    50,
);

const withNextIntl = createNextIntlPlugin('./src/i18n.ts');

const defaultOptions = {
    // GAP-05 — Next 15 promoted `serverComponentsExternalPackages`
    // out of `experimental` and renamed it to `serverExternalPackages`.
    // The list itself is unchanged from the v14 era; these packages
    // use native deps (worker_threads, native HTTP clients, dynamic
    // require) that don't survive Next's webpack bundling.
    serverExternalPackages: [
        'pdfkit',
        // Pino & transports — use native worker_threads / dynamic require
        'pino',
        'pino-pretty',
        'thread-stream',
        // OpenTelemetry — heavy native instrumentation modules
        '@opentelemetry/api',
        '@opentelemetry/resources',
        '@opentelemetry/sdk-trace-node',
        '@opentelemetry/sdk-metrics',
        '@opentelemetry/exporter-trace-otlp-http',
        '@opentelemetry/exporter-metrics-otlp-http',
        '@opentelemetry/semantic-conventions',
        // Sentry — optional error reporting
        '@sentry/nextjs',
        '@sentry/node',
        // AWS SDK — native HTTP client, credential resolution
        '@aws-sdk/client-s3',
        '@aws-sdk/s3-request-presigner',
        // BullMQ — from 6.7 it `require`s the optional
        // `@valkey/valkey-glide` inside a try/catch. Node tolerates the
        // missing module at run time; webpack refuses the build
        // ("Module not found"). Loaded by Node, like the worker's own build.
        'bullmq',
    ],
    // PRERENDER SOURCE MAPS — OFF. Next's default is TRUE (config-shared.js:146),
    // and its own memory guidance names this knob for exactly our symptom:
    // "Next.js will use source maps by default during the prerender phase of
    // `next build`. If you consistently encounter memory issues during that
    // phase (after 'Generating static pages'), you can try disabling source
    // maps in that phase."
    //
    // That IS where this build's memory sits. Measured on main's own [mem]
    // curves, the build holds a FLAT plateau after "Finalizing page
    // optimization" and never releases it:
    //     2026-09-13   peak  8447 MB   trailing ~5200 MB
    //     2026-09-20   peak 15670 MB   trailing ~11250 MB
    // Same 766-route surface, same baseline (1086 vs 1094 MB), webpack compile
    // 62 s -> 149 s. The plateau roughly doubled in a week.
    //
    // WHY THIS ONE KNOB ALONE. Four levers have already returned null here —
    // heap cap at 8192/10240/12288 (a 4 GB range, no effect), MALLOC_ARENA_MAX,
    // the .next/cache (flat 326-337 MB and uncorrelated), and route count
    // (766 = 766). Run-to-run noise on this job is ~1.4 GB, so changing several
    // things at once would make the result unattributable. `cpus`
    // came later, on its own (2026-12-25, below); `memoryBasedWorkersCount` is
    // the next candidate and is deliberately NOT set yet.
    //
    // THE TRADE: prerendered pages lose source maps, so a stack trace from the
    // prerender phase is less legible. `productionBrowserSourceMaps` is already
    // false (Next's default), so client debuggability is unchanged.
    // TOP LEVEL, NOT `experimental`. Next moved this option out of
    // experimental (`server/config.js:688` calls
    // warnOptionHasBeenMovedOutOfExperimental for it) and the build reads
    // `config.enablePrerenderSourceMaps` directly at `build/index.js:409`.
    // Nesting it under `experimental` is how this becomes a silent no-op.
    enablePrerenderSourceMaps: false,

    experimental: {
        // How much of a request body reaches a route behind the middleware.
        // Unset it is 10 MB, and the rest is cut off without an error, so every
        // file between 10 MB and the 25 MB the pages promise failed to upload.
        // `PROXY_BODY_BYTES` in src/lib/upload-size.ts, which this file cannot
        // import; tests/unit/upload-size.test.ts holds the two together.
        proxyClientMaxBodySize: 27 * 1024 * 1024,

        // Client Router Cache stale times (Next 15+). The hot app routes are
        // `force-dynamic` (per-tenant auth + URL filters), so their default
        // client-cache stale time is 0 — every back/forward or re-navigation
        // re-runs the full server render (~276 ms TTFB measured on prod),
        // which is the ~0.5 s "not instant" feel. Holding the prefetched /
        // visited dynamic RSC in the client router cache for 30 s lets a
        // re-navigation render from cache (instant), while the Epic-69 SWR
        // layer still revalidates the DATA on mount/focus so the list is
        // never more than one fetch stale. 30 s mirrors the `cachedSsrPayload`
        // TTL so the two cache layers expire in lockstep. Paired with
        // `prefetch` on the sidebar nav links (nav-item.tsx) so the first
        // click is served from cache too, not just repeat visits.
        staleTimes: {
            dynamic: 30,
            static: 180,
        },
        // The E2E build was OOM-killing its runner.
        //
        // Measured 2026-08-13 on ubuntu-latest (15,989 MB / 4 vCPU), by
        // sampling /proc/meminfo + the build process tree every 1s through
        // `next build --webpack` under NEXT_TEST_MODE:
        //
        //                     peak build RSS      trough available
        //   without this        14,479 MB              275 MB   (5 runs)
        //   with this            8,070 MB            6,880 MB
        //
        // The individual samples matter more than the means, because the
        // means hide the argument. Baseline runs, peak / trough / outcome:
        //
        //   14,548 / 261  lived      14,435 / 285  lived
        //   14,394 / 289  lived      14,449 / 291  lived
        //   14,568 / 251  lived      14,537 / 241  KILLED
        //
        // Read the first and last entries together: the run that peaked
        // HIGHER survived and the one that peaked LOWER was killed. Below
        // this margin the peak is not the variable and the diff under test
        // is not the variable — the timing of the terminal surge is.
        //
        // The build was clearing a 16 GB box by 1.6%. That is not a margin,
        // it is a coin flip — and it presented as one: E2E failed ~3 times in
        // 8 runs with no code cause, on trees that had nothing in common.
        //
        // If the ratio of comment to code here looks wrong, that ratio IS the
        // finding. Because the failure carried no attribution, two sessions
        // spent an afternoon on it, a verified-working production fix was
        // reverted on the strength of a correlation, and background jobs were
        // down for hours. None of that was a code defect. The measurement is
        // written down at this length so the next person spends ten minutes.
        //
        // Why the failures were unattributable, which is the part worth
        // keeping: NODE_OPTIONS on the E2E build step carries
        // --max-old-space-size=8192, and 8192 EXCEEDS what the box can
        // actually supply once Postgres, Redis and the runner agent are
        // resident. So the kernel OOM-killer always arrived before V8's own
        // limit, and the job died as "The runner has received a shutdown
        // signal" with no heap message and no attribution. A cap set BELOW
        // available memory fails legibly; a cap above it fails silently.
        // Note also that the flag bounds one heap inside the process, not
        // the process: with it set to 8192 the tree still reached 14,479 MB
        // resident, so no value of that flag was ever going to fix this.
        //
        // The flag DOES change the emitted bundle, and the churn is real but
        // semantically empty. Production builds either side, all 882 static
        // chunks compared:
        //
        //   files 882 = 882      distinct module ids 1,210 = 1,210
        //   module definitions 3,915 = 3,915
        //   total bytes 10,754,726 vs 10,754,722   (-4 bytes, -0.00004%)
        //   142 module ids renumbered 1:1; 0 ids differ in definition count
        //
        // i.e. the same modules, renumbered and redistributed across chunks.
        // 182 of 882 chunks change content hash as a result, so a deploy
        // invalidates ~21% of chunk caches ONCE — the ordinary consequence of
        // any bundler-affecting change, including every dependency bump.
        //
        // Note per-chunk textual comparison does NOT show this: module bodies
        // reference other modules' ids, so redistribution defeats any
        // normalisation applied within a single chunk. Compare the module set
        // across the WHOLE bundle instead.
        //
        // Re-derive rather than trust: set NEXT_TEST_MODE=1 and sample
        // MemAvailable + the build tree's RSS through a build.
        webpackMemoryOptimizations: true,
        // One worker collects page data, not one per core. Those workers start beside
        // the compiler's plateau and are the build's peak: 12,213 of the 12,288 MB CI
        // allows on 2026-12-25.
        cpus: 1,
        // Build workers were OFF, and not by anyone's decision.
        //
        // next/dist/build/index.js:850:
        //   useBuildWorker = config.experimental.webpackBuildWorker
        //     || config.experimental.webpackBuildWorker === undefined
        //        && !config.webpack;
        //
        // i.e. auto-on UNLESS a custom `config.webpack` exists. `next-intl/
        // plugin` injects one — purely to alias ./src/i18n.ts — which
        // silently flipped this off. Verified live: `withNextIntl({})`
        // yields keys `turbopack,webpack`, and useBuildWorker evaluates
        // false. (@next/bundle-analyzer with enabled:false returns the
        // config untouched, so it is not the cause.)
        //
        // Consequence: the client, server and edge compilations all run in
        // the PARENT process, in one heap, with nothing released between
        // them. Peak heap is their accumulated union rather than the
        // largest single compilation — which is exactly the shape of the
        // ~6.1 GB wall this build kept hitting. Next's own guidance says to
        // set it explicitly in this situation (its memory-usage guide:
        // "allows you to run Webpack compilations inside a separate Node.js
        // worker which will decrease memory usage").
        //
        // Why it became necessary rather than merely nice. Both ceilings
        // were exhausted: 6144 gives a deterministic V8 OOM ("Reached heap
        // limit", Mark-Compact 6133.6 MB), and 8192 gets the process
        // OOM-KILLED by the kernel — including in a job with no service
        // containers at all, which is what ruled out container contention
        // as the cause. Demand had to come down; this is the only lever
        // that reduces it rather than moving it around.
        //
        // ── FOLLOW-UP, 2026-08-19: both figures above are SINGLE-HEAP ──
        // They were measured before this flag went on, which is the state
        // this comment exists to describe. Turning the worker on splits the
        // compile into a parent AND a worker, and `--max-old-space-size`
        // arrives via NODE_OPTIONS, so BOTH inherit it — the effective
        // ceiling doubles.
        //
        // CI kept the 8192 that was chosen for one heap, so the real ceiling
        // silently became 16 GB on a 16 GB runner. In-job sampling caught it:
        // 15783 MB used / 206 MB available at peak, on a run that PASSED.
        // That is what produced the intermittent silent build cancellations
        // (kernel OOM-kill -> "signal: SIGKILL" -> "operation was canceled").
        // ci.yml now sets 6144 per process (~12 GB across two heaps).
        //
        // So do NOT read "6144 is a deterministic V8 OOM" as still binding.
        // It was true for ONE heap doing all three compilations.
        //
        // ── 2026-09-13: TURNED OFF AGAIN, because the CONSTRAINT MOVED ──
        //
        // Everything above is still true about the constraint it was written
        // for. That constraint was PER-PROCESS: one heap hit a V8 ceiling, and
        // splitting the compile was the only lever that reduced demand rather
        // than moving it. Correct then.
        //
        // The binding constraint is now TOTAL, and splitting makes that worse.
        // `--max-old-space-size` arrives via NODE_OPTIONS and BOTH processes
        // inherit it, so two heaps may claim 2x the ceiling on one 16 GB
        // runner. Measured on #2502, both ends, on current code:
        //
        //   7168 x 2 = 14 GB allowance -> kernel OOM-kill. `E2E bundle`'s own
        //     sampler on a run that PASSED: 15625 MB used / 363 MB available.
        //     A 2.3% margin decided per job by luck; `Build` lost it six times
        //     while `E2E bundle` won it.
        //
        //   6144 x 2 = 12 GB allowance -> the WORKER's single compilation now
        //     needs more than 6144 on its own:
        //       Mark-Compact 6038.1 (6160.5) -> 6035.2 (6155.0) MB
        //       FATAL ERROR: Ineffective mark-compacts near heap limit
        //     and it took `E2E bundle` down with it.
        //
        // So the floor (one compilation) has risen above half the ceiling (what
        // two heaps may share). No per-process number satisfies both, which is
        // why this is a structural change and not another retune.
        //
        // One heap at 12288 claims LESS in total than two at 7168 (12 GB vs
        // 14 GB) and leaves ~4 GB on the runner — the same headroom the
        // 6144 x 2 configuration was chosen for, but all of it available to the
        // accumulated union this comment describes, instead of stranded in a
        // second heap that cannot lend it.
        //
        // If the union does exceed 12288, the failure is LOUD and deterministic
        // (`SIGABRT` + a V8 stack), never the silent kernel kill — and `Build`
        // now prints its own memory curve, so the next reader gets numbers.
        webpackBuildWorker: false,
        // optimizePackageImports remains experimental in Next 15.
        // Barrel/submodule packages — let Next rewrite imports to the
        // specific entry points so unused code tree-shakes out of the
        // initial chunks (faster time-to-interactive on chart/list pages).
        optimizePackageImports: [
            'lucide-react',
            // Local glyph barrel — `index.ts` re-exports one small module per
            // glyph (each a lucide-react icon under the product's local name,
            // #5772) via `export *`. Listing it here lets Next
            // rewrite `import { X } from '@inflect/ui/components/ui/icons/glyphs'`
            // to the specific icon module, so an unused icon never lands in
            // a page chunk. The icon-import-discipline guard keeps every
            // consumer on the named-import form this optimization needs.
            //
            // Moved out of `src/` at #3046 step 2b: the barrel now lives in the
            // workspace package, so the specifier is the package subpath rather
            // than the `@/` alias. The guard asserts this file names it, which is
            // what stops the entry silently pointing at a path nothing imports.
            '@inflect/ui/components/ui/icons/glyphs',
            '@tanstack/react-query',
            // Charting — visx submodules + motion load eagerly via the
            // chart components on dashboard / risks / assets / etc.
            'motion',
            '@visx/shape',
            '@visx/scale',
            '@visx/curve',
            '@visx/gradient',
            '@visx/group',
            '@visx/responsive',
            '@visx/text',
            '@visx/tooltip',
            '@visx/axis',
            '@visx/event',
        ],
    },
    async headers() {
        return [
            {
                // Apply these headers to all routes globally.
                // NOTE: Content-Security-Policy is set dynamically in middleware.ts
                // (per-request nonce) and is NOT included here.
                source: '/(.*)',
                headers: [
                    {
                        key: 'X-Content-Type-Options',
                        value: 'nosniff',
                    },
                    {
                        key: 'Referrer-Policy',
                        value: 'strict-origin-when-cross-origin',
                    },
                    {
                        key: 'X-Frame-Options',
                        value: 'DENY',
                    },
                    {
                        key: 'Permissions-Policy',
                        value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
                    },
                    {
                        key: 'Cross-Origin-Opener-Policy',
                        value: 'same-origin',
                    },
                    {
                        key: 'Cross-Origin-Resource-Policy',
                        value: 'same-origin',
                    },
                    {
                        // Note: Only add max-age and preload if you guarantee HTTPS.
                        key: 'Strict-Transport-Security',
                        value: process.env.NODE_ENV === 'production' 
                            ? 'max-age=31536000; includeSubDomains; preload' 
                            : 'max-age=0',
                    },
                ],
            },
        ];
    },
};

/** @type {import('next').NextConfig} */
const nextConfig = {
    ...defaultOptions,
    // When the deploy sits behind a CDN (CloudFront — see docs/cdn.md),
    // ASSET_PREFIX is set to the CDN domain so the HTML emits CDN-hosted
    // URLs for /_next/static/*. Unset in dev + on the bare-VM deploy,
    // where assets are served from the origin directly.
    assetPrefix: process.env.ASSET_PREFIX || undefined,
    // Drop the default `X-Powered-By: Next.js` response header — version/
    // tech fingerprinting aids attackers and adds no value. Closes the
    // nightly ZAP baseline finding 10037 (Server Leaks Information via
    // "X-Powered-By"). See docs/dast.md.
    // ── Image optimizer: OFF ────────────────────────────────────────
    //
    // `/_next/image` fetches a same-origin URL and runs the bytes through
    // Next's VENDORED copy of `image-size`
    // (node_modules/next/dist/compiled/image-size), which carries the ICNS,
    // JXL and HEIF parsers covered by GHSA-w3rx-r6r6-pgpr and
    // GHSA-5p2g-fcmc-qvqq — two HIGH denial-of-service advisories with no
    // published fix (image-size 2.0.2 is simultaneously the newest release
    // and inside the vulnerable range).
    //
    // That copy is bundled into Next's dist rather than resolved through the
    // lockfile, so npm audit and Dependabot cannot see it and neither can the
    // exemption in security/audit-allowlist.json, which covers only the
    // pptxgenjs edge. Before this flag the route answered 200 in production
    // and was excluded from the middleware matcher (src/middleware.ts), so it
    // was reachable without authentication or rate limiting.
    //
    // Turning it off costs nothing: this codebase renders ZERO <Image>
    // components. Every image site deliberately uses a plain <img>, each with
    // a written eslint-disable explaining why next/image does not fit
    // (runtime tenant-scoped /api URLs, blob previews, unknown dimensions).
    //
    // The guard is exact rather than incidental — next-server.js does
    // `if (imagesConfig.loader !== 'default' || imagesConfig.unoptimized) {
    //   await this.render404(req, res); return true; }`
    // BEFORE validateParams, before the upstream fetch, and before image-size
    // sees a byte.
    //
    // Locked by tests/guardrails/next-image-optimizer-disabled.test.ts. If you
    // need next/image, removing this flag re-opens a known-vulnerable parser
    // to unauthenticated traffic — read that test before you do.
    images: { unoptimized: true },

    poweredByHeader: false,
    // Use a separate build directory for E2E tests to avoid .next cache
    // contention when multiple dev servers run concurrently.
    ...(process.env.NEXT_TEST_MODE ? { distDir: '.next-test' } : {}),
    eslint: {
        // Lint runs separately in CI (npm run lint). Don't block builds.
        ignoreDuringBuilds: true,
    },
    typescript: {
        // TS errors are checked separately. Don't block production builds.
        ignoreBuildErrors: true,
    },
};
const baseConfig = withNextIntl(nextConfig);
const analyzedConfig = withBundleAnalyzer(baseConfig);

/**
 * WHAT A LAYOUT LOADS, NO PAGE UNDER IT LOADS AGAIN. Webpack moves a module to a
 * shared chunk only with others that together weigh 20 KB, so a small one that
 * everything uses (the date formats, a heading, `cn`) stays copied in the entry
 * of each page and in each shared chunk: 26 KB gzipped of an average route were
 * second copies on 23 December 2026. A page always comes with its layouts. So a
 * module that a layout holds goes to one chunk of that layout, whatever its size,
 * and the entries under the layout leave it out. An entry elsewhere is not asked
 * for that chunk, so no page downloads something new by it.
 *
 * A new layout with much code of its own belongs in this list, a parent before
 * its child.
 */
const LAYOUTS = ['app/', 'app/t/[tenantSlug]/(app)/', 'app/org/[orgSlug]/'];
const layoutGroups = Object.fromEntries(
    LAYOUTS.map((directory, n) => [
        `layout${n}`,
        {
            name: `layout-${n}`,
            // An unnamed chunk is one that a page loads later, by when the root layout is there.
            chunks: (chunk) => (chunk.name ? chunk.name.startsWith(directory) : n === 0),
            test: (module, { chunkGraph }) =>
                !module.type.startsWith('css') && [...chunkGraph.getModuleChunksIterable(module)].some((chunk) => chunk.name === `${directory}layout`),
            minChunks: 2,
            // The outermost layout first: what it holds, an inner one need not.
            priority: 20 - n,
            enforce: true,
        },
    ]),
);

/**
 * A ROUTE HANDLER'S CLIENT CHUNK IS COMPARED WITH NO OTHER. Next makes one for each
 * of them, all but empty, and no browser ever asks for one. Webpack notes in every
 * chunk which others it holds whole, and these 2,000 hold each other: it compared
 * each with each, for 95 seconds of every build, and wrote the numbers of all the
 * others into each file, 24 MB in all, and into the script of six layouts too
 * (docs/implementation-notes/2027-01-02-build-time.md). The chunks of pages,
 * layouts and what they load later are still compared.
 */
const ROUTE_HANDLER = /^app\/(.*\/)?route$/;
const routeHandlersStandAlone = {
    apply(compiler) {
        compiler.hooks.compilation.tap('RouteHandlersStandAlone', (compilation) => {
            compilation.hooks.optimizeChunkIds.intercept({
                register: (tap) =>
                    tap.name === 'FlagIncludedChunksPlugin'
                        ? { ...tap, fn: (chunks) => tap.fn([...chunks].filter((chunk) => !ROUTE_HANDLER.test(chunk.name || ''))) }
                        : tap,
            });
        });
    },
};

/**
 * THE ANALYZER RUNS ON THE CLIENT COMPILATION ONLY.
 *
 * `@next/bundle-analyzer` installs its plugin from a `webpack(config, options)`
 * hook and keys `reportFilename` on `options.nextRuntime`, so wrapping the
 * whole config installs THREE plugin instances — one per compilation. Next
 * compiles them in the order server, edge-server, client
 * (next/dist/build/webpack-build/index.js), and each instance calls
 * `stats.toJson()` plus `getViewerData()` on `compiler.hooks.done`, holding the
 * full module graph for that compilation live at once.
 *
 * So the SERVER pass runs first and is what exhausts the heap — before the
 * client report, the only one anyone reads, is ever produced. Measured locally
 * on 2026-08-29 at a 13000 MB ceiling: 13.87 GB peak RSS, killed ~6 minutes
 * after the server output stopped growing, with `.next/server` complete and no
 * `.next/static` and no `.next/analyze` written at all.
 *
 * `nodejs.html` and `edge.html` have no consumer in this repo and have not been
 * produced since 2026-08-24; the workflow uploads `.next/analyze/*.html` and
 * the budget it protects is the per-route First Load JS check, which is client.
 *
 * PRODUCTION OUTPUT IS UNCHANGED. With ANALYZE unset the factory returns its
 * input by identity (`if (!enabled) return nextConfig`), so `analyzedConfig`
 * IS `baseConfig` and this wrapper is a strict pass-through. `nextConfig` has
 * no `webpack` hook of its own — the one on `baseConfig` comes from
 * next-intl — so delegating preserves it, and `webpackBuildWorker` is
 * untouched.
 */
module.exports = {
    ...analyzedConfig,
    webpack(config, options) {
        // `nextRuntime` is undefined for the client compilation and 'nodejs' /
        // 'edge' for the others — the same discriminator the analyzer itself
        // uses to name its reports.
        const target = options.nextRuntime ? baseConfig : analyzedConfig;
        const out = typeof target.webpack === 'function' ? target.webpack(config, options) : config;
        // NO PERSISTENT WEBPACK CACHE IN A PRODUCTION BUILD. Next gives every
        // compilation a filesystem cache with `maxMemoryGenerations: Infinity`
        // and writes it when the compiler closes. Nothing reads it: CI has not
        // restored it since #2753 (restoring it cost 7.2 GB), the Docker build
        // deletes it on the same line it builds (#6178), and the uploaded build
        // artifact excludes it. Writing it was the build's peak, measured on
        // 2026-12-14 on main at 1,117 routes:
        //     cache on    peak used 11937 MB   next-build 11231 MB   352 s
        //     cache off   peak used  8595 MB   next-build  6753 MB   258 s
        // The server compilation itself peaks at about 5.9 GB; serialising its
        // 3.9 GB cache in `webpack-close` held 51 s and another ~5 GB on top,
        // and the cache grew with every route. The emitted output is the same
        // (see docs/implementation-notes/2026-12-14-build-memory-no-persistent-cache.md).
        // `next dev` keeps its cache: `options.dev` is true there.
        if (!options.dev) out.cache = false;
        // MORE SHARED CHUNKS A PAGE, SO THAT LESS IS DOWNLOADED TWICE. Next lets
        // a page's entry start with 25 script files. Half of this product's page
        // entries are at that number, and there webpack stops sharing: each
        // module it would still have moved to a shared chunk stays, copied, in
        // the entry of every page that uses it. A route loads its layouts' and
        // its parent pages' entries too, so it loads some of those copies twice
        // (popover, dialog, the date formats: 38 to 77 KB gzipped on the five
        // routes measured on 22 December 2026, 29 to 53 KB with 40), and which
        // ones changed with every page added
        // anywhere: the PM module's pages moved routes outside it by up to
        // 14.5 KB with none of its code in them. 40 leaves room; a route starts
        // with about four files more, which HTTP/2 carries on one connection.
        // The First Load JS budgets hold the result
        // (tests/guardrails/bundle-size-budget.test.ts).
        const split = out.optimization && out.optimization.splitChunks;
        if (!options.dev && !options.isServer && split) {
            split.maxInitialRequests = 40;
            split.cacheGroups = { ...split.cacheGroups, ...layoutGroups };
        }
        if (!options.dev && !options.isServer && out.plugins) out.plugins.push(routeHandlersStandAlone);
        // NO FILE NAME THAT READS AS A CARD NUMBER. The hash in the name of a script
        // or a style sheet is 16 hexadecimal digits by default, and in a build of
        // 2,800 files one or two of them hold twelve or more decimal digits in a row
        // that pass the check of a payment card's number (`46015-502962154287c168.js`).
        // Every page names its scripts, so whatever looks for card numbers in what is
        // sent out reports them: our own nightly security scan as a High (#6879), and
        // a customer's filter. The shortest card number has twelve digits; eleven
        // characters (44 bits) still tell the files of any two builds apart.
        if (!options.dev && !options.isServer && out.output) out.output.hashDigestLength = 11;
        return out;
    },
};
