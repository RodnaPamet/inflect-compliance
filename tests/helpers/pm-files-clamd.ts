/**
 * A clamd on a local port for the PM module's file suites (Islestone module
 * A31a), so they run Platform's own scanner client against a socket: it answers
 * `PING`, reads an `INSTREAM` to its end and answers by the bytes. No
 * ClamAV and no outside service. `answer` may be set to give any other reply,
 * and `mute` closes every connection, as a scanner that is down.
 */
import net from 'node:net';

/** The industry's harmless test file, in two halves so no scanner stops on this source. */
export const eicarTestString = (): string => ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

export class LocalClamd {
    answer: ((bytes: Buffer) => string) | null = null;
    mute = false;
    scanned = 0;
    private server: net.Server | null = null;

    async start(): Promise<number> {
        const server = net.createServer((socket) => {
            let seen = Buffer.alloc(0);
            let answered = false;
            socket.on('error', () => {});
            if (this.mute) return void socket.destroy();
            socket.on('data', (chunk) => {
                seen = Buffer.concat([seen, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
                if (answered) return;
                const reply = this.replyTo(seen);
                if (reply === null) return;
                answered = true;
                socket.end(reply);
            });
        });
        this.server = server;
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        return (server.address() as net.AddressInfo).port;
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    }

    /** The reply to what has arrived so far, or null while the request is not whole. */
    private replyTo(seen: Buffer): string | null {
        const head = seen.subarray(0, 32).toString('latin1');
        const command = /^[zn]?([A-Z]+)[\0\n]/.exec(head);
        if (!command) return null;
        const end = head.includes('\0') ? '\0' : '\n';
        if (command[1] === 'PING') return `PONG${end}`;
        if (command[1] !== 'INSTREAM') return `UNKNOWN COMMAND${end}`;
        const parts: Buffer[] = [];
        for (let at = command[0].length; at + 4 <= seen.length; ) {
            const size = seen.readUInt32BE(at);
            if (size === 0) {
                this.scanned += 1;
                const bytes = Buffer.concat(parts);
                return `${this.answer?.(bytes) ?? (bytes.includes(eicarTestString()) ? 'stream: Win.Test.EICAR_HDB-1 FOUND' : 'stream: OK')}${end}`;
            }
            if (at + 4 + size > seen.length) return null;
            parts.push(seen.subarray(at + 4, at + 4 + size));
            at += 4 + size;
        }
        return null;
    }
}
