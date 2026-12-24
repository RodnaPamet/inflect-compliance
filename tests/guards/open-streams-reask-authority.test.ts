/**
 * Every event stream asks again, while it is open, whether its reader is still
 * admitted.
 *
 * A request is authorized once, and a `text/event-stream` response then lives
 * for minutes. Nothing on the ordinary request path looks at it again, so a
 * stream that does not ask keeps delivering after a session, a membership or a
 * key is withdrawn. A file that answers with one either holds `guardStream`, or
 * is named here with the call that does the asking.
 *
 * What this cannot say is that the asking WORKS. That is
 * `tests/integration/open-stream-authority.test.ts`, and each named stream's
 * own suite.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => codeOf(readFileSync(path.join(ROOT, file), 'utf-8'));

/** The response header, not the `Accept` a client sends. */
const ANSWERS_WITH_A_STREAM = /['"]content-type['"]:\s*['"]text\/event-stream/i;

/** A stream with a re-check of its own: where the asking is, and the call that does it. */
const ASKS_ITSELF: Record<string, { file: string; call: RegExp }> = {
    // Before every event: the peer or consumer, its credential, the kill switch.
    'src/lib/agentic/a2a/stream.ts': {
        file: 'src/lib/agentic/a2a/stream.ts',
        call: /await source\.stillAdmitted\(\)/,
    },
    // Every poll is a read through the resource gates, the credential's included.
    'src/lib/mcp/listen-response.ts': {
        file: 'src/lib/mcp/subscriptions.ts',
        call: /await source\.readResourceText\(/,
    },
    // Every minute for every open stream of a workspace, one read per person.
    'src/lib/pm/live/sse-response.ts': {
        file: 'src/app-layer/usecases/pm/change-notice-hub.ts',
        call: /await recheckChangeNoticeStreams\(/,
    },
};

const streams = repoRelativeFiles()
    .filter((f) => /^src\/.*\.tsx?$/.test(f))
    .filter((f) => ANSWERS_WITH_A_STREAM.test(read(f)));

/** Does this stream ask while it is open? `source` is passed so the rule itself can be tested. */
const asks = (file: string, source: (f: string) => string = read): boolean => {
    const own = ASKS_ITSELF[file];
    return own ? own.call.test(source(own.file)) : /\bguardStream\(\{/.test(source(file));
};

describe("an open event stream asks about its reader's authority", () => {
    it('sees the streams there are', () => {
        // A scan that found nothing would pass the rule below.
        expect(streams).toEqual(
            expect.arrayContaining(['src/lib/notifications/notification-sse.ts', ...Object.keys(ASKS_ITSELF)]),
        );
    });

    it('holds the guard, or asks by the call named here', () => {
        expect(streams.filter((file) => !asks(file))).toEqual([]);
    });

    it('would name a stream that asks nothing', () => {
        const mute = () => "return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });";
        expect(asks('src/app/api/new/stream/route.ts', mute)).toBe(false);
        expect(asks('src/lib/agentic/a2a/stream.ts', mute)).toBe(false);
    });
});
