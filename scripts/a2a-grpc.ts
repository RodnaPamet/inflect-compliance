/**
 * THE A2A gRPC LISTENER'S PROCESS (#6124, owner decision 2026-12-06: its own
 * container, `a2a-grpc` in `deploy/docker-compose.prod.yml`).
 *
 *   node dist/a2a-grpc.mjs        (production image; built by build-worker.mjs)
 *   node --import tsx scripts/a2a-grpc.ts
 *
 * It runs the SAME inbound core the web tier runs for the JSON-RPC and REST
 * doors (`handleInboundA2a`), so it is wired the way `src/instrumentation.ts`
 * wires the web tier: the production fail-fasts (Redis, the encryption key and
 * its sentinel), telemetry and Sentry, the integration providers, the
 * automation bus in its web role, the RLS tripwire, the mailer, and the
 * graceful-shutdown handlers. A run a host consumer starts here is the run it
 * would have started over HTTP.
 *
 * Plaintext HTTP/2 on `A2A_GRPC_PORT` (default 50051), inside the compose
 * network only: Caddy terminates TLS at the public origin.
 */
import 'dotenv/config';

import { createProcessLogger } from '../src/lib/observability/process-logger';
import { SHUTDOWN_TOTAL_CEILING_MS } from '../src/lib/observability/shutdown-budget';

const log = createProcessLogger('a2a-grpc');

async function main(): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
        if (!process.env.REDIS_URL) {
            // A host consumer's reasoning run is queued, and the web tier refuses
            // to start without Redis for the same reason.
            log.fatal('[startup] FATAL: REDIS_URL is required in production.');
            process.exit(1);
        }
        const { checkProductionEncryptionKey, runEncryptionSentinel } = await import(
            '../src/lib/security/startup-encryption-check'
        );
        const config = checkProductionEncryptionKey(process.env);
        if (!config.ok) {
            log.fatal('[startup] FATAL: ' + config.reason);
            process.exit(1);
        }
        const sentinel = await runEncryptionSentinel();
        if (!sentinel.ok) {
            log.fatal('[startup] FATAL: ' + sentinel.reason);
            process.exit(1);
        }
        log.info('encryption key check passed (presence + sentinel round-trip)');
    }

    const { initTelemetry } = await import('../src/lib/observability/instrumentation');
    const { initSentry } = await import('../src/lib/observability/sentry');
    await initTelemetry();
    initSentry();
    const { initMailerFromEnv } = await import('../src/lib/mailer');
    initMailerFromEnv();
    const { installAutomationBusDispatcher } = await import('../src/app-layer/automation/bus-bootstrap');
    // 'web': this process answers requests, as the web tier does, so the bus
    // follows AUTOMATION_WEB_EVENTS_ENABLED here too (bus-bootstrap.ts).
    installAutomationBusDispatcher('web');
    await import('../src/app-layer/integrations/bootstrap');
    const { installRlsTripwire } = await import('../src/lib/db/rls-middleware');
    const { prisma } = await import('../src/lib/prisma');
    installRlsTripwire(prisma);
    const { installShutdownHandlers } = await import('../src/lib/observability/shutdown');
    installShutdownHandlers();

    const { A2A_GRPC_DEFAULT_PORT, bindA2aGrpcServer, createA2aGrpcServer } = await import(
        '../src/lib/agentic/a2a/grpc-server'
    );
    const port = process.env.A2A_GRPC_PORT ? Number(process.env.A2A_GRPC_PORT) : A2A_GRPC_DEFAULT_PORT;
    const server = createA2aGrpcServer();
    const bound = await bindA2aGrpcServer(server, port);
    log.info({ port: bound }, 'a2a grpc listener started');

    // On SIGTERM: stop taking calls and let those in flight finish, while
    // `installShutdownHandlers` drains audit streams, pauses this process's
    // runs and closes open A2A streams (which ends their gRPC streams). Then
    // exit, inside the container's grace period: unlike `next start`, nothing
    // else owns this process's lifecycle.
    const stop = (signal: string) => {
        log.info({ signal }, 'a2a grpc listener stopping');
        const exitAt = setTimeout(() => process.exit(0), SHUTDOWN_TOTAL_CEILING_MS);
        exitAt.unref();
        const force = setTimeout(() => server.forceShutdown(), SHUTDOWN_TOTAL_CEILING_MS / 2);
        force.unref();
        server.tryShutdown(() => {
            clearTimeout(force);
            log.info('a2a grpc listener stopped');
        });
    };
    process.once('SIGTERM', () => stop('SIGTERM'));
    process.once('SIGINT', () => stop('SIGINT'));
}

main().catch((err: unknown) => {
    log.fatal({ error: err instanceof Error ? err.message : String(err) }, '[startup] FATAL: a2a grpc listener did not start');
    process.exit(1);
});
