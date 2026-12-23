import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import MiniSearch from '../vendor/minisearch/minisearch.js';
import { idbGet, idbPut, idbDel } from './store.js';
import { annotate, label } from './citations.js';
import { extractNames } from './entities.js';

export { annotate, label, extractNames };

const V = '/static/vendor/pdfjs/';
pdfjs.GlobalWorkerOptions.workerSrc = V + 'pdf.worker.min.mjs';
const PDF_OPTS = {
  cMapUrl: V + 'cmaps/',
  cMapPacked: true,
  standardFontDataUrl: V + 'standard_fonts/',
  wasmUrl: V + 'wasm/',
  iccUrl: V + 'iccs/',
};

export const STAGES = [
  'Reading the text of each page',
  'Running OCR on scanned pages',
  'Splitting pages into sections',
  'Extracting names, companies and places',
  'Building the search index',
];
const CHUNK = 1100;
const MIN_TEXT = 40;

let ocrWorker = null;

async function getOcr() {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) throw new Error('OCR library not loaded');
  ocrWorker = await window.Tesseract.createWorker('eng', 1, {
    workerPath: '/static/vendor/tesseract/worker.min.js',
    corePath: '/static/vendor/tesseract/core',
    langPath: '/static/vendor/tesseract/lang',
    gzip: true,
  });
  return ocrWorker;
}

async function endOcr() {
  if (ocrWorker) {
    try { await ocrWorker.terminate(); } catch { }
    ocrWorker = null;
  }
}

async function ocrPage(page) {
  const vp = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const w = await getOcr();
  const { data } = await w.recognize(canvas);
  canvas.width = canvas.height = 0;
  return data.text || '';
}

function pageText(tc) {
  let s = '';
  for (const it of tc.items) {
    if ('str' in it) s += it.str + (it.hasEOL ? '\n' : '');
  }
  return s.replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function split(text) {
  const out = [];
  let buf = '';
  const paras = text.split(/\n\s*\n|(?<=[.!?])\s+(?=[A-Z“"(])/);
  for (const p of paras) {
    if ((buf + ' ' + p).length > CHUNK && buf) {
      out.push(buf.trim());
      buf = buf.slice(-150) + ' ';
    }
    buf += p + ' ';
    while (buf.length > CHUNK * 1.6) {
      out.push(buf.slice(0, CHUNK).trim());
      buf = buf.slice(CHUNK - 150);
    }
  }
  if (buf.trim().length > 20) out.push(buf.trim());
  return out;
}

export async function ingest(files, { ocr = true, onProgress = () => { }, cancelled = () => false, startId = 0 } = {}) {
  const st = { stage: 0, p: 0, txt: '', counts: ['', '', '', '', ''] };
  const tell = () => onProgress({ ...st, counts: [...st.counts] });
  const pages = [];
  const meta = { files: [], ocrPages: 0, ocrSkipped: 0, failed: 0 };
  const total = files.length;
  let ocrDone = 0;
  let ocrFound = 0;
  try {
    for (let i = 0; i < total; i++) {
      if (cancelled()) throw new DOMException('Stopped', 'AbortError');
      const f = files[i];
      const name = f.webkitRelativePath || f.name;
      st.stage = 0;
      st.p = (i / total) * 0.8;
      st.txt = `Reading ${name} (${i + 1} of ${total})`;
      st.counts[0] = `${i} of ${total} files`;
      tell();
      let doc;
      let task;
      try {
        task = pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()), ...PDF_OPTS });
        doc = await task.promise;
      } catch (e) {
        task?.destroy();
        meta.failed++;
        meta.files.push({
          name,
          pages: 0,
          err: e.name === 'PasswordException' ? 'password protected' : 'could not be read',
        });
        continue;
      }
      const info = { name, pages: doc.numPages, ocr: 0, bytes: f.size };
      for (let p = 1; p <= doc.numPages; p++) {
        if (cancelled()) {
          await task.destroy();
          throw new DOMException('Stopped', 'AbortError');
        }
        const page = await doc.getPage(p);
        let text = pageText(await page.getTextContent());
        if (text.length < MIN_TEXT) {
          ocrFound++;
          if (ocr) {
            st.stage = 1;
            st.txt = `OCR on ${name}, page ${p}`;
            st.counts[1] = `${ocrDone} of ${ocrFound} scanned pages so far`;
            tell();
            try {
              text = (await ocrPage(page)).replace(/[ \t]+/g, ' ').trim();
              info.ocr++;
              meta.ocrPages++;
            } catch (e) {
              console.warn('OCR failed', e);
            }
            ocrDone++;
            st.counts[1] = `${ocrDone} of ${ocrFound} scanned pages so far`;
            st.stage = 0;
          } else {
            meta.ocrSkipped++;
          }
        }
        page.cleanup();
        if (text) pages.push({ f: name, p, t: text });
        if (p % 25 === 0) {
          st.p = ((i + p / doc.numPages) / total) * 0.8;
          st.txt = `Reading ${name}, page ${p} of ${doc.numPages}`;
          tell();
        }
      }
      await task.destroy();
      meta.files.push(info);
    }
  } finally {
    await endOcr();
  }
  st.counts[0] = `${total} of ${total} files`;
  st.counts[1] = ocr ? `${ocrDone} scanned page${ocrDone === 1 ? '' : 's'}` : (ocrFound ? `skipped ${ocrFound}` : 'none needed');

  st.stage = 2;
  st.p = 0.82;
  st.txt = 'Splitting pages into sections';
  tell();
  const chunks = [];
  let id = startId;
  for (const pg of pages) {
    for (const t of split(pg.t)) chunks.push({ id: 'k' + (id++), f: pg.f, p: pg.p, t });
  }
  annotate(chunks);
  st.counts[2] = `${chunks.length.toLocaleString()} sections`;
  if (cancelled()) throw new DOMException('Stopped', 'AbortError');

  st.stage = 3;
  st.p = 0.88;
  st.txt = 'Looking for names, companies and places';
  tell();
  await new Promise(r => setTimeout(r, 0));
  st.counts[3] = '';
  meta.pages = meta.files.reduce((a, x) => a + x.pages, 0);
  meta.textPages = pages.length;
  return { chunks, meta };
}

export function buildIndex(chunks) {
  const ms = new MiniSearch({
    fields: ['t', 'f'],
    storeFields: ['f', 'p', 't'],
    idField: 'id',
    searchOptions: { boost: { t: 2, f: 0.5 }, prefix: true, fuzzy: 0.15, combineWith: 'OR' },
  });
  return ms.addAllAsync(chunks, { chunkSize: 500 }).then(() => ms);
}

const loaded = new Map();
export async function saveChunks(caseId, chunks) { await idbPut('chunks', caseId, chunks); }
export async function dropCase(caseId) { loaded.delete(caseId); await idbDel('chunks', caseId); }
export function isLoaded(caseId) { return loaded.has(caseId); }

export async function openIndex(caseId, chunks) {
  if (!chunks) chunks = (await idbGet('chunks', caseId)) || [];
  if (chunks.length && !('s' in chunks[0])) {
    annotate(chunks);
    await idbPut('chunks', caseId, chunks);
  }
  const ms = await buildIndex(chunks);
  const v = { chunks, ms, byId: new Map(chunks.map(c => [c.id, c])) };
  loaded.set(caseId, v);
  return v;
}

export function getIndex(caseId) { return loaded.get(caseId); }

export async function getChunk(caseId, id) {
  const v = loaded.get(caseId) || await openIndex(caseId);
  return v.byId.get(id);
}

const QSTOP = new Set('a an the of and or to in on for with by from what which who whom whose when where why how did does do is are was were be been being this that these those there their they them it its as at about into any all every each find show tell me list give documents document say says said according trace explain describe summarise summarize anything everything'.split(' '));

export function terms(query) {
  return query.toLowerCase().replace(/[^\p{L}\p{N}\s'’-]/gu, ' ').split(/\s+/).filter(w => w.length > 1 && !QSTOP.has(w));
}

export function search(caseId, query, k = 24, extra = []) {
  const v = loaded.get(caseId);
  if (!v) return [];
  const qt = [...new Set([...terms(query), ...extra.flatMap(terms)])];
  if (!qt.length) return [];
  const res = v.ms.search(qt.join(' '));
  const phrase = (query.match(/"([^"]+)"|“([^”]+)”/g) || []).map(s => s.replace(/["“”]/g, '').toLowerCase());
  for (const r of res) {
    const hit = (r.queryTerms || r.terms || []).length;
    r.score *= 0.5 + hit / qt.length;
    if (phrase.some(p => r.t.toLowerCase().includes(p))) r.score *= 2;
  }
  res.sort((a, b) => b.score - a.score);
  const out = [];
  const perPage = new Map();
  const seen = new Set();
  for (const r of res) {
    const pk = r.f + ':' + r.p;
    const sk = r.t.slice(0, 80);
    if (seen.has(sk) || (perPage.get(pk) || 0) >= 2) continue;
    seen.add(sk);
    perPage.set(pk, (perPage.get(pk) || 0) + 1);
    out.push(v.byId.get(r.id) || { id: r.id, f: r.f, p: r.p, t: r.t });
    if (out.length >= k) break;
  }
  return out;
}

export function overview(caseId, maxChars = 3000) {
  const v = loaded.get(caseId);
  if (!v) return '';
  const firstByFile = new Map();
  for (const c of v.chunks) {
    if (!firstByFile.has(c.f)) firstByFile.set(c.f, c.t);
  }
  let s = '';
  let i = 0;
  for (const [f, t] of firstByFile) {
    if (s.length > maxChars) break;
    s += `\n[${f}] ${t.slice(0, 400)}`;
    if (++i > 12) break;
  }
  return s.trim();
}
