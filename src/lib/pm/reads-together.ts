/**
 * The browser's half of `GET pm/together` (load, H8): the reads a screen of the module asks
 * for at the same moment go out in one request, and each gets its own answer back.
 *
 * What may travel together, and how many, is `contract/reads-together.ts`'s to say; every
 * other address, and a read that is alone at its moment, is fetched as it always was. A
 * screen's parts come to life one after another, within a few hundredths of a second, and
 * the first read of a moment waits that long for the others ({@link GATHER_MS}).
 */
import type { ApiAnswer } from '@/lib/api-client';
import type { AskForAnswer } from '@/lib/api-reads';
import {
    READS_TOGETHER_ADDRESS_MAX,
    READS_TOGETHER_MAX,
    READS_TOGETHER_PARAM,
    readTogetherOf,
    type AnswerTogether,
    type AnswersTogether,
} from '@/lib/modules/pm/contract/reads-together';

/**
 * How long a moment is. In a browser the parts of a page, of a board and of an item asked
 * within 4 to 15 ms of each other; with nothing waited, each screen sent three or four
 * requests. Shorter than anybody sees.
 */
export const GATHER_MS = 20;

interface Waiting {
    url: string;
    /** The read as the request names it, with its parameter. */
    named: string;
    answer: (answer: ApiAnswer | PromiseLike<ApiAnswer>) => void;
    fail: (reason: unknown) => void;
}

/** Refusals of the request itself that say nothing about the reads in it: a server that does not know it (404), or that does not take it from this person or in this form, or finds its address too long (414), or that and the cookies together (431). Each read is asked alone then. */
const SAYS_NOTHING_OF_THE_READS: ReadonlySet<number> = new Set([400, 403, 404, 414, 431]);

const answerOf = (url: string, { status, body }: NonNullable<AnswerTogether>): ApiAnswer => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    json: async () => body,
});

/** One moment's reads in as few requests as the limits of number and length allow. */
function inRequests(reads: readonly Waiting[]): Waiting[][] {
    const requests: Waiting[][] = [];
    let length = 0;
    for (const read of reads) {
        const last = requests.at(-1);
        if (last && last.length < READS_TOGETHER_MAX && length + read.named.length <= READS_TOGETHER_ADDRESS_MAX) {
            last.push(read);
            length += read.named.length;
        } else {
            requests.push([read]);
            length = read.named.length;
        }
    }
    return requests;
}

/** Ask for reads of `root` (a workspace's `/api/t/<slug>/pm`), several of one moment in one request. */
export function gatherReads(root: string): AskForAnswer {
    const alone: AskForAnswer = (url) => fetch(url, { method: 'GET' });
    let waiting: Waiting[] = [];

    async function send(reads: Waiting[]): Promise<void> {
        const [only, ...others] = reads;
        if (only && others.length === 0) return only.answer(alone(only.url));
        let answers: AnswerTogether[] = [];
        try {
            const res = await fetch(`${root}/together?${reads.map((r) => r.named).join('&')}`, { method: 'GET' });
            if (res.ok) {
                ({ answers } = (await res.json()) as AnswersTogether);
            } else if (!SAYS_NOTHING_OF_THE_READS.has(res.status)) {
                // Signed out, too many, or failed: that is every read's answer, not a reason to ask again one by one.
                const body: unknown = await res.json().catch(() => null);
                answers = reads.map(() => ({ status: res.status, body }));
            }
        } catch (reason) {
            for (const read of reads) read.fail(reason);
            return undefined;
        }
        reads.forEach((read, i) => {
            const answer = answers[i];
            read.answer(answer ? answerOf(read.url, answer) : alone(read.url));
        });
        return undefined;
    }

    return (url) => {
        const path = url.startsWith(`${root}/`) ? url.slice(root.length + 1) : '';
        const query = path.indexOf('?');
        const named = `${READS_TOGETHER_PARAM}=${encodeURIComponent(path)}`;
        if (named.length > READS_TOGETHER_ADDRESS_MAX || !readTogetherOf(query === -1 ? path : path.slice(0, query))) return alone(url);
        return new Promise<ApiAnswer>((answer, fail) => {
            if (waiting.length === 0) {
                setTimeout(() => {
                    const reads = waiting;
                    waiting = [];
                    for (const request of inRequests(reads)) void send(request);
                }, GATHER_MS);
            }
            waiting.push({ url, named, answer, fail });
        });
    };
}
