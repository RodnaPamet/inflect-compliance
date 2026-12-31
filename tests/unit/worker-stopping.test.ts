/**
 * What the worker tells a job that works for hours: that it was asked to stop,
 * and that no worker had the job before. `archive-import.test.ts` proves what an
 * import does with either; this holds that the worker says it, and in time.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const worker = codeOf(readFileSync(path.join(__dirname, '../../scripts/worker.ts'), 'utf8'));

it('says once, to whoever holds the signal, that the worker stops', async () => {
    const { announceWorkerStopping, workerStopping } = await import('@/app-layer/jobs/worker-stopping');
    const heard = jest.fn();
    workerStopping.addEventListener('abort', heard);
    expect(workerStopping.aborted).toBe(false);
    announceWorkerStopping();
    announceWorkerStopping();
    expect(workerStopping.aborted).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
});

it('the worker says it before it waits for its running jobs', () => {
    const shutdown = functionBodyOf(worker, 'shutdown');
    const [said, waits] = [shutdown.indexOf('announceWorkerStopping()'), shutdown.indexOf('worker?.close()')];
    expect(said).toBeGreaterThan(-1);
    expect(waits).toBeGreaterThan(said);
});

it('the worker says a job is new only when it was never started and never stalled', () => {
    expect(worker).toContain('neverRanBefore: job.attemptsStarted <= 1 && job.stalledCounter === 0,');
});
