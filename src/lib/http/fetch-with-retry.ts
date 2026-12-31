/**
 * Canonical outbound HTTP retry helper for this repo.
 *
 * Use this for any outbound HTTP call that may hit 429 (rate-limit) or 5xx
 * (transient server error). It wraps every attempt in an AbortController-
 * bounded timeout, retries with quadratic backoff on 429/5xx, and throws a
 * descriptive Error after `maxRetries` exhaustion.
 *
 * Any other non-2xx answer (403, 404, 400, …) is NOT retried: it throws a
 * `NonRetryableHttpError` on the first attempt, carrying the status. Re-sending
 * a request the server has refused on its merits only delays the failure and
 * dresses a credential problem up as a transient outage. Network errors and
 * timeouts still retry.
 *
 * First real consumer: Epic E.2 (audit-stream webhook delivery).
 *
 * @param input  - The URL or Request to fetch.
 * @param init   - Standard `fetch` init options (headers, method, body, …).
 * @param options.timeout    - Per-attempt timeout in ms (default 5 000).
 * @param options.maxRetries - Maximum attempts before throwing (default 10).
 * @param options.retryDelay - Base delay between retries in ms (default 1 000).
 */
export class NonRetryableHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'NonRetryableHttpError';
    this.status = status;
  }
}


export interface FetchWithRetryOptions {
  timeout?: number;
  maxRetries?: number;
  retryDelay?: number;
}

/** What one attempt came to: an answer to hand over, or a reason to try again. */
type Outcome = { response: Response } | { response?: undefined; reason: string; cause?: unknown };

export async function fetchWithRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
  { timeout = 5000, maxRetries = 10, retryDelay = 1000 }: FetchWithRetryOptions = {},
): Promise<Response> {
  // As in `fetch`, `init.signal` replaces the signal that a Request carries.
  const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null);
  let reason = '';
  let cause: unknown;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) await pause(retryDelay + 50 * (attempt - 1) ** 2, callerSignal);
    const outcome = await tryOnce(input, init, timeout, callerSignal);
    if (outcome.response) return outcome.response;
    ({ reason, cause } = outcome);
  }

  throw new Error(`Failed after ${maxRetries} retries. ${reason}`, { cause });
}

/**
 * One request under its own time limit. It throws only what must not be tried
 * again: a refusal by the server, or the caller's own abort.
 */
async function tryOnce(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeout: number,
  callerSignal: AbortSignal | null,
): Promise<Outcome> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new Error(`No answer within ${timeout} ms`)), timeout);
  try {
    // A body can be read once, so each attempt sends a copy of a Request.
    const response = await fetch(input instanceof Request ? input.clone() : input, {
      ...init,
      signal: callerSignal ? AbortSignal.any([callerSignal, limit.signal]) : limit.signal,
    });
    if (response.ok) return { response };

    const { status } = response;
    if (status === 429 || status >= 500) {
      // Nobody reads this body. Let go of it, or it holds its connection open.
      void response.body?.cancel().catch(() => undefined);
      const meaning = status === 429 ? 'too many requests' : 'server error';
      return { reason: `Last answer: HTTP ${status} (${meaning})` };
    }
    throw new NonRetryableHttpError(status, await refusalMessage(response));
  } catch (thrown) {
    if (thrown instanceof NonRetryableHttpError) throw thrown;
    callerSignal?.throwIfAborted();
    const error = thrown instanceof Error ? thrown : new Error(String(thrown));
    return { reason: `Last error: ${error.message}`, cause: error };
  } finally {
    clearTimeout(timer);
  }
}

async function refusalMessage(response: Response): Promise<string> {
  if (response.status === 403) return 'Unauthorized';
  const body: unknown = await response.json().catch(() => null);
  if (typeof body === 'object' && body !== null && 'error' in body) {
    if (typeof body.error === 'string' && body.error) return body.error;
  }
  return `HTTP error ${response.status}`;
}

/** Waits `ms`, or rejects with the caller's reason as soon as they abort. */
function pause(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', stop, { once: true });
  });
}
