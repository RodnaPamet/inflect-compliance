/**
 * An object store that speaks enough of the S3 XML API for the real SDK to run
 * against: whole and multipart uploads, ranged reads, HEAD, DELETE, listing.
 *
 * It is as strict as Google Cloud Storage may be: a checksum header of the
 * SDK's own, or a chunk-signed body, is refused, and a body that does not match
 * its `Content-MD5`, or arrives with none, is not kept. A part sent to a signed
 * address carries no MD5; its signature is recomputed instead, over the length
 * it has. It keeps the bytes of small objects only and of the others their
 * hashes and sizes, so an object may be larger than memory.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

const PIECE = 64 * 1024;
/** Objects up to this size are served with the bytes they were given. */
const KEPT_BYTES = 64 * 1024 * 1024;

/** Byte `i` of a generated object is `i % 251`, so a range is checked by its content. */
export function generatedBytes(start: number, length: number): Buffer {
    const out = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i++) out[i] = (start + i) % 251;
    return out;
}

export interface SeenRequest {
    method: string;
    key: string;
    query: URLSearchParams;
    headers: http.IncomingHttpHeaders;
    bodyBytes: number;
    /** The client's port, which tells one connection from another. */
    port: number | undefined;
}

export interface S3StandIn {
    url: string;
    seen: SeenRequest[];
    /** Objects by key: what was uploaded, or a generated one of the size given. */
    objects: Map<string, { size: number; sha256?: string }>;
    openUploads: Set<string>;
    /** Bytes of the GET bodies handed to the socket so far. */
    sent: number;
    /** GET bodies whose reader went away before the end. */
    abandoned: number;
    /** Answer the next request of this kind with this status. */
    failNext: { method: string; query?: string; status: number } | null;
    /** Send this many bytes of each GET body and then nothing more; -1: never answer at all. */
    stallAfter: number | null;
    /** Parts listed per page. */
    partsPerPage: number;
    /** Requests in progress whose connection the client closed. */
    hungUp: number;
    close(): Promise<void>;
}

const xml = (tag: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?><${tag}>${body}</${tag}>`;

const hmac = (key: crypto.BinaryLike, text: string) => crypto.createHmac('sha256', key).update(text).digest();
const uriEncode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Whether a signed address was signed for this very request, its length included, and still works. */
function signedAddressHolds(req: http.IncomingMessage, url: URL, secret: string): boolean {
    const q = url.searchParams;
    const at = q.get('X-Amz-Date') ?? '';
    const signedAt = Date.parse(at.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    if (!(Date.now() < signedAt + Number(q.get('X-Amz-Expires')) * 1000)) return false;
    const [, day, region, service] = (q.get('X-Amz-Credential') ?? '').split('/');
    const query = [...q].filter(([k]) => k !== 'X-Amz-Signature').map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).sort().join('&');
    const names = (q.get('X-Amz-SignedHeaders') ?? '').split(';');
    const canonical = [req.method, url.pathname, query, ...names.map((h) => `${h}:${req.headers[h] ?? ''}`), '', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
    const text = ['AWS4-HMAC-SHA256', at, `${day}/${region}/${service}/aws4_request`, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n');
    const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), service), 'aws4_request');
    return names.includes('content-length') && hmac(key, text).toString('hex') === q.get('X-Amz-Signature');
}

export async function startS3StandIn(bucket: string, secret = 'secret'): Promise<S3StandIn> {
    const uploads = new Map<string, Array<{ size: number; md5: string; bytes: Buffer }>>();
    const kept = new WeakMap<object, Buffer>();
    const keep = (key: string, bytes: Buffer | null, object: { size: number; sha256: string }) => {
        state.objects.set(key, object);
        if (bytes) kept.set(object, bytes);
    };
    const state: S3StandIn = {
        url: '', seen: [], objects: new Map(), openUploads: new Set(), sent: 0, abandoned: 0, failNext: null, stallAfter: null, partsPerPage: 1000, hungUp: 0,
        close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
    };

    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://store');
        const key = decodeURIComponent(url.pathname.slice(`/${bucket}`.length + 1));
        const query = url.searchParams;
        const body: Buffer[] = [];
        req.on('data', (c: Buffer) => body.push(c));
        req.on('end', () => {
            const bytes = Buffer.concat(body);
            state.seen.push({ method: req.method ?? '', key, query, headers: req.headers, bodyBytes: bytes.length, port: req.socket.remotePort });
            const fail = (status: number, code: string) => { res.statusCode = status; res.end(req.method === 'HEAD' ? undefined : xml('Error', `<Code>${code}</Code>`)); };

            const planned = state.failNext;
            if (planned && planned.method === req.method && (!planned.query || query.has(planned.query))) {
                state.failNext = null;
                return fail(planned.status, 'Planned');
            }
            const own = [...Object.keys(req.headers), ...query.keys()].find((h) => /^x-amz-(checksum|sdk-checksum|trailer)/i.test(h));
            if (own || /aws-chunked/.test(req.headers['content-encoding'] ?? '')) return fail(400, 'InvalidArgument');

            if (req.method === 'POST' && query.has('uploads')) {
                const id = crypto.randomUUID();
                uploads.set(id, []);
                state.openUploads.add(id);
                return res.end(xml('InitiateMultipartUploadResult', `<UploadId>${id}</UploadId>`));
            }
            const uploadId = query.get('uploadId');
            const parts = uploadId ? uploads.get(uploadId) : undefined;
            if (uploadId && (!parts || !state.openUploads.has(uploadId))) return fail(404, 'NoSuchUpload');

            if (req.method === 'PUT') {
                const md5 = crypto.createHash('md5').update(bytes);
                const [base64, hex] = [md5.copy().digest('base64'), md5.digest('hex')];
                if (query.has('X-Amz-Signature')) {
                    if (!signedAddressHolds(req, url, secret)) return fail(403, 'SignatureDoesNotMatch');
                } else if (!req.headers['content-md5']) return fail(400, 'MissingContentMD5');
                else if (req.headers['content-md5'] !== base64) return fail(400, 'BadDigest');
                if (parts) parts[Number(query.get('partNumber')) - 1] = { size: bytes.length, md5: hex, bytes };
                else keep(key, bytes, { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
                res.setHeader('ETag', `"${hex}"`);
                return res.end();
            }
            if (req.method === 'POST' && parts) {
                const named = [...bytes.toString().matchAll(/<ETag>(?:&quot;|")?([0-9a-f]+)/g)].map((m) => m[1]);
                if (named.length !== parts.length || named.some((etag, i) => etag !== parts[i].md5)) return fail(400, 'InvalidPart');
                if (parts.slice(0, -1).some((p) => p.size < 5 * 1024 * 1024 || p.size !== parts[0].size)) return fail(400, 'EntityTooSmall');
                const whole = crypto.createHash('sha256');
                for (const p of parts) whole.update(p.bytes);
                const size = parts.reduce((n, p) => n + p.size, 0);
                keep(key, size <= KEPT_BYTES ? Buffer.concat(parts.map((p) => p.bytes)) : null, { size, sha256: whole.digest('hex') });
                state.openUploads.delete(uploadId!);
                return res.end(xml('CompleteMultipartUploadResult', `<Key>${key}</Key><ETag>"x"</ETag>`));
            }
            if (req.method === 'DELETE') {
                if (uploadId) state.openUploads.delete(uploadId);
                else state.objects.delete(key);
                res.statusCode = 204;
                return res.end();
            }
            if (req.method === 'GET' && query.get('list-type') === '2') {
                const keys = [...state.objects].filter(([k]) => k.startsWith(query.get('prefix') ?? ''));
                return res.end(xml('ListBucketResult', keys.map(([k, o]) => `<Contents><Key>${k}</Key><Size>${o.size}</Size></Contents>`).join('') + '<IsTruncated>false</IsTruncated>'));
            }

            if (req.method === 'GET' && parts) {
                const after = Number(query.get('part-number-marker') ?? 0);
                const held = Object.keys(parts).map(Number).filter((i) => i + 1 > after);
                const page = held.slice(0, state.partsPerPage);
                return res.end(xml('ListPartsResult', page.map((i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>"${parts[i].md5}"</ETag><Size>${parts[i].size}</Size></Part>`).join('')
                    + `<IsTruncated>${held.length > page.length}</IsTruncated><NextPartNumberMarker>${(page.at(-1) ?? 0) + 1}</NextPartNumberMarker>`));
            }

            const object = state.objects.get(key);
            if (!object) return fail(404, 'NoSuchKey');
            if (req.method === 'GET' && state.stallAfter !== null) {
                res.on('close', () => { state.hungUp += 1; });
                if (state.stallAfter < 0) return;
                res.setHeader('Content-Length', String(object.size));
                return void res.write(generatedBytes(0, state.stallAfter));
            }
            res.setHeader('ETag', '"x"');
            if (req.method === 'HEAD') {
                res.setHeader('Content-Length', String(object.size));
                return res.end();
            }
            const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
            const from = range ? Number(range[1]) : 0;
            const to = range && range[2] ? Math.min(Number(range[2]), object.size - 1) : object.size - 1;
            res.statusCode = range ? 206 : 200;
            res.setHeader('Content-Length', String(to - from + 1));
            let at = from;
            const held = kept.get(object);
            const out = new Readable({
                read() {
                    if (at > to) return void this.push(null);
                    const length = Math.min(PIECE, to - at + 1);
                    const piece = held ? held.subarray(at, at + length) : generatedBytes(at, length);
                    at += piece.length;
                    state.sent += piece.length;
                    this.push(piece);
                },
            });
            res.on('close', () => { if (at <= to) state.abandoned += 1; out.destroy(); });
            out.pipe(res);
        });
    });
    await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
    state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return state;
}
