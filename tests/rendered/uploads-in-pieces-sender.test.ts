/**
 * The page's half of a file sent in pieces: what is sent, what happens when the
 * line or the server fails, and what is left for the person to do.
 */
import type * as Queue from '@/lib/upload/upload-queue';
import type * as Light from '@/lib/upload/any-size';
import { bigFile, MB, UPLOADS, UploadsServer } from '../helpers/uploads-server';

let server: UploadsServer;
jest.mock('@/lib/upload/upload-with-progress', () => ({
    ...jest.requireActual('@/lib/upload/upload-with-progress'),
    uploadWithProgress: (...args: Parameters<UploadsServer['send']>) => server.send(...args),
}));
const noteUnauthorized = jest.fn();
jest.mock('@/lib/auth/session-expiry', () => ({ noteUnauthorized: (...a: unknown[]) => noteUnauthorized(...a) }));

let queue: typeof Queue;
let light: typeof Light;
const only = () => {
    const views = queue.uploadViews();
    expect(views).toHaveLength(1);
    return views[0];
};
const after = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const begin = (file = bigFile()) => queue.beginUpload(UPLOADS, file, { purpose: 'EVIDENCE_FILE' });

/** Locks as a browser holds them, shared by every "tab" of one test. */
function browserLocks() {
    const held = new Set<string>();
    const waiting: Array<() => void> = [];
    return {
        held,
        query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
        request: async (name: string, options: LockOptions, run: (lock: unknown) => unknown) => {
            if (held.has(name)) {
                if (options.ifAvailable) return run(null);
                await new Promise<void>((resolve, reject) => {
                    waiting.push(resolve);
                    options.signal?.addEventListener('abort', () => reject(options.signal!.reason), { once: true });
                });
            }
            held.add(name);
            try {
                return await run({ name });
            } finally {
                held.delete(name);
                waiting.shift()?.();
            }
        },
    };
}

/** A page opened afresh: nothing in memory, the browser's storage kept. */
function openPage(): typeof Queue {
    let fresh!: typeof Queue;
    jest.isolateModules(() => {
        fresh = require('@/lib/upload/upload-queue');
        light = require('@/lib/upload/any-size');
    });
    return fresh;
}

beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    server = new UploadsServer();
    global.fetch = server.fetch as typeof fetch;
    window.localStorage.clear();
    noteUnauthorized.mockClear();
    Object.defineProperty(navigator, 'locks', { value: browserLocks(), configurable: true });
    queue = openPage();
});
afterEach(() => {
    queue.resetUploadsForTests();
    jest.restoreAllMocks();
    jest.useRealTimers();
});

describe('sending', () => {
    it('starts with what the file is, sends every part once and ends saved', async () => {
        const saved: unknown[] = [];
        light.onUploadSaved((upload) => saved.push(upload));
        await queue.beginUpload(UPLOADS, bigFile(), { purpose: 'CONTROL_EVIDENCE', targetId: 'c1', details: { title: 'Logs' } });
        expect(server.started).toEqual([{
            purpose: 'CONTROL_EVIDENCE', targetId: 'c1', details: { title: 'Logs' },
            fileName: 'records.csv', mimeType: 'text/csv', sizeBytes: 40 * MB, fileModifiedAt: 1_700_000_000_000,
        }]);
        expect(only().phase).toBe('sending');

        await after(10_000);
        expect([...server.put].sort()).toEqual([1, 2, 3, 4, 5]);
        expect(only()).toMatchObject({ phase: 'finishing', sentBytes: 40 * MB });
        expect(saved).toEqual([]);

        server.finish('up-1');
        await after(15_000);
        expect(only()).toMatchObject({ phase: 'saved', result: 'CREATED' });
        expect(saved).toEqual([{ purpose: 'CONTROL_EVIDENCE', targetId: 'c1', recordId: 'ev-1', kind: 'CREATED' }]);
        expect(light.rememberedUploads(UPLOADS)).toEqual([]);
    });

    it('starts with one part at a time and takes more only on a fast line', async () => {
        server.partMs = 40_000;
        await begin(bigFile('slow.csv', 160 * MB));
        await after(200_000);
        expect(server.mostAtOnce).toBe(1);

        server.partMs = 1000;
        await after(200_000);
        expect(server.mostAtOnce).toBe(3);
    });

    it('says how fast it goes once there is enough to say it from', async () => {
        await begin(bigFile('a.csv', 400 * MB));
        expect(only().bytesPerSecond).toBeNull();
        await after(5000);
        expect(only().bytesPerSecond).toBeGreaterThan(8 * MB);
    });

    it('asks for new addresses before the ones it has stop working', async () => {
        server.partMs = 4 * 60_000;
        // Slow, but always moving.
        const send = server.send;
        jest.spyOn(server, 'send').mockImplementation(async (url, body, options) => {
            const tick = setInterval(() => options?.onProgress?.({ loaded: 1, total: 2, percent: 50 }), 10_000);
            return send(url, body, options).finally(() => clearInterval(tick));
        });
        await begin();
        await after(21 * 60_000);
        // Four parts of four minutes outlive the first addresses.
        expect(server.addressed.filter((n) => n === 5).length).toBeGreaterThan(1);
        expect([...server.put]).toEqual([1, 2, 3, 4, 5]);
    });
});

describe('when something fails', () => {
    it('tries a lost part again by itself, less and less often, and goes on where it was', async () => {
        await begin();
        await after(1500);
        server.offline = true;
        await after(30_000);
        expect(only()).toMatchObject({ phase: 'waiting', problem: null });
        const tries = server.put.length;
        await after(60_000);
        expect(server.put.length - tries).toBeLessThan(6);

        server.offline = false;
        const before = server.put.length;
        window.dispatchEvent(new Event('online'));
        await after(1);
        expect(server.put.length).toBeGreaterThan(before);
        await after(30_000);
        expect(only().phase).toBe('finishing');
        expect(server.uploads.get('up-1')!.parts.size).toBe(5);
        // A part that arrived is not sent twice.
        expect(server.put.filter((n) => n === 1)).toHaveLength(1);
    });

    it('gives up a part that stands still and sends it again', async () => {
        server.onPart = (n, attempt) => (n === 1 && attempt === 1 ? 'hang' : undefined);
        await begin();
        await after(59_000);
        expect(server.put).toEqual([1]);
        await after(60_000);
        expect(only().phase).toBe('finishing');
    });

    it('asks for another address when the storage refuses the one it had', async () => {
        server.onPart = (n, attempt) => (n === 2 && attempt === 1 ? 403 : undefined);
        await begin();
        await after(30_000);
        expect(server.addressed.filter((n) => n === 2)).toHaveLength(2);
        expect(only().phase).toBe('finishing');
    });

    it('sends again what the server says it misses', async () => {
        const forget = server.fetch;
        let once = true;
        global.fetch = (async (url: string, init: RequestInit) => {
            if (once && String(url).endsWith('/complete')) {
                once = false;
                server.uploads.get('up-1')!.parts.delete(3);
            }
            return forget(url, init);
        }) as typeof fetch;
        await begin();
        await after(30_000);
        expect(server.put.filter((n) => n === 3)).toHaveLength(2);
        expect(only().phase).toBe('finishing');
    });

    it('stops asking after a server that never says where the parts go', async () => {
        await begin();
        server.refuse.parts = { status: 500 };
        await after(20 * 60_000);
        expect(only()).toMatchObject({ phase: 'paused', problem: 'STORE_REFUSES' });
    });

    it('stops asking after a storage that always refuses, and Resume tries again', async () => {
        server.onPart = () => 503;
        await begin();
        await after(5 * 60_000);
        expect(only()).toMatchObject({ phase: 'paused', problem: 'STORE_REFUSES' });
        const tries = server.put.length;
        await after(5 * 60_000);
        expect(server.put.length).toBe(tries);

        server.onPart = () => undefined;
        queue.resumeUpload('up-1');
        await after(30_000);
        expect(only().phase).toBe('finishing');
    });

    it('names a network that lets only our server through', async () => {
        server.urlPrefix = 'https://files.example';
        server.onPart = () => 'lost';
        await begin();
        await after(5 * 60_000);
        expect(only()).toMatchObject({ phase: 'paused', problem: 'STORE_BLOCKED' });
    });

    it('waits as long as the server asks when it is too busy', async () => {
        server.refuse.parts = { status: 429, retryAfter: 20 };
        await begin();
        await after(100);
        const asked = server.asked.length;
        await after(19_000);
        expect(server.asked.length).toBe(asked);
        delete server.refuse.parts;
        await after(20_000);
        expect(only().phase).toBe('finishing');
    });

    it('waits as long as the server asks when a part is one too many, and longer each time', async () => {
        server.partMs = 10;
        server.onPart = () => ({ status: 429, retryAfter: 5 });
        await begin();
        await after(4900);
        expect(server.put).toHaveLength(1);
        await after(5 * 60_000);
        // Each try carries a whole part, so it asks less and less often, and never gives up.
        expect(server.put.length).toBeLessThan(18);
        expect(only()).toMatchObject({ phase: 'waiting', problem: null });
        server.onPart = () => undefined;
        await after(60_000);
        expect(only().phase).toBe('finishing');
    });

    it.each([
        ['an ended session', { status: 401 }, { phase: 'paused', problem: 'SIGNED_OUT', message: null }],
        ['a lost permission', { status: 403, message: 'You may not add evidence.' }, { phase: 'paused', problem: 'REFUSED', message: 'You may not add evidence.' }],
        ['no room', { status: 409, reason: 'UPLOAD_NO_SPACE', message: 'There is no room.' }, { phase: 'paused', problem: 'REFUSED', message: 'There is no room.' }],
    ])('stops for %s and goes on after Resume', async (_name, refusal, expected) => {
        server.refuse.parts = refusal;
        await begin();
        await after(1000);
        expect(only()).toMatchObject(expected);
        expect(server.put).toEqual([]);
        if (refusal.status === 401) expect(noteUnauthorized).toHaveBeenCalledWith(401, `${UPLOADS}/up-1/parts`);

        delete server.refuse.parts;
        queue.resumeUpload('up-1');
        await after(30_000);
        expect(only()).toMatchObject({ phase: 'finishing', problem: null, message: null });
    });

    it('says an upload that is gone has ended', async () => {
        await begin();
        server.uploads.clear();
        await after(60_000);
        expect(only()).toMatchObject({ phase: 'failed', problem: 'GONE' });
    });

    it('says so too when it is gone while the page waits for it to be saved, and asks no more', async () => {
        await begin();
        await after(10_000);
        expect(only().phase).toBe('finishing');
        server.uploads.clear();
        await after(60_000);
        expect(only()).toMatchObject({ phase: 'failed', problem: 'GONE' });
        const asked = server.asked.length;
        await after(10 * 60_000);
        expect(server.asked).toHaveLength(asked);
        queue.dismissUpload('up-1');
        expect(queue.uploadViews()).toEqual([]);
    });

    it('says why the server could not keep the file', async () => {
        await begin();
        await after(10_000);
        server.finish('up-1', { status: 'FAILED', failure: { code: 'TARGET_GONE', message: 'The control was deleted.' } });
        await after(15_000);
        expect(only()).toMatchObject({ phase: 'failed', message: 'The control was deleted.' });
    });

    it('asks for the file again when it no longer reads', async () => {
        const file = bigFile();
        await begin(file);
        await after(1500);
        file.slice = () => ({ size: 8 * MB, arrayBuffer: async () => { throw new DOMException('gone', 'NotReadableError'); } }) as unknown as Blob;
        server.onPart = () => 'lost';
        await after(5000);
        expect(only()).toMatchObject({ phase: 'needs-file', problem: 'FILE_UNREADABLE' });
    });
});

describe('what the person does', () => {
    it('pauses, sends nothing while paused, and resumes with only what is missing', async () => {
        await begin();
        await after(1500);
        queue.pauseUpload('up-1');
        await after(1);
        const sent = server.put.length;
        await after(60 * 60_000);
        expect(server.put).toHaveLength(sent);
        expect(only().phase).toBe('paused');
        queue.resumeUpload('up-1');
        await after(30_000);
        expect(only().phase).toBe('finishing');
        expect(server.put.filter((n) => n === 1)).toHaveLength(1);
    });

    it('goes on when it is resumed the moment it was paused, and never takes itself for another tab', async () => {
        const phases = new Set<string>();
        await begin(bigFile('a.csv', 400 * MB));
        const forget = queue.subscribeUploads(() => phases.add(only().phase));
        // However far the browser is with taking the hold back.
        for (let turns = 0; turns < 12; turns++) {
            await after(1500);
            queue.pauseUpload('up-1');
            for (let i = 0; i < turns; i++) await Promise.resolve();
            queue.resumeUpload('up-1');
        }
        await after(120_000);
        forget();
        expect(only().phase).toBe('finishing');
        expect([...phases].sort()).toEqual(['finishing', 'paused', 'sending']);
    });

    it('cancels on the server and leaves the list', async () => {
        await begin();
        await after(500);
        await queue.cancelUpload('up-1');
        expect(server.asked).toContain(`DELETE ${UPLOADS}/up-1`);
        expect(queue.uploadViews()).toEqual([]);
        expect(light.panelWanted()).toBe(false);
        const sent = server.put.length;
        await after(60_000);
        expect(server.put).toHaveLength(sent);
    });

    it('keeps a file whose cancel did not reach the server', async () => {
        await begin();
        await after(500);
        server.offline = true;
        await expect(queue.cancelUpload('up-1')).rejects.toThrow();
        expect(only().phase).toBe('paused');
    });

    it('follows a file that had already arrived when it was cancelled', async () => {
        await begin();
        await after(500);
        server.finish('up-1', { status: 'RECEIVED' });
        await queue.cancelUpload('up-1');
        await after(1);
        expect(only().phase).toBe('finishing');
    });

    it('is asked before leaving only while something is being sent', async () => {
        const leaving = () => {
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect(leaving()).toBe(false);
        await begin();
        expect(leaving()).toBe(true);
        queue.pauseUpload('up-1');
        expect(leaving()).toBe(false);
        queue.resumeUpload('up-1');
        await after(30_000);
        expect(only().phase).toBe('finishing');
        expect(leaving()).toBe(false);
    });

    it('is told by the server why it may not start, and sees the uploads in the way', async () => {
        light.setUploadDoors([UPLOADS]);
        server.open({ fileName: 'yesterday.csv' });
        server.refuse.start = { status: 409, reason: 'TOO_MANY_OPEN_UPLOADS', message: 'You already have 3 unfinished uploads.' };
        await expect(begin()).rejects.toThrow('You already have 3 unfinished uploads.');
        expect(only()).toMatchObject({ fileName: 'yesterday.csv', phase: 'needs-file' });
        expect(light.panelWanted()).toBe(true);
    });

    it('gets the page\'s own words when a refusal has none', async () => {
        server.refuse.start = { status: 400, message: 'FILE_TYPE_NOT_ALLOWED' };
        await expect(begin()).rejects.toMatchObject({ message: '' });
        server.offline = true;
        await expect(begin()).rejects.toMatchObject({ message: '' });
    });
});

describe('after the tab was closed', () => {
    it('offers the file again and sends only what is missing', async () => {
        await begin();
        await after(1500);
        queue.pauseUpload('up-1');
        const parts = [...server.uploads.get('up-1')!.parts];
        expect(parts.length).toBeGreaterThan(0);
        server.put.length = 0;

        Object.defineProperty(navigator, 'locks', { value: browserLocks(), configurable: true });
        queue = openPage();
        await queue.offerUnfinished(UPLOADS);
        await after(1);
        expect(only()).toMatchObject({ phase: 'needs-file', problem: null, sentBytes: parts.length * 8 * MB });

        for (const wrong of [bigFile('other.csv'), bigFile('records.csv', 41 * MB), bigFile('records.csv', 40 * MB, 1)]) {
            queue.resumeUpload('up-1', wrong);
            await after(1);
            expect(only()).toMatchObject({ phase: 'needs-file', problem: 'OTHER_FILE' });
        }
        expect(server.put).toEqual([]);

        queue.resumeUpload('up-1', bigFile());
        await after(30_000);
        expect(only().phase).toBe('finishing');
        for (const n of parts) expect(server.put).not.toContain(n);
        expect(new Set([...parts, ...server.put]).size).toBe(5);
    });

    it('brings a file back once when two places offer it at the same moment', async () => {
        const left = server.open({ sent: [1] });
        light.rememberUploads(UPLOADS, [left.id]);
        await Promise.all([queue.offerUnfinished(UPLOADS), queue.offerUnfinished(UPLOADS)]);
        await after(1);
        expect(only().phase).toBe('needs-file');
    });

    it('asks the server nothing when this browser left nothing unfinished', async () => {
        server.open();
        await queue.offerUnfinished(UPLOADS);
        expect(server.asked).toEqual([]);
    });

    it('shows a failure once, and only of a file begun here', async () => {
        const mine = server.open({ status: 'FAILED', failure: { code: 'PARTS_LOST', message: 'Send it again.' } });
        server.open({ status: 'FAILED', failure: { code: 'PARTS_LOST', message: 'Send it again.' } });
        light.rememberUploads(UPLOADS, [mine.id]);
        await queue.offerUnfinished(UPLOADS);
        await after(1);
        expect(only()).toMatchObject({ id: mine.id, phase: 'failed', message: 'Send it again.' });
        queue.dismissUpload(mine.id);
        expect(queue.uploadViews()).toEqual([]);
        expect(light.rememberedUploads(UPLOADS)).toEqual([]);
    });

    it('does not forget what another tab left unfinished', async () => {
        await begin();
        await after(1500);
        queue.pauseUpload('up-1');
        const [firstTab, first] = [queue, light];
        queue = openPage();
        await queue.beginUpload(UPLOADS, bigFile('second.csv'), { purpose: 'EVIDENCE_FILE' });
        expect(light.rememberedUploads(UPLOADS)).toEqual(['up-1', 'up-2']);
        await after(20_000);
        server.finish('up-2');
        await after(20_000);
        expect(only().phase).toBe('saved');
        expect(first.rememberedUploads(UPLOADS)).toEqual(['up-1']);

        // Both tabs are closed. A page opened later offers the one that is left.
        firstTab.resetUploadsForTests();
        queue.resetUploadsForTests();
        queue = openPage();
        await queue.offerUnfinished(UPLOADS);
        await after(1);
        expect(only()).toMatchObject({ id: 'up-1', phase: 'needs-file' });
    });

    it('forgets what the server no longer lists, and not what another tab began while it asked', async () => {
        const left = server.open({ sent: [1] });
        light.rememberUploads(UPLOADS, ['ended', left.id]);
        const asked = queue.offerUnfinished(UPLOADS);
        light.rememberUploads(UPLOADS, ['begun-meanwhile']);
        await asked;
        expect(light.rememberedUploads(UPLOADS)).toEqual([left.id, 'begun-meanwhile']);
    });

    it('lets another tab have a file that is paused, and goes on from what that tab sent', async () => {
        await begin();
        await after(1500);
        queue.pauseUpload('up-1');
        const secondTab = openPage();
        await secondTab.offerUnfinished(UPLOADS);
        await after(1);
        // Nothing is being sent, so it does not say that another tab sends it.
        expect(secondTab.uploadViews()[0].phase).toBe('needs-file');

        const arrived = () => [...server.uploads.get('up-1')!.parts];
        secondTab.resumeUpload('up-1', bigFile());
        await after(1500);
        secondTab.pauseUpload('up-1');
        await after(1);
        const [sentByBoth, before] = [arrived(), server.put.length];
        expect(sentByBoth.length).toBeGreaterThan(1);
        queue.resumeUpload('up-1');
        await after(1);
        expect(only().phase).toBe('sending');

        secondTab.resumeUpload('up-1');
        await after(1);
        expect(secondTab.uploadViews()[0].phase).toBe('elsewhere');
        await after(30_000);
        expect(only().phase).toBe('finishing');
        for (const n of sentByBoth) expect(server.put.slice(before)).not.toContain(n);
        secondTab.resetUploadsForTests();
    });

    it('says in the waiting tab what the other one does with the file after a pause there', async () => {
        server.partMs = 3000;
        await begin(bigFile('records.csv', 400 * MB));
        await after(3500);
        const secondTab = openPage();
        const second = () => secondTab.uploadViews()[0];
        await secondTab.offerUnfinished(UPLOADS);
        await after(1);
        expect(second().phase).toBe('elsewhere');

        queue.pauseUpload('up-1');
        await after(1);
        expect(second().phase).toBe('needs-file');
        secondTab.resumeUpload('up-1', bigFile('other.csv'));
        await after(1);
        expect(second().problem).toBe('OTHER_FILE');
        queue.resumeUpload('up-1');
        await after(30_000);
        expect(only().phase).toBe('sending');
        expect(second()).toMatchObject({ phase: 'elsewhere', problem: null });

        // Followed to its end, and the pausing tab never lost its file to a look.
        await after(60_000);
        expect(only().phase).toBe('finishing');
        server.finish('up-1');
        await after(60_000);
        expect(only().phase).toBe('saved');
        expect(second().phase).toBe('saved');
        secondTab.resetUploadsForTests();
    });

    it('learns that the file was saved while it waited, also from another computer, and asks no more', async () => {
        const left = server.open({ sent: [1] });
        light.rememberUploads(UPLOADS, [left.id]);
        await queue.offerUnfinished(UPLOADS);
        await after(1);
        expect(only()).toMatchObject({ phase: 'needs-file', sentBytes: 8 * MB });
        server.uploads.get(left.id)!.parts.add(2);
        await after(30_000);
        expect(only()).toMatchObject({ phase: 'needs-file', sentBytes: 16 * MB });

        const hidden = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        server.finish(left.id);
        const asked = server.asked.length;
        await after(10 * 60_000);
        expect(server.asked).toHaveLength(asked);
        hidden.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await after(1);
        expect(only().phase).toBe('saved');
        const inAll = server.asked.length;
        await after(10 * 60_000);
        expect(server.asked).toHaveLength(inAll);
    });

    it('a paused file another tab goes on with says so, and does not go on by itself after it', async () => {
        await begin();
        await after(1500);
        queue.pauseUpload('up-1');
        const secondTab = openPage();
        await secondTab.offerUnfinished(UPLOADS);
        await after(1);
        server.partMs = 25_000;
        secondTab.resumeUpload('up-1', bigFile());
        await after(35_000);
        expect(only().phase).toBe('elsewhere');
        secondTab.pauseUpload('up-1');
        await after(1);
        const sent = server.put.length;
        await after(60_000);
        expect(only().phase).toBe('paused');
        expect(server.put).toHaveLength(sent);
        queue.resumeUpload('up-1');
        await after(200_000);
        expect(only().phase).toBe('finishing');
        secondTab.resetUploadsForTests();
    });

    it('is not taken for ended while the server is asked to cancel it', async () => {
        const left = server.open();
        light.rememberUploads(UPLOADS, [left.id]);
        await queue.offerUnfinished(UPLOADS);
        await after(1);
        const phases = new Set<string>();
        const forget = queue.subscribeUploads(() => queue.uploadViews().forEach((view) => phases.add(view.phase)));
        const ask = server.fetch;
        global.fetch = (async (url: string, init: RequestInit) => {
            const res = await ask(url, init);
            if (init.method === 'DELETE') await new Promise((resolve) => setTimeout(resolve, 60_000));
            return res;
        }) as typeof fetch;
        const cancelled = queue.cancelUpload(left.id);
        await after(61_000);
        await cancelled;
        forget();
        expect(queue.uploadViews()).toEqual([]);
        expect([...phases]).toEqual([]);
    });

    it('keeps no hold on a file paused before it had one', async () => {
        await begin();
        queue.pauseUpload('up-1');
        await after(1);
        const secondTab = openPage();
        await secondTab.offerUnfinished(UPLOADS);
        await after(1);
        expect(secondTab.uploadViews()[0].phase).toBe('needs-file');
        secondTab.resetUploadsForTests();
    });

    it('leaves a file to the tab that is sending it, and takes over when that tab is gone', async () => {
        await begin();
        await after(500);
        const firstTab = queue;
        const secondTab = openPage();
        await secondTab.offerUnfinished(UPLOADS);
        await after(1);
        expect(secondTab.uploadViews()[0].phase).toBe('elsewhere');

        firstTab.resetUploadsForTests();
        await after(1);
        expect(secondTab.uploadViews()[0].phase).toBe('needs-file');
        // Waiting for its file, it holds nothing either.
        const thirdTab = openPage();
        await thirdTab.offerUnfinished(UPLOADS);
        await after(1);
        expect(thirdTab.uploadViews()[0].phase).toBe('needs-file');
        thirdTab.resetUploadsForTests();
        secondTab.resetUploadsForTests();
    });
});

describe('when the sender itself does not load', () => {
    it.each(['sendInPieces', 'showUnfinished'] as const)('%s says what to do, not what the loader said', async (what) => {
        jest.isolateModules(() => {
            jest.doMock('@/lib/upload/upload-queue', () => { throw new Error('Loading chunk 4821 failed. (error: https://app.example/_next/4821.js)'); });
            light = require('@/lib/upload/any-size');
        });
        const act = () => (what === 'sendInPieces' ? light.sendInPieces(UPLOADS, bigFile(), { purpose: 'EVIDENCE_FILE' }) : light.showUnfinished());
        // Without a frame to give the words, the page says its own.
        await expect(act()).rejects.toMatchObject({ message: '' });
        light.setNotLoadedWords('Reload the page.');
        await expect(act()).rejects.toMatchObject({ message: 'Reload the page.' });
        jest.dontMock('@/lib/upload/upload-queue');
    });
});
