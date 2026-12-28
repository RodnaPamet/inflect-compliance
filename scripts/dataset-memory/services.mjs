/**
 * Stands in for the document parser and the embedding service, which are
 * containers of their own. The parser answers a document near the largest the
 * product takes, so what the worker does with the answer is real.
 */
import http from 'node:http';

const PARSE_MS = 4_000;
const TEXTS = 3_000;
const text = (i) => `Абзац ${i}. ${'Складовата наличност се проверява в края на периода и се сравнява с отчета. '.repeat(6)}`;
/** An item as docling-serve writes one: the text twice, and where it stands on the page. */
const item = (i) => {
    const said = i % 20 ? text(i) : `Раздел ${i / 20}`;
    return {
        self_ref: `#/texts/${i}`, parent: { $ref: '#/body' }, children: [], content_layer: 'body', label: i % 20 ? 'text' : 'section_header', level: 1,
        prov: [{ page_no: 1 + Math.floor(i / 10), bbox: { l: 72.024, t: 700.1 - i, r: 523.4160156, b: 680.2 - i, coord_origin: 'BOTTOMLEFT' }, charspan: [0, said.length] }],
        orig: said, text: said,
    };
};
const parsed = JSON.stringify({ status: 'success', document: { json_content: { texts: Array.from({ length: TEXTS }, (_, i) => item(i)), tables: [], pages: {} } } });

http.createServer((req, res) => {
    let bytes = 0;
    const small = [];
    req.on('data', (c) => { bytes += c.length; if (bytes < 4e6) small.push(c); });
    req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url.startsWith('/v1/convert')) return void setTimeout(() => res.end(parsed), PARSE_MS);
        const { input, model } = JSON.parse(Buffer.concat(small).toString());
        const size = Number(process.env.AI_EMBED_LOCAL_DIMENSIONS);
        res.end(JSON.stringify({ model, data: input.map((t, index) => ({ index, embedding: Array.from({ length: size }, (_, i) => Math.sin(i + t.length + index)) })) }));
    });
}).listen(Number(process.env.GATE_SERVICES_PORT), '127.0.0.1', () => console.log('services', parsed.length));
