import * as L from './llm.js';
import { $, fmt, toast } from './utils.js';
import { S, cfg, cur, fixCase, keys, modelLabel, runtime, save } from './state.js';
import { ensureIndex } from './cases.js';
import { bannerHTML, caseHTML, hdrHTML, startHTML } from './views.js';
import { bindEvents, goStep } from './events.js';
import { fetchSubagentRoles } from './subagents.js';

runtime.keysRef = keys;

function renderHdr() {
  $('#hdr').innerHTML = hdrHTML();
}

function renderBanner() {
  $('#banner').innerHTML = bannerHTML();
}

function renderRaw() {
  renderHdr();
  renderBanner();
  const c = cur();
  const app = $('#app');
  if (!c) {
    app.innerHTML = startHTML();
    return;
  }
  const flash = runtime.ui.flash;
  runtime.ui.flash = false;
  app.innerHTML = caseHTML(c, flash, ensureCatalog);
}

function refocusInner() {
  const a = document.activeElement;
  const id = a.id;
  const dq = a.dataset?.fu;
  const s = a.selectionStart;
  const e = a.selectionEnd;
  renderRaw();
  const n = id ? document.getElementById(id) : dq ? document.querySelector(`[data-fu="${dq}"]`) : null;
  if (n) {
    n.focus({ preventScroll: true });
    try { n.setSelectionRange(s, e); } catch { }
  }
}

function render() {
  const a = document.activeElement;
  if (a && a !== document.body && a.closest('#app,#hdr')) {
    refocusInner();
    return;
  }
  renderRaw();
}

function refocus() {
  const a = document.activeElement;
  const id = a && a.id;
  const dq = a && a.dataset?.fu;
  const s = a && a.selectionStart;
  const e = a && a.selectionEnd;
  render();
  const n = id ? document.getElementById(id) : dq ? document.querySelector(`[data-fu="${dq}"]`) : null;
  if (n) {
    n.focus();
    try { n.setSelectionRange(s, e); } catch { }
  }
}

function updProg() {
  const bar = $('#pbar');
  const txt = $('#ptxt');
  if (bar) bar.style.width = Math.round((runtime.ms.p || 0) * 100) + '%';
  if (txt) txt.textContent = runtime.ms.t || '';
  renderHdr();
}

async function ensureCatalog() {
  if (runtime.catalog) return;
  try {
    runtime.catalog = await L.browserCatalog(S.model.custom);
  } catch (e) {
    runtime.catalog = [];
    console.error(e);
  }
  render();
  refreshCache();
}

async function refreshCache() {
  const id = S.model.browser;
  if (!id) return;
  runtime.cacheState[id] = await L.isCached(id, S.model.custom);
  if (S.model.mode === 'browser') refocus();
}

async function loadModel() {
  const id = S.model.browser;
  const tok = ++runtime.loadTok;
  runtime.ms = { s: 'loading', p: 0, t: 'Starting' };
  runtime.ui.t[1] = true;
  runtime.tp = { s: 'idle' };
  render();
  try {
    await L.loadBrowser(id, S.model.custom, r => {
      if (tok !== runtime.loadTok) return;
      runtime.ms = { s: 'loading', p: r.progress || 0, t: r.text || '' };
      updProg();
    });
    if (tok !== runtime.loadTok) return;
    runtime.ms = { s: 'idle', p: 0, t: '' };
    runtime.cacheState[id] = true;
    save();
    render();
  } catch (e) {
    if (tok !== runtime.loadTok) return;
    runtime.ms = { s: 'err', p: 0, t: String(e.message || e) };
    render();
  }
}

async function testModel() {
  runtime.tp = { s: 'busy' };
  render();
  try {
    const reply = await L.chat(cfg(), {
      system: 'You are a concise assistant to an investigative journalist.',
      user: 'An anonymous source tells you a company director hid payments in offshore accounts. In two sentences, what should you do before reporting it?',
      maxTokens: 160,
    });
    runtime.tp = { s: 'done', reply: reply.replace(/<think>[\s\S]*?<\/think>/g, '').trim() };
    S.ok[S.model.mode === 'browser' ? S.model.browser : modelLabel()] = 1;
    save();
  } catch (e) {
    runtime.tp = { s: 'err', err: e.message };
  }
  render();
}

async function connectLocal() {
  const m = S.model;
  if (!m.endpoint.trim()) {
    runtime.lc = { s: 'err', t: 'Enter the endpoint address first.' };
    render();
    return;
  }
  runtime.lc = { s: 'busy', t: 'Contacting ' + m.endpoint };
  runtime.ui.t[1] = true;
  render();
  try {
    runtime.localModels = await L.listModels({ mode: 'local', endpoint: m.endpoint });
    if (!runtime.localModels.length) {
      throw new Error('The server answered but lists no models. For Ollama, pull one first, for example: ollama pull llama3.2');
    }
    if (!runtime.localModels.includes(m.localModel)) m.localModel = runtime.localModels[0];
    runtime.conn.local = m.endpoint;
    runtime.lc = { s: 'ok', t: '' };
    save();
    render();
  } catch (e) {
    runtime.lc = { s: 'err', t: e.message };
    render();
  }
}

function pickDefault(p, list) {
  if (p === 'anthropic') return list.find(x => x === 'claude-sonnet-5-5') || list[0] || '';
  if (p === 'openai') {
    return list.find(x => /^gpt-5[.\d]*-mini$/.test(x))
      || list.find(x => /^gpt-5/.test(x) && !/nano|pro|codex|chat/.test(x))
      || list.find(x => /^gpt-4\.1/.test(x))
      || list[0]
      || '';
  }
  if (p === 'google') return list.find(x => /flash$/.test(x) && !/lite/.test(x)) || list.find(x => /flash/.test(x)) || list[0] || '';
  return list[0] || '';
}

async function verifyCloud() {
  const m = S.model;
  const p = m.provider;
  if (!keys[p].trim()) {
    runtime.cc = { s: 'err', t: 'Paste your API key first.' };
    render();
    return;
  }
  runtime.cc = { s: 'busy', t: 'Checking the key with ' + L.PROVIDER_NAME[p] };
  runtime.ui.t[1] = true;
  render();
  try {
    const list = await L.listModels({ mode: 'cloud', provider: p, key: keys[p] });
    runtime.cloudModels[p] = list;
    if (!m.cloudModel[p]) m.cloudModel[p] = pickDefault(p, list);
    if (!m.cloudModel[p]) throw new Error('Key accepted, but enter a model name to use.');
    runtime.conn.cloud = p;
    runtime.cc = { s: 'ok', t: '' };
    save();
    render();
  } catch (e) {
    runtime.cc = { s: 'err', t: e.message };
    render();
  }
}

async function hfSearch() {
  runtime.hf.q = ($('#hfQ')?.value || runtime.hf.q).trim() || 'LFM';
  runtime.hf.s = 'busy';
  runtime.hf.t = 'Searching Hugging Face';
  runtime.hf.alt = null;
  refocus();
  try {
    runtime.hf.res = await L.searchHF(runtime.hf.q);
    runtime.hf.s = 'idle';
  } catch (e) {
    runtime.hf.s = 'err';
    runtime.hf.t = e.message;
  }
  refocus();
}

async function hfAdd(id) {
  runtime.hf.s = 'busy';
  runtime.hf.t = 'Checking ' + id + ' on Hugging Face';
  runtime.hf.alt = null;
  refocus();
  try {
    const info = await L.inspectHF(id);
    S.model.hf[info.id] = info;
    L.setHFModels(S.model.hf);
    runtime.loadTok++;
    S.model.browser = info.id;
    runtime.ms = { s: 'idle', p: 0, t: '' };
    runtime.tp = { s: 'idle' };
    runtime.hf.s = 'idle';
    runtime.hf.res = null;
    runtime.hf.repo = '';
    runtime.catalog = null;
    save();
    await ensureCatalog();
    toast(`Added ${info.id} (${info.dtype}, about ${fmt(info.size)})`);
  } catch (e) {
    runtime.hf.s = 'err';
    runtime.hf.t = e.message;
    runtime.hf.alt = e.alternatives || null;
    refocus();
  }
}

const hooks = {
  render,
  renderRaw,
  renderHdr,
  refocus,
  goStep,
  ensureCatalog,
  refreshCache,
  loadModel,
  testModel,
  connectLocal,
  verifyCloud,
  hfSearch,
  hfAdd,
};

bindEvents(hooks);

(async function init() {
  Object.values(S.cases).forEach(fixCase);
  if (S.cur && !S.cases[S.cur]) S.cur = null;
  render();
  fetch('/api/health')
    .then(r => r.json())
    .then(j => { runtime.backend = { ok: !!j.ok, ...j }; })
    .catch(() => { runtime.backend = { ok: false }; })
    .finally(renderBanner);
  fetchSubagentRoles().then(roles => {
    runtime.subagentRoles = roles;
    render();
  });
  await ensureCatalog();
  const c = cur();
  if (c) ensureIndex(c, refocus);
  if (S.model.mode === 'browser' && L.hasWebGPU() && await L.isCached(S.model.browser, S.model.custom) && runtime.ms.s !== 'loading') {
    loadModel();
  }
})();
