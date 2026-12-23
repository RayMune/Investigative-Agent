import { hfCacheKeys, searchHF, inspectHF } from './hf.js';

export { searchHF, inspectHF };

let webllm = null;
const lib = async () => (webllm ||= await import('../vendor/webllm/web-llm.js'));

export const tiny = r => !!r && (/(^|[-_/])(0\.\d+B|\d{2,3}M)([-_]|$)/i.test(r.id) || (r.params && r.params < 9e8));
export const small = r => !!r && !tiny(r) && (/(^|[-_/])(1(\.\d)?B|2B)([-_]|$)/i.test(r.id) || (r.params && r.params < 2.5e9));
export const RECOMMENDED = [
  'Qwen3-1.7B-q4f16_1-MLC',
  'Qwen3-4B-q4f16_1-MLC',
  'Qwen3.5-2B-q4f16_1-MLC',
  'Llama-3.2-3B-Instruct-q4f16_1-MLC',
  'Phi-4-mini-instruct-q4f16_1-MLC',
  'gemma-4-E2B-it-q4f16_1-MLC',
  'SmolLM3-3B-q4f16_1-MLC',
  'Qwen2.5-3B-Instruct-q4f16_1-MLC',
];
const SKIP = /vision|embed|coder|math|base-|Hermes|WizardMath|TinyLlama|stablelm|RedPajama|q0f|q4f32|-1k$|Reasoning|jpn|phi-1_5|phi-2|gemma-2b-it|Qwen2-/i;
export const DEFAULT_BROWSER = 'Qwen3-1.7B-q4f16_1-MLC';
export const CLOUD_DEFAULTS = { anthropic: 'claude-sonnet-5-5', openai: '', google: '' };
export const PROVIDER_NAME = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google' };

let prebuilt = null;
let hfModels = {};
export const isHF = id => /\//.test(id || '');
export function setHFModels(m) { hfModels = m || {}; }

export async function browserCatalog(custom) {
  if (!prebuilt) prebuilt = (await lib()).prebuiltAppConfig;
  const list = prebuilt.model_list.filter(m => !SKIP.test(m.model_id) && (m.vram_required_MB || 0) < 8000);
  const rows = list.map(m => ({
    id: m.model_id,
    name: prettyName(m.model_id),
    vram: m.vram_required_MB,
    url: m.model,
    ctx: m.overrides?.context_window_size || 4096,
    low: !!m.low_resource_required,
    rec: RECOMMENDED.includes(m.model_id),
  }));
  rows.sort((a, b) => (b.rec - a.rec) || (a.rec && b.rec ? RECOMMENDED.indexOf(a.id) - RECOMMENDED.indexOf(b.id) : a.vram - b.vram));
  if (custom && custom.id && custom.url && custom.lib) {
    rows.push({ id: custom.id, name: custom.id + ' (custom)', url: custom.url, ctx: +custom.ctx || 4096, custom: true });
  }
  for (const [id, h] of Object.entries(hfModels)) {
    rows.push({
      id,
      name: id,
      url: 'https://huggingface.co/' + id,
      ctx: h.ctx || 4096,
      vram: h.size ? Math.round(h.size / 1e6 * 1.3) : 0,
      hf: true,
      dtype: h.dtype,
      type: h.type,
      params: h.params,
    });
  }
  return rows;
}

export function appConfig(custom) {
  if (!prebuilt) return undefined;
  const list = [...prebuilt.model_list];
  if (custom && custom.id && custom.url && custom.lib) {
    list.push({
      model: custom.url.replace(/\/$/, ''),
      model_id: custom.id,
      model_lib: custom.lib,
      overrides: { context_window_size: +custom.ctx || 4096 },
    });
  }
  return { model_list: list };
}

export function prettyName(id) {
  if (isHF(id)) return id.split('/')[1].replace(/[-_]ONNX$/i, '');
  return id.replace(/-q4f16_1-MLC.*$/, '').replace(/-Instruct|-instruct|-it$/g, '').replace(/-it-/, ' ').replace(/-/g, ' ');
}

export const hasWebGPU = () => !!navigator.gpu;

let engine = null;
let engineId = null;
let worker = null;
let tjs = null;
let tjsRid = 0;
const tjsWait = new Map();

export const loadedBrowserModel = () => engineId;

export async function isCached(id, custom) {
  try {
    if (isHF(id)) {
      const { keys } = await hfCacheKeys(id);
      return !!keys?.some(r => /\.onnx(_data)?(_\d+)?$/.test(r.url));
    }
    await browserCatalog();
    return await (await lib()).hasModelInCache(id, appConfig(custom));
  } catch {
    return false;
  }
}

export async function deleteCached(id, custom) {
  if (isHF(id)) {
    const { c, keys } = await hfCacheKeys(id);
    for (const k of keys || []) await c.delete(k);
    return;
  }
  await (await lib()).deleteModelAllInfoInCache(id, appConfig(custom));
}

function tjsWorker(onProgress) {
  if (!tjs) {
    tjs = new Worker(new URL('./tjs-worker.js', import.meta.url), { type: 'module' });
    tjs.onmessage = ({ data: m }) => {
      if (m.type === 'progress') {
        tjs.onProgress && tjs.onProgress({ progress: m.progress, text: m.text });
        return;
      }
      const w = tjsWait.get(m.rid);
      if (!w) return;
      tjsWait.delete(m.rid);
      if (m.type === 'error') {
        const e = new Error(m.error);
        e.tooLong = m.tooLong;
        w.reject(e);
      } else {
        w.resolve(m);
      }
    };
    tjs.onerror = e => {
      for (const w of tjsWait.values()) {
        w.reject(new Error('The model worker crashed: ' + (e.message || 'out of GPU memory?')));
      }
      tjsWait.clear();
    };
  }
  tjs.onProgress = onProgress;
  return tjs;
}

function tjsCall(m) {
  const rid = ++tjsRid;
  return new Promise((resolve, reject) => {
    tjsWait.set(rid, { resolve, reject });
    tjs.postMessage({ ...m, rid });
  });
}

export async function loadBrowser(id, custom, onProgress) {
  if (!hasWebGPU()) {
    throw new Error('This browser has no WebGPU. Use a recent Chrome or Edge, or choose a local or cloud model.');
  }
  if (isHF(id)) {
    engineId = null;
    if (engine) {
      try { await engine.unload(); } catch { }
      worker?.terminate();
      engine = null;
    }
    const h = hfModels[id];
    if (!h) throw new Error('Check the repository first.');
    tjsWorker(onProgress);
    try {
      await tjsCall({ type: 'load', id, dtype: h.dtype, device: 'webgpu' });
    } catch (e) {
      tjs.terminate();
      tjs = null;
      throw new Error(
        /memory|allocate|OOM/i.test(e.message)
          ? 'Not enough GPU memory for this model. Try a smaller one or close other tabs. (' + e.message + ')'
          : /Failed to fetch|NetworkError|network/i.test(e.message)
            ? 'Could not download the model from huggingface.co. Check your connection, and that the repository is public. (' + e.message + ')'
            : e.message
      );
    }
    engineId = id;
    return;
  }
  if (tjs) {
    tjs.terminate();
    tjs = null;
  }
  const w = await lib();
  await browserCatalog();
  if (!hasWebGPU()) {
    throw new Error('This browser has no WebGPU. Use a recent Chrome or Edge, or choose a local or cloud model.');
  }
  const cfg = { appConfig: appConfig(custom), initProgressCallback: r => onProgress && onProgress(r) };
  engineId = null;
  if (engine) {
    try { await engine.unload(); } catch { }
    worker.terminate();
    engine = null;
  }
  worker = new Worker(new URL('./webllm-worker.js', import.meta.url), { type: 'module' });
  try {
    engine = await w.CreateWebWorkerMLCEngine(worker, id, cfg);
  } catch (e) {
    worker.terminate();
    engine = null;
    throw e;
  }
  engineId = id;
  return engine;
}

export async function unloadBrowser() {
  if (engine) {
    try { await engine.unload(); } catch { }
  }
  if (tjs) {
    tjs.terminate();
    tjs = null;
  }
  engineId = null;
}

export function budget(cfg) {
  if (cfg.mode === 'browser') {
    const ctx = cfg.ctx || 4096;
    const out = Math.min(1000, Math.floor(ctx * 0.25));
    const chars = Math.max(2000, Math.floor((ctx - out - 450) * 2.6));
    return { chars, out, sources: Math.max(2, Math.min(5, Math.floor(chars / 3500))), passages: 4 };
  }
  if (cfg.mode === 'local') return { chars: 14000, out: 2048, sources: 3, passages: 8 };
  return { chars: 70000, out: 16000, sources: 5, passages: 20 };
}

let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => { });
  return p;
}

export async function post(path, payload, signal) {
  let r;
  try {
    r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('The app server is not reachable. Is python app.py running?');
  }
  let j = null;
  try { j = await r.json(); } catch { }
  if (!r.ok) throw new Error((j && j.error) || ('Server error ' + r.status));
  return j;
}

export function chat(cfg, { system, user, json = false, maxTokens, signal }) {
  const b = budget(cfg);
  const mt = maxTokens || b.out;
  if (cfg.mode === 'browser' && isHF(cfg.browser)) {
    return serial(async () => {
      if (!tjs || engineId !== cfg.browser) throw new Error('The browser model is not loaded.');
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const onAbort = () => tjs?.postMessage({ type: 'interrupt' });
      signal?.addEventListener('abort', onAbort);
      try {
        const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }];
        const r = await tjsCall({ type: 'generate', messages, max_tokens: mt, ctx: cfg.ctx });
        if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
        return r.text || '';
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    });
  }
  if (cfg.mode === 'browser') {
    return serial(async () => {
      if (!engine || engineId !== cfg.browser) throw new Error('The browser model is not loaded.');
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const onAbort = () => engine.interruptGenerate();
      signal?.addEventListener('abort', onAbort);
      const req = {
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
        max_tokens: mt,
        temperature: 0.2,
      };
      if (/qwen3|minicpm5/i.test(cfg.browser)) req.extra_body = { enable_thinking: false };
      try {
        let res;
        if (json) {
          try {
            res = await engine.chat.completions.create({ ...req, response_format: { type: 'json_object' } });
          } catch (e) {
            if (signal?.aborted) throw e;
            res = null;
          }
        }
        if (!res) res = await engine.chat.completions.create(req);
        if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
        return res.choices[0].message.content || '';
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    });
  }
  const payload = { system, messages: [{ role: 'user', content: user }], json, max_tokens: mt };
  if (cfg.mode === 'local') Object.assign(payload, { provider: 'local', base_url: cfg.endpoint, model: cfg.model });
  else Object.assign(payload, { provider: cfg.provider, model: cfg.model, api_key: cfg.key });
  const run = () => post('/api/llm', payload, signal).then(j => j.text || '');
  return cfg.mode === 'local' ? serial(run) : run();
}

export async function listModels(cfg) {
  const p = cfg.mode === 'local'
    ? { provider: 'local', base_url: cfg.endpoint }
    : { provider: cfg.provider, api_key: cfg.key };
  return (await post('/api/models', p)).models || [];
}

export function parseJSON(text) {
  let t = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
  const start = t.indexOf('{');
  if (start < 0) throw new Error('The model did not return JSON');
  t = t.slice(start);
  const tries = [t];
  for (let end = t.lastIndexOf('}'); end > 0; end = t.lastIndexOf('}', end - 1)) {
    tries.push(t.slice(0, end + 1));
    if (tries.length > 8) break;
  }
  for (const s of tries) {
    for (const v of [s, s.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"')]) {
      try { return JSON.parse(v); } catch { }
    }
  }
  const fixed = closeJSON(t);
  try { return JSON.parse(fixed); } catch { }
  throw new Error('The model returned JSON that could not be read');
}

function closeJSON(s) {
  const st = [];
  let inStr = false;
  let esc = false;
  let out = '';
  for (const ch of s) {
    out += ch;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') st.push(ch);
    else if (ch === '}' || ch === ']') st.pop();
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, '').replace(/,\s*"[^"]*"\s*:?\s*$/, '');
  while (st.length) out += st.pop() === '{' ? '}' : ']';
  return out.replace(/,\s*([}\]])/g, '$1');
}
