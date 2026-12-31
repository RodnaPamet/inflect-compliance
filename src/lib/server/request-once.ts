/**
 * What one HTTP request asks once.
 *
 * A page is one request with many askers: the layouts around it and the page itself each
 * ask who is signed in, in which workspace and which modules it holds. React's `cache`
 * keeps those answers for one render, and does nothing in an API route.
 *
 * A request that carries several reads of one screen (`askTogether`, the project module's
 * `pm/together`) has the same shape: each read goes through its own route with all of that
 * route's checks, and each check needs the same few answers. Inside `askTogether` an answer
 * is kept until the request ends, never longer and for no other request, so that whatever
 * was withdrawn counts from the next request on, as it always did.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { cache } from 'react';

interface TogetherRequest {
    /** By asker, then by what was asked. */
    readonly answers: Map<object, Map<string, unknown>>;
    readonly atEnd: Array<() => Promise<void>>;
}

const requestOfNow = new AsyncLocalStorage<TogetherRequest>();

/** Run the reads of one request: what they ask through this file is asked once. */
export async function askTogether<T>(reads: () => Promise<T>): Promise<T> {
    const request: TogetherRequest = { answers: new Map(), atEnd: [] };
    try {
        return await requestOfNow.run(request, reads);
    } finally {
        for (const end of request.atEnd) await end();
    }
}

/** Do `end` when the request of now is over. Only inside `askTogether`. */
export function atEndOfRequest(end: () => Promise<void>): void {
    requestOfNow.getStore()?.atEnd.push(end);
}

/** What `asker` keeps for the request of now under `asked`, made by `make` the first time; `null` outside `askTogether`. */
export function keptForRequest<T>(asker: object, asked: string, make: () => T): T | null {
    const request = requestOfNow.getStore();
    if (!request) return null;
    let kept = request.answers.get(asker);
    if (!kept) request.answers.set(asker, (kept = new Map()));
    if (!kept.has(asked)) kept.set(asked, make());
    return kept.get(asked) as T;
}

/** Forget what `keptForRequest` holds, so that the next one asks again. */
export function forgetForRequest(asker: object, asked: string): void {
    requestOfNow.getStore()?.answers.get(asker)?.delete(asked);
}

type Plain = string | null | undefined;

/** The arguments as one text that no other arguments make. */
const wordOf = (asked: readonly Plain[]): string => JSON.stringify(asked.map((value) => (value === undefined ? 0 : value)));

/** `read`, asked once a render and once a request of several reads for equal arguments; everywhere else at every call. */
export function oncePerRequest<A extends readonly Plain[], R>(read: (...asked: A) => Promise<R>): (...asked: A) => Promise<R> {
    const inOneRender = cache(read);
    return (...asked) => keptForRequest(read, wordOf(asked), () => read(...asked)) ?? inOneRender(...asked);
}
