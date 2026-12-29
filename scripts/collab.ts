/**
 * The PM module's collaboration server: its standalone process entrypoint
 * (Islestone module A25; Islestone's `scripts/collab.ts`, sub-phase 4.1b, same
 * licensor; its owner decisions 357 to 363).
 *
 *   node dist/collab.mjs              (the `collab` service; built by build-worker.mjs)
 *   npm run collab                    (tsx, from source)
 *
 * Runs Hocuspocus (`src/lib/pm/collab/server.ts`) on its public WebSocket port
 * (`COLLAB_PORT`, which Caddy routes `/collab` to) and the private HTTP port
 * (`COLLAB_INTERNAL_PORT`: the app's signed writes and the healthcheck), and
 * listens for the module's change notices on Redis. One instance: documents
 * are held in memory (decision 359), so the service never has a second
 * replica.
 *
 * It refuses to start without Redis and without the app's origin and, in
 * production, without the field-encryption key: it writes the encrypted page
 * state. On SIGTERM it stops taking upgrades, stores every page with pending
 * changes and closes its connections within `SHUTDOWN_COLLAB_STORE_MS`, then
 * drains its audit stream and telemetry; editors reconnect to the next
 * container and send again what was not acknowledged.
 */
import 'dotenv/config';

import { parseAuditEditionHosts } from '../src/lib/edition/brand';
import { parseAppHosts } from '../src/lib/http/own-hosts';
import { createProcessLogger } from '../src/lib/observability/process-logger';
import { SHUTDOWN_AUDIT_FLUSH_MS, SHUTDOWN_COLLAB_STORE_MS, SHUTDOWN_OTEL_MS } from '../src/lib/observability/shutdown-budget';

const log = createProcessLogger('collab');

const PORT = Number(process.env.COLLAB_PORT || 1234);
const INTERNAL_PORT = Number(process.env.COLLAB_INTERNAL_PORT || 1235);

/** The origins the app is served at: what a browser's upgrade must name. The configured URLs name one host; `APP_HOSTS` and `AUDIT_EDITION_HOSTS` name the others Caddy serves the same app on. */
function appOrigins(): string[] {
    const named = [process.env.APP_URL, process.env.AUTH_URL, process.env.NEXTAUTH_URL].filter((u): u is string => !!u);
    if (named.length === 0) return [];
    const listed = [...parseAppHosts(process.env.APP_HOSTS), ...parseAuditEditionHosts(process.env.AUDIT_EDITION_HOSTS)];
    return [...new Set([...named.map((u) => new URL(u).origin), ...listed.map((host) => `https://${host}`)])];
}

async function main(): Promise<void> {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) throw new Error('REDIS_URL is not set.');
    const allowedOrigins = appOrigins();
    if (allowedOrigins.length === 0) throw new Error("none of APP_URL, AUTH_URL and NEXTAUTH_URL is set: upgrades are admitted from the app's own origin only.");
    if (process.env.NODE_ENV === 'production') {
        const { checkProductionEncryptionKey, runEncryptionSentinel } = await import('../src/lib/security/startup-encryption-check');
        const config = checkProductionEncryptionKey(process.env);
        if (!config.ok) throw new Error(config.reason);
        const sentinel = await runEncryptionSentinel();
        if (!sentinel.ok) throw new Error(sentinel.reason);
        log.info('encryption key check passed (presence + sentinel round-trip)');
    }

    const { initTelemetry, shutdownTelemetry } = await import('../src/lib/observability/instrumentation');
    const { initSentry } = await import('../src/lib/observability/sentry');
    await initTelemetry();
    initSentry();
    const { installRlsTripwire } = await import('../src/lib/db/rls-middleware');
    const { prisma } = await import('../src/lib/prisma');
    installRlsTripwire(prisma);

    const { createCollabServer } = await import('../src/lib/pm/collab/server');
    const { createInternalServer } = await import('../src/lib/pm/collab/internal-server');
    const { subscribeToChangeNotices } = await import('../src/lib/pm/live/notice-subscriber');

    const collab = createCollabServer({ allowedOrigins, port: PORT });
    const internal = createInternalServer(collab);
    await collab.server.listen();
    await new Promise<void>((resolve, reject) => {
        internal.once('error', reject);
        internal.listen(INTERNAL_PORT, resolve);
    });
    const notices = subscribeToChangeNotices(redisUrl, (tenantId, notice) => void collab.handleNotice(tenantId, notice), {
        connectionName: 'inflect-pm-collab',
        component: 'pm-collab',
    });
    // A page opens without the subscription: the token refresh re-checks every
    // connection within its minute whatever Redis does.
    notices.ready.catch((err: unknown) => {
        log.warn({ err: err instanceof Error ? err.message : String(err) }, 'change notices not subscribed');
    });
    log.info({ port: PORT, internalPort: INTERNAL_PORT, origins: allowedOrigins }, 'collaboration server listening');

    const within = (ms: number, work: Promise<unknown>) => Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, ms))]);
    let stopping = false;
    const stop = async (signal: string) => {
        if (stopping) return;
        stopping = true;
        log.info({ signal }, 'storing pages and closing connections');
        try {
            await within(
                SHUTDOWN_COLLAB_STORE_MS,
                (async () => {
                    await notices.close();
                    await collab.stop();
                    await new Promise<void>((resolve) => internal.close(() => resolve()));
                })(),
            );
            const { flushAllAuditStreams } = await import('../src/app-layer/events/audit-stream');
            await within(SHUTDOWN_AUDIT_FLUSH_MS, flushAllAuditStreams().catch(() => undefined));
            await shutdownTelemetry(SHUTDOWN_OTEL_MS).catch(() => undefined);
            log.info('collaboration server stopped');
            process.exit(0);
        } catch (err) {
            log.error({ err: err instanceof Error ? err.message : String(err) }, 'error while stopping');
            process.exit(1);
        }
    };
    process.once('SIGTERM', () => void stop('SIGTERM'));
    process.once('SIGINT', () => void stop('SIGINT'));
}

main().catch((err: unknown) => {
    log.fatal({ err: err instanceof Error ? err.message : String(err) }, '[startup] FATAL: the collaboration server did not start');
    process.exit(1);
});
