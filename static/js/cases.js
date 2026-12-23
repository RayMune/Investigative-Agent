import * as D from './docs.js';
import { idbDelPrefix, idbGet, idbPut } from './store.js';
import { $, download, num, slug, toast } from './utils.js';
import { S, cur, docsDone, fixCase, log, modelReady, runtime, save } from './state.js';

export const isPdf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

export async function ensureIndex(c, onDone) {
  if (!docsDone(c) || D.isLoaded(c.id)) return;
  try {
    await D.openIndex(c.id);
    if (onDone) onDone();
  } catch (e) {
    log(c, 'Could not load the document index: ' + e.message, 1);
  }
}

export function updIng() {
  const ing = runtime.ing;
  if (!ing) return;
  const bar = $('#ibar');
  const txt = $('#itxt');
  if (bar) bar.style.width = Math.round(ing.p * 100) + '%';
  if (txt) txt.textContent = ing.txt;
  document.querySelectorAll('[data-stg]').forEach(li => {
    const k = +li.dataset.stg;
    li.className = k < ing.stage ? 'ok' : k === ing.stage ? 'on' : '';
    const sp = li.querySelector('span');
    if (sp) sp.textContent = ing.counts[k] || '';
  });
}

export function handleFiles(list, hooks) {
  const files = [...list].filter(isPdf);
  if (!files.length) {
    runtime.docMsg = 'No PDFs found in that selection. Choose PDF files or a folder that contains them.';
    hooks.render();
    return;
  }
  ingest(files, hooks);
}

export async function ingest(files, hooks) {
  const c = cur();
  if (!c || !modelReady() || runtime.ing) return;
  const cid = c.id;
  runtime.docMsg = '';
  runtime.ing = { cid, stage: 0, p: 0, txt: 'Starting', counts: ['', '', '', '', ''], stop: false };
  runtime.ui.t[2] = true;
  log(c, `Reading ${num(files.length)} PDF${files.length > 1 ? 's' : ''} on this device. Nothing is uploaded.`);
  save();
  hooks.render();
  try {
    const startId = c.docs?.nextId || 0;
    const res = await D.ingest(files, {
      ocr: runtime.ocrOn,
      startId,
      cancelled: () => runtime.ing?.stop,
      onProgress: s => {
        if (runtime.ing) {
          Object.assign(runtime.ing, s);
          updIng();
        }
      },
    });
    const prev = docsDone(c) ? ((D.getIndex(cid)?.chunks) || (await idbGet('chunks', cid)) || []) : [];
    const all = prev.concat(res.chunks);
    runtime.ing.stage = 3;
    runtime.ing.p = 0.9;
    runtime.ing.txt = 'Looking for names, companies and places';
    updIng();
    await new Promise(r => setTimeout(r, 20));
    const names = D.extractNames(all, 60);
    runtime.ing.counts[3] = `${names.length} recurring names`;
    runtime.ing.stage = 4;
    runtime.ing.p = 0.95;
    runtime.ing.txt = `Indexing ${num(all.length)} sections`;
    updIng();
    await D.openIndex(cid, all);
    await D.saveChunks(cid, all);
    const old = c.docs || { n: 0, bytes: 0, pages: 0, ocr: 0, files: [] };
    const okFiles = res.meta.files.filter(f => !f.err);
    c.docs = {
      n: old.n + okFiles.length,
      bytes: old.bytes + okFiles.reduce((a, f) => a + (f.bytes || 0), 0),
      pages: old.pages + res.meta.pages,
      ocr: old.ocr + res.meta.ocrPages,
      ocrSkipped: (old.ocrSkipped || 0) + res.meta.ocrSkipped,
      secs: all.length,
      files: old.files.concat(res.meta.files.map(f => ({ name: f.name, pages: f.pages, ocr: f.ocr || 0, err: f.err || '' }))),
      names,
      nextId: startId + res.chunks.length,
      at: Date.now(),
    };
    const failed = res.meta.files.filter(f => f.err).length;
    log(
      c,
      `Indexed ${num(okFiles.length)} file${okFiles.length === 1 ? '' : 's'}: ${num(res.meta.pages)} pages, ${num(res.meta.ocrPages)} read with OCR, ${num(res.chunks.length)} sections.` +
      (failed ? ` ${failed} file${failed > 1 ? 's' : ''} could not be read.` : '') +
      (res.meta.ocrSkipped ? ` ${num(res.meta.ocrSkipped)} scanned pages were skipped because OCR was off.` : '')
    );
    if (!res.chunks.length) runtime.docMsg = 'No text was found in those files. If they are scans, turn on OCR and add them again.';
    runtime.ing = null;
    save();
    hooks.render();
    if (res.chunks.length) {
      runtime.ui.t[2] = false;
      runtime.ui.t[3] = true;
      hooks.render();
      hooks.goStep(3);
      setTimeout(() => $('#askq')?.focus({ preventScroll: true }), 300);
    }
  } catch (e) {
    const stopped = e.name === 'AbortError';
    log(c, stopped ? 'You stopped reading the documents. Nothing from that batch was kept.' : 'Reading the documents failed: ' + e.message, !stopped);
    if (!stopped) console.error(e);
    runtime.docMsg = stopped ? 'Stopped. Nothing from that batch was kept.' : 'Reading the documents failed: ' + e.message;
    runtime.ing = null;
    save();
    hooks.render();
  }
}

export function startCase(topic, kind, render) {
  const id = 'c' + Date.now();
  const c = {
    id,
    topic,
    kind,
    docs: null,
    threads: [],
    sources: [],
    findings: [],
    log: [],
    created: Date.now(),
    draft: kind === 'topic' ? topic : '',
  };
  log(
    c,
    kind === 'trove'
      ? 'Case opened. Set up a model, then load your documents. Nothing has been searched or sent.'
      : 'Case opened. Nothing is searched or sent until you ask.'
  );
  S.cases[id] = c;
  S.cur = id;
  runtime.ui.t = {};
  runtime.ui.cases = false;
  runtime.tp = { s: 'idle' };
  save();
  render();
}

export function openCase(id, hooks) {
  S.cur = id;
  runtime.ui.t = {};
  runtime.ui.cases = false;
  runtime.tp = { s: 'idle' };
  save();
  hooks.render();
  const c = cur();
  if (c) ensureIndex(c, hooks.refocus);
}

export async function deleteCase(id, render) {
  const c = S.cases[id];
  if (!c) return;
  if (!confirm(`Delete the case “${c.topic || 'Untitled investigation'}” and its indexed documents from this browser? This cannot be undone.`)) return;
  delete S.cases[id];
  if (S.cur === id) S.cur = null;
  save();
  render();
  D.dropCase(id).catch(() => { });
  idbDelPrefix('texts', id + ':').catch(() => { });
}

export async function exportCase() {
  const c = cur();
  if (!c) return;
  const chunks = docsDone(c) ? (D.getIndex(c.id)?.chunks || await idbGet('chunks', c.id) || []) : [];
  const texts = {};
  for (const s of c.sources) {
    if (s.kind === 'web') {
      const t = await idbGet('texts', c.id + ':' + s.id).catch(() => null);
      if (t) texts[s.id] = t;
    }
  }
  download(JSON.stringify({ format: 'ija-case', version: 3, case: c, chunks, texts }), slug(c.topic) + '.case.json', 'application/json');
}

export async function importCase(file, hooks) {
  try {
    const j = JSON.parse(await file.text());
    if (j.format !== 'ija-case' || !j.case) throw new Error('Not a case file');
    const c = j.case;
    c.id = 'c' + Date.now();
    fixCase(c);
    if (j.chunks?.length) await D.saveChunks(c.id, j.chunks);
    for (const [sid, t] of Object.entries(j.texts || {})) await idbPut('texts', c.id + ':' + sid, t);
    log(c, 'Case imported from a file.');
    S.cases[c.id] = c;
    openCase(c.id, hooks);
    toast('Case imported');
  } catch (e) {
    toast('Could not import: ' + e.message);
  }
}

export async function walk(entries, out = []) {
  for (const en of entries) {
    if (en.isFile) out.push(await new Promise((res, rej) => en.file(res, rej)));
    else if (en.isDirectory) {
      const rd = en.createReader();
      let batch;
      do {
        batch = await new Promise((res, rej) => rd.readEntries(res, rej));
        await walk(batch, out);
      } while (batch.length);
    }
  }
  return out;
}
