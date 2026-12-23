import { env, AutoTokenizer, AutoModelForCausalLM, InterruptableStoppingCriteria } from '../vendor/transformers/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('../vendor/ort/ort-wasm-simd-threaded.asyncify.mjs', import.meta.url).href,
  wasm: new URL('../vendor/ort/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url).href,
};

let tok = null;
let model = null;
let loaded = null;
const stop = new InterruptableStoppingCriteria();
const msg = e => String(e?.message || e || 'Unknown error');

async function load({ id, dtype, device }) {
  if (model) {
    try { await model.dispose(); } catch { }
    model = null;
    tok = null;
    loaded = null;
  }
  const files = {};
  const progress_callback = p => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      const v = Object.values(files);
      const got = v.reduce((a, x) => a + x[0], 0);
      const all = v.reduce((a, x) => a + x[1], 0);
      postMessage({
        type: 'progress',
        progress: all ? got / all : 0,
        text: `Downloading ${p.file} (${Math.round(got / 1e6)} of ${Math.round(all / 1e6)} MB)`,
      });
    } else if (p.status === 'ready') {
      postMessage({ type: 'progress', progress: 1, text: 'Starting the model on the GPU' });
    }
  };
  tok = await AutoTokenizer.from_pretrained(id, { progress_callback });
  model = await AutoModelForCausalLM.from_pretrained(id, { dtype, device, progress_callback });
  postMessage({ type: 'progress', progress: 1, text: 'Warming up' });
  const warm = tok.apply_chat_template([{ role: 'user', content: 'Hi' }], { add_generation_prompt: true, return_dict: true });
  await model.generate({ ...warm, max_new_tokens: 1 });
  loaded = id;
}

function chatInputs(messages) {
  try {
    return tok.apply_chat_template(messages, { add_generation_prompt: true, return_dict: true, enable_thinking: false });
  } catch {
    const sys = messages.find(m => m.role === 'system');
    const rest = messages.filter(m => m.role !== 'system');
    if (sys && rest[0]) rest[0] = { ...rest[0], content: sys.content + '\n\n' + rest[0].content };
    return tok.apply_chat_template(rest, { add_generation_prompt: true, return_dict: true });
  }
}

async function generate({ messages, max_tokens, ctx }) {
  if (!model) throw new Error('The model is not loaded.');
  stop.reset();
  const inputs = chatInputs(messages);
  const n = inputs.input_ids.dims[1];
  if (ctx && n + max_tokens > ctx) {
    const e = new Error(`The prompt is ${n} tokens, too long for a ${ctx}-token context.`);
    e.tooLong = n;
    throw e;
  }
  const out = await model.generate({
    ...inputs,
    max_new_tokens: max_tokens,
    do_sample: false,
    repetition_penalty: 1.05,
    stopping_criteria: stop,
  });
  const text = tok.batch_decode(out.slice(null, [n, null]), { skip_special_tokens: true })[0] || '';
  return {
    text: text.replace(/<think>[\s\S]*?<\/think>/g, '').trim(),
    interrupted: stop.interrupted,
    tokens: n,
  };
}

self.onmessage = async ({ data: m }) => {
  if (m.type === 'interrupt') {
    stop.interrupt();
    return;
  }
  try {
    if (m.type === 'load') {
      await load(m);
      postMessage({ type: 'loaded', rid: m.rid, id: loaded });
    } else if (m.type === 'generate') {
      postMessage({ type: 'result', rid: m.rid, ...(await generate(m)) });
    }
  } catch (e) {
    console.error(e);
    postMessage({ type: 'error', rid: m.rid, error: msg(e), tooLong: e.tooLong || 0 });
  }
};
