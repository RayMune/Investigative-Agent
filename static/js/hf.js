const HF = 'https://huggingface.co';
const DTYPES = ['q4f16', 'q4', 'fp16', 'int8', 'uint8', 'quantized', 'bnb4', 'fp32'];

export async function hfCacheKeys(id) {
  if (!self.caches) return { c: null, keys: [] };
  const c = await caches.open('transformers-cache');
  return { c, keys: (await c.keys()).filter(r => r.url.includes('/' + id + '/resolve/')) };
}

export async function searchHF(q) {
  const u = `${HF}/api/models?search=${encodeURIComponent(q)}&filter=onnx&pipeline_tag=text-generation&sort=downloads&direction=-1&limit=40`;
  let r;
  try {
    r = await fetch(u);
  } catch {
    throw new Error('Could not reach huggingface.co from this browser.');
  }
  if (!r.ok) throw new Error('Hugging Face search failed (' + r.status + ').');
  return (await r.json()).map(m => ({
    id: m.id || m.modelId,
    downloads: m.downloads || 0,
    likes: m.likes || 0,
    updated: m.lastModified || '',
  }));
}

export async function inspectHF(id) {
  id = String(id || '')
    .trim()
    .replace(/^https?:\/\/huggingface\.co\//, '')
    .replace(/\/(tree|blob|resolve)\/.*$/, '')
    .replace(/\/$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(id)) {
    throw new Error('Give the repository as owner/name, for example LiquidAI/LFM2-1.2B-ONNX.');
  }
  let r;
  try {
    r = await fetch(`${HF}/api/models/${id}?blobs=true`);
  } catch {
    throw new Error('Could not reach huggingface.co from this browser.');
  }
  if (r.status === 401 || r.status === 403) {
    throw new Error('This repository is gated or private. Open it on huggingface.co, accept its terms, or choose a public ONNX version.');
  }
  if (r.status === 404) throw new Error('No repository called ' + id + ' on Hugging Face.');
  if (!r.ok) throw new Error('Hugging Face answered ' + r.status + '.');
  const j = await r.json();
  const files = (j.siblings || []).map(f => ({ n: f.rfilename, size: f.size || 0 }));
  const onnx = files.filter(f => /^onnx\/model(_[a-z0-9]+)?\.onnx$/.test(f.n));
  if (!onnx.length) {
    const alt = await searchHF(id.split('/')[1].replace(/[-_](ONNX|GGUF|MLX|AWQ|GPTQ).*$/i, '')).catch(() => []);
    const e = new Error(
      `${id} has no ONNX weights, so it cannot run in the browser this way. Browsers need an ONNX export of the model.` +
      (alt.length ? ' ONNX versions on the Hub: ' + alt.slice(0, 4).map(a => a.id).join(', ') + '.' : ' Look for a version with -ONNX in its name.')
    );
    e.alternatives = alt.slice(0, 6).map(a => a.id);
    throw e;
  }
  const have = Object.fromEntries(onnx.map(f => [(f.n.match(/model_?([a-z0-9]*)\.onnx$/)[1] || 'fp32'), f]));
  const dtype = DTYPES.find(d => have[d]) || Object.keys(have)[0];
  const base = have[dtype].n.replace(/\.onnx$/, '');
  const size = files
    .filter(f => f.n === base + '.onnx' || f.n.startsWith(base + '.onnx_data'))
    .reduce((a, f) => a + f.size, 0);
  let conf = {};
  try {
    conf = await (await fetch(`${HF}/${id}/resolve/main/config.json`)).json();
  } catch { }
  const tc = conf.text_config || conf;
  const maxCtx = tc.max_position_embeddings || conf.max_position_embeddings || 4096;
  const params = (j.safetensors && j.safetensors.total) || 0;
  return {
    id,
    dtype,
    dtypes: Object.keys(have),
    size,
    type: conf.model_type || '',
    maxCtx,
    ctx: Math.min(maxCtx, 8192),
    params,
    gated: !!j.gated,
  };
}
