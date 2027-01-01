/**
 * BullMQ Worker — Standalone Process Entrypoint
 *
 * Processes async jobs from the `inflect-jobs` queue, and from the CRM and ERP
 * jobs' own queue when the operator uses one (`queue-routing.ts`).
 * Runs independently of the Next.js web server.
 *
 * Usage:
 *   npx tsx scripts/worker.ts
 *   # or in production:
 *   node --import tsx scripts/worker.ts
 *
 * Architecture:
 *   - Creates its own Redis connection (not the app singleton)
 *   - Registers processors for each typed job name
 *   - Delegates to existing business logic functions (preserving observability)
 *   - Graceful shutdown on SIGTERM/SIGINT
 *   - Structured logging via Pino
 *
 * @module scripts/worker
 */
import 'dotenv/config';
// OTel init + the job-trace seam are imported up front. `initTelemetry`
// is invoked in `bootstrap()` BEFORE the `new Worker(...)` below — the
// web tier inits OTel via `src/instrumentation.ts`, but the worker is a
// separate process that never loads that hook, so without this its job
// execution would be invisible to Tempo.
import { initTelemetry, shutdownTelemetry } from '../src/lib/observability/instrumentation';
import {
    startQueueDepthReporting,
    stopQueueDepthReporting,
} from '../src/lib/observability/metrics';
import { pauseInFlightRuns } from '../src/lib/agentic/in-flight-runs';
import { SHUTDOWN_PAUSE_RUNS_MS } from '../src/lib/observability/shutdown-budget';
import {
    runJobInTraceContext,
    readTraceCarrier,
    stripTraceCarrier,
} from '../src/lib/observability/job-trace';
import { Worker, Job, Queue, UnrecoverableError } from 'bullmq';
import Redis from 'ioredis';

import { beat, heartbeatKeyOf } from '../src/app-layer/jobs/worker-heartbeat';
import { putJobBack } from '../src/app-layer/jobs/put-back';
import { moduleQueueIsOn, workerQueuesFor, type JobQueueName } from '../src/app-layer/jobs/queue-routing';
import { announceWorkerStopping } from '../src/app-layer/jobs/worker-stopping';
import { createProcessLogger } from '../src/lib/observability/process-logger';
import { jobPayloadLogFields } from '../src/lib/observability/job-payload-log';
import {
    QUEUE_NAME,
    type JobName,
} from '../src/app-layer/jobs/types';
import { registerSchedules } from '../src/app-layer/jobs/register-schedules';
import { SCHEDULED_JOBS } from '../src/app-layer/jobs/schedules';

// ─── Standalone logger ───

// Every line carries `requestId`, which is what the VM's Ops Agent keys on to
// ship it to Cloud Logging (#5022).
const log = createProcessLogger('worker');

// ─── Redis connection ───

const REDIS_URL = process.env.REDIS_URL;
if (!REDIS_URL) {
    log.fatal('REDIS_URL is not set. Cannot start worker.');
    process.exit(1);
}

// The queues this process serves: the one main queue unless the operator says
// otherwise. A value it cannot read stops it here, before it serves anything.
const servedQueues: readonly JobQueueName[] = (() => {
    try {
        return workerQueuesFor(process.env.WORKER_QUEUE, moduleQueueIsOn(process.env.MODULE_JOB_QUEUE_ENABLED));
    } catch (err) {
        log.fatal('[startup] FATAL: ' + (err instanceof Error ? err.message : String(err)));
        process.exit(1);
    }
})();

// ─── GAP-03: production encryption-key fail-fast ───────────────────
//
// The Next.js server runs this check via `src/instrumentation.ts`,
// but BullMQ workers are a separate process — they bootstrap straight
// from this file and never load the instrumentation hook. Without a
// mirror check here, a worker process can boot in production with no
// encryption key, sit idle, and crash on the FIRST job that touches
// an encrypted column (Finding.description, Risk.treatmentNotes,
// PolicyVersion.contentText, …). Same blast-radius as the lazy-throw
// failure mode the audit flagged on the web tier, just shifted to
// background processing.
//
// Imports are dynamic so the worker doesn't pull the encryption
// module unless we're in production.
if (process.env.NODE_ENV === 'production') {
    (async () => {
        const { checkProductionEncryptionKey, runEncryptionSentinel } =
            await import('../src/lib/security/startup-encryption-check');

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

        // The worker fetches the PM module's inbound email (Islestone module
        // A9c): refuse the switch without the provider's credentials.
        const { checkProductionPmIntakeEmail } = await import('../src/lib/security/startup-pm-intake-email-check');
        const inboundEmail = checkProductionPmIntakeEmail(process.env);
        if (!inboundEmail.ok) {
            log.fatal('[startup] FATAL: ' + inboundEmail.reason);
            process.exit(1);
        }

        // The worker runs the PM module's calendar sync (Islestone module
        // A18a): refuse the switch without a provider's credentials.
        const { checkProductionPmCalendarSync } = await import('../src/lib/security/startup-pm-calendar-sync-check');
        const calendarSync = checkProductionPmCalendarSync(process.env);
        if (!calendarSync.ok) {
            log.fatal('[startup] FATAL: ' + calendarSync.reason);
            process.exit(1);
        }

        // The worker calls Slack for the PM module (Islestone module A38b):
        // refuse the switch without the Slack app's values.
        const { checkProductionPmSlack } = await import('../src/lib/security/startup-pm-slack-check');
        const pmSlack = checkProductionPmSlack(process.env);
        if (!pmSlack.ok) {
            log.fatal('[startup] FATAL: ' + pmSlack.reason);
            process.exit(1);
        }

        // The worker checks the PM module's files (Islestone module A31a):
        // refuse the switch without a store, a scanner or a staging directory.
        const { checkProductionPmFiles } = await import('../src/lib/security/startup-pm-files-check');
        const pmFiles = checkProductionPmFiles(process.env);
        if (!pmFiles.ok) {
            log.fatal('[startup] FATAL: ' + pmFiles.reason);
            process.exit(1);
        }

        // The worker reads the files imports wait on (Islestone module A39a).
        const { checkProductionPmImports } = await import('../src/lib/security/startup-pm-imports-check');
        const pmImports = checkProductionPmImports(process.env);
        if (!pmImports.ok) {
            log.fatal('[startup] FATAL: ' + pmImports.reason);
            process.exit(1);
        }

        // The worker rebuilds the PM module's search vectors (Islestone module
        // A11a): refuse a database without their configuration, only while a
        // workspace holds the module.
        const { checkProductionPmSearch } = await import('../src/lib/security/startup-pm-search-check');
        const pmSearch = await checkProductionPmSearch(process.env);
        if (!pmSearch.ok) {
            log.fatal('[startup] FATAL: ' + pmSearch.reason);
            process.exit(1);
        }

        log.info('encryption key check passed (presence + sentinel round-trip)');
    })();
}

function createWorkerConnection(): Redis {
    return new Redis(REDIS_URL!, {
        maxRetriesPerRequest: null,
        protocol: 2,
        enableReadyCheck: true,
        connectTimeout: 10000,
        connectionName: 'inflect-worker',
    });
}

// ═══════════════════════════════════════════════════════════════════
// Job Processing — Executor Registry Delegation
//
// All job dispatch is handled by the executor registry in the
// app-layer. The worker simply delegates to it. Adding a new job
// only requires registering it in executor-registry.ts — no
// worker changes needed.
//
// The registry is imported lazily (dynamic import) so that Prisma
// and other heavy modules are only loaded when the first job runs.
// ═══════════════════════════════════════════════════════════════════

// ─── Worker Bootstrap ───

log.info({ queueName: servedQueues.join(', '), redisUrl: REDIS_URL.replace(/\/\/.*@/, '//***@') }, 'starting worker');

// Wire the automation bus to BullMQ so any domain event emitted from
// inside a job (e.g. a usecase running inside a scheduled sweep)
// fans back into the dispatch queue. Safe to call before executors
// register — the bus accepts a dispatcher at any point.
(async () => {
    const { installAutomationBusDispatcher } = await import(
        '../src/app-layer/automation/bus-bootstrap'
    );
    // Register all integration providers process-wide (worker tier) so
    // scheduled checks + sync jobs can resolve providers by automation key.
    await import('../src/app-layer/integrations/bootstrap');
    const { startIntegrationFreshnessReporting } = await import('../src/lib/observability/integration-metrics');
    startIntegrationFreshnessReporting();
    const { installRlsTripwire } = await import(
        '../src/lib/db/rls-middleware'
    );
    const { prisma } = await import('../src/lib/prisma');
    // 'worker': never gated by AUTOMATION_WEB_EVENTS_ENABLED (bus-bootstrap.ts).
    installAutomationBusDispatcher('worker');
    installRlsTripwire(prisma);
    // Swap the mailer to SMTP when configured — the worker runs the
    // notification outbox + digests, which send email. Without this the
    // worker stays on the console sink and those emails never deliver.
    const { initMailerFromEnv } = await import('../src/lib/mailer');
    initMailerFromEnv();
    log.info('automation bus dispatcher + RLS tripwire + mailer installed');
})();

// The Workers (one per queue served) and their Redis connection are created inside bootstrap()
// (below) so OTel is initialised before the first job runs. Declared at
// module scope so the graceful-shutdown handler can close them.
let connection: Redis | undefined;
const workers: Worker[] = [];
// The queues the `job.queue.depth` gauge reads. See bootstrap().
const depthQueues: Queue[] = [];

// ─── Boot-time schedule self-registration (item 28) ───
//
// A running worker must ALWAYS imply the repeatable cron schedules
// exist. Previously the deploy relied solely on the one-shot
// `scripts/scheduler.ts` running before the worker
// (`node scheduler && node worker`); if that step was skipped or the
// VM's hand-managed compose drifted off it, the repeatable jobs were
// never registered and nothing ever enqueued the daily
// `task-due-notification` scan — the in-app deadline reminders
// silently never fired. `upsertJobScheduler` is idempotent, so
// registering here on every boot is safe and removes that single
// point of failure. Failure-soft: a registration error is logged but
// must NOT stop the worker from coming up to drain already-enqueued
// jobs (the standalone scheduler step is still the explicit path).
//
// Since #2497 this also SWEEPS schedulers this app defines but no longer
// schedules, so every worker boot is a reconciliation and not only an
// upsert. The sweep never touches an id this codebase does not define, and
// it fails open — it logs and leaves orphans in place rather than making
// the registration below look like it failed. See
// `src/app-layer/jobs/register-schedules.ts`.
//
// The registration opens its own Redis connection and must quit it.
// `schedulerQueue.close()` does not: BullMQ treats an ioredis instance it is
// handed as shared and leaves it open, so the connection otherwise stayed
// open, idle, for the life of the worker.
//
// Every schedule lives on the main queue, so a worker serving only CRM and ERP
// jobs leaves them to the one that serves it.
(async () => {
    if (!servedQueues.includes(QUEUE_NAME)) return;
    const schedulerConnection = createWorkerConnection();
    const schedulerQueue = new Queue(QUEUE_NAME, { connection: schedulerConnection });
    try {
        const count = await registerSchedules(schedulerQueue, log);
        log.info({ count }, 'repeatable schedules registered on worker boot');
    } catch (err) {
        log.error(
            { err: err instanceof Error ? err.message : String(err) },
            'failed to register repeatable schedules on boot — cron jobs may not fire until the scheduler step runs',
        );
    } finally {
        await schedulerQueue.close().catch(() => {});
        await schedulerConnection.quit().catch(() => {});
    }
})();

// ═══════════════════════════════════════════════════════════════════
// Worker bootstrap.
//
// OTel MUST be initialised before the Worker starts processing jobs so
// the job-execution spans (and the usecase/repository spans nested
// under them) export to Tempo. `initTelemetry()` is a fast no-op when
// `OTEL_ENABLED` is unset, so dev/test pay nothing.
// ═══════════════════════════════════════════════════════════════════
async function bootstrap(): Promise<void> {
    await initTelemetry();

    // Register the DAU/MAU observable gauges (business KPIs). The
    // callbacks read the cached snapshot the `dau-mau-aggregator` job
    // refreshes every 5 min — cheap at scrape time. Idempotent.
    // The PM module's weekly numbers (Islestone module 9.1) are reported from here too.
    const { startActiveUserGauges, startPmWeeklyGauges } = await import('../src/lib/observability/business-metrics');
    startActiveUserGauges();
    startPmWeeklyGauges();

    connection = createWorkerConnection();

    // Queue depth (`job.queue.depth`, exported as `job_queue_depth_ratio`).
    // A worker is the only long-running process that holds a queue, so it
    // reads the ones it serves.
    //
    // Here rather than earlier because the reader needs `connection`. Order
    // against initTelemetry() no longer matters: a gauge registered first is
    // moved onto the real meter provider when telemetry starts
    // (observable-registry.ts). With OTEL_ENABLED unset the gauge is a no-op
    // and its callback never runs, so nothing reads Redis.
    //
    // Each Queue rides on `connection` rather than opening its own: BullMQ
    // treats a passed ioredis instance as shared and leaves it open on
    // close(), so the quit in shutdown() still owns it. The cost is one
    // getJobCounts round trip per metric export (every 30s), each bounded
    // by QUEUE_DEPTH_READ_TIMEOUT_MS.
    for (const queueName of servedQueues) {
        const queueForDepth = new Queue(queueName, { connection });
        // A Queue with no 'error' listener prints every connection error to
        // stderr. The Worker's own 'error' handler below already reports Redis
        // trouble, so the telemetry reader keeps quiet about it.
        queueForDepth.on('error', (err) => {
            log.debug({ err: err instanceof Error ? err.message : String(err) }, 'queue-depth reader: redis error');
        });
        depthQueues.push(queueForDepth);
    }
    startQueueDepthReporting(() => depthQueues);

    for (const queueName of servedQueues) workers.push(serveQueue(queueName, connection));

    // The second queue has its own heartbeat, so it needs its own regular job:
    // without one a quiet worker would look dead.
    const moduleQueue = depthQueues.find((queue) => queue.name !== QUEUE_NAME);
    const healthCheck = SCHEDULED_JOBS.find((job) => job.name === 'health-check');
    if (moduleQueue && healthCheck) {
        await moduleQueue
            .upsertJobScheduler(healthCheck.name, { pattern: healthCheck.pattern }, { name: healthCheck.name, data: healthCheck.defaultPayload })
            .catch((err) => log.error({ err: err instanceof Error ? err.message : String(err) }, 'failed to schedule the second queue\'s health check'));
    }
}

/** One BullMQ Worker for one queue. Every queue is served the same way. */
function serveQueue(queueName: JobQueueName, redis: Redis): Worker {
    const worker = new Worker(
        queueName,
        async (job: Job, token?: string) => {
            const jobName = job.name as JobName;

            // Lazy-import the executor registry on first job
            const { executorRegistry } = await import('../src/app-layer/jobs/executor-registry');

            if (!executorRegistry.has(jobName)) {
                log.warn({ jobName, jobId: job.id }, 'no executor registered for job — skipping');
                return { skipped: true, reason: `no executor for "${jobName}"` };
            }

            // Extract the W3C trace carrier the web tier stashed at enqueue
            // time and run the job inside a span that is a child of the
            // originating HTTP-handler span. The carrier is stripped before
            // the payload reaches the executor (and before it is logged).
            const outcome = await runJobInTraceContext(
                readTraceCarrier(job.data),
                `execute ${jobName}`,
                {
                    'job.name': jobName,
                    'job.id': job.id ?? 'unknown',
                    'job.attempts': job.attemptsMade,
                    'messaging.system': 'bullmq',
                    'messaging.destination.name': queueName,
                    'messaging.operation': 'process',
                    'messaging.message.id': job.id ?? 'unknown',
                },
                async () => {
                    const startTime = performance.now();
                    const payload = stripTraceCarrier(job.data as Record<string, unknown>);

                    // NOT the whole payload (#5635): it ships to Cloud Logging and
                    // carries email addresses, remote issue bodies and entity
                    // titles. Flat, so pino's root-level redaction can see what
                    // does go out.
                    log.info(
                        { jobName, jobId: job.id, ...jobPayloadLogFields(payload) },
                        'processing job',
                    );

                    // GAP-22: forward the BullMQ Job's progress channel so
                    // executors that report mid-run progress (currently
                    // tenant-dek-rotation) surface it via `GET .../?jobId=…`
                    // without depending on bullmq from the executor side.
                    const result = await executorRegistry.execute(jobName, payload, {
                        updateProgress: (p) => job.updateProgress(p as object | number),
                        neverRanBefore: job.attemptsStarted <= 1 && job.stalledCounter === 0,
                    });
                    const durationMs = Math.round(performance.now() - startTime);

                    if (!result.success) {
                        log.error({
                            jobName,
                            jobId: job.id,
                            attemptsMade: job.attemptsMade,
                            durationMs,
                            errorMessage: result.errorMessage,
                        }, 'job processing failed');

                        // Thrown inside the trace span so it is marked ERROR
                        // and recorded, then re-thrown for BullMQ's retry.
                        //
                        // `noRetry` opts out of that retry. A revoked
                        // credential and a rate limit both FAIL, but retrying
                        // either in 5s is worse than not retrying: the first
                        // delays every other tenant in the fan-out, the second
                        // answers a throttle with three more full syncs.
                        // UnrecoverableError makes BullMQ record the failure
                        // and stop, leaving the next scheduled tick to retry.
                        const message = result.errorMessage || `Job "${jobName}" failed`;
                        throw result.noRetry ? new UnrecoverableError(message) : new Error(message);
                    }

                    log.info({
                        jobName,
                        jobId: job.id,
                        attemptsMade: job.attemptsMade,
                        durationMs,
                        itemsScanned: result.itemsScanned,
                        itemsActioned: result.itemsActioned,
                    }, result.putBackMs === undefined ? 'job processed successfully' : 'job waits for its turn');

                    return result;
                },
            );
            // Outside the span: waiting for a turn is no error.
            if (outcome.putBackMs !== undefined) await putJobBack(job, token, outcome.putBackMs, outcome.putBackWith);
            return outcome;
        },
        {
            connection: redis,
            // Agent runs hold at most three of them (`agent-run-places.ts`).
            concurrency: 5,
            limiter: {
                max: 50,
                duration: 60000,
            },
        },
    );

    // ─── Worker Events ───

    // The heartbeat, written from `completed` rather than a timer. A
    // `setInterval` keeps firing through a severed Redis connection and would
    // report a wedged worker as healthy — the precise gap #2745 is about,
    // reintroduced one layer down. Reaching here means the worker pulled a job
    // off the queue, ran it, and came back.
    worker.on('completed', () => {
        void beat(redis, Date.now, heartbeatKeyOf(queueName));
    });

    worker.on('ready', () => {
        log.info({
            queueName,
            note: 'Dispatch via executor-registry (lazy-loaded on first job)',
        }, 'worker ready — listening for jobs');
    });

    worker.on('failed', (job, error) => {
        log.error({
            jobName: job?.name,
            jobId: job?.id,
            attemptsMade: job?.attemptsMade,
            err: error instanceof Error ? { name: error.name, message: error.message } : String(error),
        }, 'job failed (BullMQ event)');
    });

    worker.on('stalled', (jobId) => {
        log.warn({ jobId }, 'job stalled — will be retried');
    });

    worker.on('error', (error) => {
        log.error({
            err: error instanceof Error ? { name: error.name, message: error.message } : String(error),
        }, 'worker error');
    });

    return worker;
}

void bootstrap().catch((err) => {
    log.fatal({ err: err instanceof Error ? err.message : String(err) }, 'worker bootstrap failed');
    process.exit(1);
});

// ─── Graceful Shutdown ───

async function shutdown(signal: string) {
    log.info({ signal }, 'shutdown signal received — closing worker');

    try {
        // PAUSE IN-FLIGHT AGENTIC RUNS FIRST, and this tier needs it more than
        // the web one does.
        //
        // `installShutdownHandlers` does this for the web process. The worker
        // had its own SIGTERM handler that closed BullMQ, quit Redis and
        // drained OTel, and never touched the runs it was executing — while
        // `executeFrom` tracks every run through `trackInFlightRun`, on BOTH
        // tiers, so the register was populated here and read by nobody.
        //
        // A reasoning run is bounded by WALL_CLOCK_MS, an hour; a deploy's
        // grace period is seconds. `worker.close()` waiting for the active job
        // therefore does not save it — the process is killed mid-run, the row
        // stays RUNNING, and the settlement sweep later reaps it to FAILED
        // with a permanent hash-chained row saying it had no executor. Point
        // 10 asks the opposite: "a SIGTERM must leave the run resumable from
        // its last completed seq".
        //
        // BEFORE `worker.close()`, because close waits on the active job and
        // the whole value of this line is that it runs while there is still
        // time. Bounded and never-throwing by its own contract, and caught
        // anyway for the reason the web handler gives: an unguarded await here
        // would reject the handler and skip the OTel drain below, costing
        // every span of the deploy to save one query.
        await pauseInFlightRuns(SHUTDOWN_PAUSE_RUNS_MS).catch((err) => {
            log.warn({ err }, 'shutdown: pausing in-flight agentic runs threw');
        });
        // Jobs that work for hours stop where they can go on from and go back to
        // the queue. `close` waits for them, and BullMQ drops a job on its second
        // kill.
        announceWorkerStopping();
        await Promise.all(workers.map((worker) => worker.close()));
        // Stop the queue-depth reads before the connection they use goes:
        // shutdownTelemetry() below flushes metrics once more, and that
        // flush runs the gauge's callback. Closing a reader's Queue leaves
        // `connection` open (it is shared), so the quit below still owns it.
        // A failure here is logged, never thrown — it must not cost the
        // OTel drain.
        stopQueueDepthReporting();
        for (const queue of depthQueues) {
            await queue.close().catch((err) => {
                log.warn({ err: err instanceof Error ? err.message : String(err) }, 'shutdown: closing the queue-depth reader threw');
            });
        }
        await connection?.quit();
        // Drain in-flight OTel span batches before exit so the final
        // jobs' execution spans reach Tempo (bounded + never throws).
        await shutdownTelemetry().catch(() => { /* best-effort */ });
        log.info('worker shut down gracefully');
        process.exit(0);
    } catch (error) {
        log.error({ err: error }, 'error during shutdown');
        process.exit(1);
    }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

log.info('worker process started — press Ctrl+C to stop');
