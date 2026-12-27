/**
 * Put a job back in the queue for later, without spending one of its attempts:
 * it did not fail, its turn has not come.
 *
 * @module app-layer/jobs/put-back
 */
import { DelayedError, type Job } from 'bullmq';

/** Called from the worker's processor, with the token it was given. BullMQ reads the throw as "moved", not as a failure. */
export async function putJobBack(job: Pick<Job, 'moveToDelayed'>, token: string | undefined, waitMs: number): Promise<never> {
    await job.moveToDelayed(Date.now() + waitMs, token);
    throw new DelayedError();
}
