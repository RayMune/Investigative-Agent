import * as L from './llm.js';
import * as D from './docs.js';
import { collectAnswerLeads } from './entities.js';
import { esc, ext, fmt, gb, num, safeUrl } from './utils.js';
import { S, catRow, cfg, cur, docsDone, infLoc, modelLabel, modelReady, runtime } from './state.js';
import { DEPTH } from './agent.js';
import { FALLBACK_ROLES } from './subagents.js';

export function noticeMain() {
  const m = S.model;
  if (m.mode === 'browser') return 'Your model runs in this browser. When you ask it to search the open web, this app’s server sends your question to free search engines and fetches the pages they return.';
  if (m.mode === 'local') return `Your model runs at ${esc(m.endpoint)}; this app’s server relays prompts to it. Open-web searches go from this app’s server to free search engines.`;
  return `Your model runs at ${esc(L.PROVIDER_NAME[m.provider])}. Prompts, including source excerpts, are relayed to it by this app’s server. Open-web searches go to free search engines.`;
}

export function noticeHTML(c) {
  const m = S.model;
  const docs = c.kind === 'trove' || docsDone(c);
  let h = `<p>${noticeMain()}</p>`;
  if (m.mode === 'cloud') h += '<p class="muted">Your API key is held in this tab and sent with each request. The app’s server passes it to the provider and does not store or log it.</p>';
  if (docs) h += '<p class="muted">Your PDFs are read and indexed in this tab. Files are never uploaded or sent to the search engines.</p>';
  if (docs && m.mode === 'cloud') h += '<p class="warn">Passages from your documents that the model reads are sent to the provider. Choose an in-browser or locally hosted model if the files must stay on this machine.</p>';
  return h;
}

export function whereHTML(c) {
  const docs = c.kind === 'trove' || docsDone(c);
  return `<div class="cells"><div class="cell"><b>Inference</b>${esc(infLoc())}</div><div class="cell"><b>Retrieval</b>${docs ? 'Your PDFs are searched on this device. The web is searched only when you ask' : 'Free web search through this app’s server. It runs only when you ask'}</div></div><div class="note">${noticeHTML(c)}</div>`;
}

export function tpHTML() {
  const b = runtime.tp.s === 'busy';
  return `<button class="btn" data-test ${b ? 'disabled' : ''}>${b ? 'Running...' : 'Run a test prompt'}</button>`;
}

export function tpReply() {
  const tp = runtime.tp;
  return tp.s === 'done'
    ? `<p class="reply">${esc(tp.reply)}</p>`
    : tp.s === 'err'
      ? `<p class="small warn" style="margin-top:8px">${esc(tp.err)}</p>`
      : '';
}

export function hfHTML() {
  const hf = runtime.hf;
  let h = `<div class="hfbox"><b>Run any Hugging Face model in this browser</b><p class="small muted" style="margin:4px 0 8px">Models with ONNX weights run with Transformers.js on WebGPU: LiquidAI’s LFM family, Qwen, Gemma, SmolLM, Phi and many more. Search the Hub, or paste a repository name.</p>
  <div class="row2"><div><label for="hfQ">Search Hugging Face</label><div class="ask"><input type="text" id="hfQ" value="${esc(hf.q)}" placeholder="LFM"><button class="btn" data-hfsearch>Search</button></div></div><div><label for="hfRepo">Or a repository</label><div class="ask"><input type="text" id="hfRepo" value="${esc(hf.repo)}" placeholder="LiquidAI/LFM2-1.2B-ONNX" spellcheck="false"><button class="btn" data-hfadd>Check and add</button></div></div></div>`;
  if (hf.s === 'busy') h += `<p class="small muted" style="margin-top:8px">${esc(hf.t)}</p>`;
  if (hf.s === 'err') h += `<p class="small warn" style="margin-top:8px">${esc(hf.t)}</p>${hf.alt?.length ? `<div class="ents">${hf.alt.map(a => `<button class="chip" data-hfpick="${esc(a)}">${esc(a)}</button>`).join('')}</div>` : ''}`;
  if (hf.res) {
    h += hf.res.length
      ? `<ul class="hflist">${hf.res.map(x => `<li><button class="linkbtn" data-hfpick="${esc(x.id)}">${esc(x.id)}</button><span class="small muted">${num(x.downloads)} downloads${L.tiny({ id: x.id }) ? ' · very small' : ''}</span></li>`).join('')}</ul>`
      : '<p class="small muted" style="margin-top:8px">No text-generation models with ONNX weights matched.</p>';
  }
  return h + '</div>';
}

export function stepModel(c, mr, req, ensureCatalog) {
  const m = S.model;
  const ms = runtime.ms;
  const lc = runtime.lc;
  const cc = runtime.cc;
  const conn = runtime.conn;
  const catalog = runtime.catalog;
  const sum = mr
    ? (m.mode === 'browser' ? `In-browser, ${L.prettyName(m.browser)}, loaded in this tab` : m.mode === 'local' ? `Locally hosted, ${m.localModel} at ${m.endpoint}` : `Cloud provider, ${L.PROVIDER_NAME[m.provider]} ${m.cloudModel[m.provider]}`)
    : `${{ browser: 'In-browser', local: 'Locally hosted', cloud: 'Cloud provider' }[m.mode]}, not ready`;
  const nextLbl = req && !docsDone(c) ? 'Continue to documents' : 'Continue to questions';
  const tabs = [
    ['browser', 'In-browser', 'Hugging Face models, WebGPU'],
    ['local', 'Locally hosted', 'Ollama or any OpenAI-style server'],
    ['cloud', 'Cloud provider', 'Anthropic, OpenAI or Google'],
  ];
  let b = `<div class="tabs" role="tablist" aria-label="Where the model runs">${tabs.map(([k, a, w]) => `<button class="tab" role="tab" id="tab-${k}" aria-selected="${m.mode === k}" aria-controls="tp" tabindex="${m.mode === k ? 0 : -1}" data-m="${k}"><b>${a}</b><small>${w}</small></button>`).join('')}</div><div role="tabpanel" id="tp" aria-labelledby="tab-${m.mode}">`;
  if (m.mode === 'browser') {
    if (!L.hasWebGPU()) b += '<p class="small warn" style="margin-top:10px">This browser does not offer WebGPU, so in-browser models cannot run here. Use a recent Chrome or Edge on a computer with a GPU, or choose a locally hosted or cloud model.</p>';
    if (!catalog) {
      b += '<p class="small muted" style="margin-top:10px">Loading the model list...</p>';
      ensureCatalog();
    } else {
      const rec = catalog.filter(x => x.rec);
      const rest = catalog.filter(x => !x.rec && !x.custom && !x.hf);
      const cus = catalog.filter(x => x.custom);
      const hfr = catalog.filter(x => x.hf);
      const opt = x => `<option value="${esc(x.id)}"${x.id === m.browser ? ' selected' : ''}>${esc(x.name)}${x.vram ? ', about ' + gb(x.vram) : ''}</option>`;
      b += `<label for="fB">Model from Hugging Face, run with WebGPU</label><select id="fB" ${ms.s === 'loading' ? 'disabled' : ''}>${hfr.length ? `<optgroup label="Your Hugging Face models (Transformers.js)">${hfr.map(opt).join('')}</optgroup>` : ''}<optgroup label="Recommended for this work (WebLLM)">${rec.map(opt).join('')}</optgroup>${cus.length ? `<optgroup label="Your custom models">${cus.map(opt).join('')}</optgroup>` : ''}<optgroup label="Other models (WebLLM)">${rest.map(opt).join('')}</optgroup></select>`;
      const r = catRow(m.browser);
      if (r) {
        b += `<div class="mcard"><b>${esc(r.name)}</b>${r.vram ? `, needs about ${gb(r.vram)} of GPU memory` : ''}, ${num(r.ctx)}-token context. Weights: <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.url.replace('https://huggingface.co/', 'huggingface.co/'))}</a>.<br>${runtime.cacheState[m.browser] ? 'Already downloaded to this browser.' : 'Not downloaded yet. The first load downloads the weights, then the browser keeps them.'} ${S.ok[m.browser] ? 'Answered a test prompt on this device before.' : ''}${r.hf ? `<br>Runs with Transformers.js, ${esc(r.dtype)} weights${r.type ? ', ' + esc(r.type) + ' architecture' : ''}. <label class="inline" style="margin:6px 0 0">Context to use (tokens) <input type="number" id="hfCtx" value="${r.ctx}" min="2048" max="${S.model.hf[r.id]?.maxCtx || 32768}" step="1024" style="width:100px"></label> <span class="small muted">Up to ${num(S.model.hf[r.id]?.maxCtx || r.ctx)}. Larger reads more passages per step but is slower and needs more GPU memory.</span> <button class="linkbtn" data-hfdrop="${esc(r.id)}">Remove from the list</button>` : ''}${L.tiny(r) ? ' <span class="warn">This model is too small to answer questions about long documents reliably. It tends to repeat its instructions or invent details. Use it only to try the app.</span>' : L.small(r) ? ' <span class="warn">A small model: expect short answers that miss details. Check every citation.</span>' : ''}</div>`;
      }
    }
    if (ms.s === 'loading') b += `<div class="bar"><i id="pbar" style="width:${Math.round((ms.p || 0) * 100)}%"></i></div><p class="small muted" id="ptxt">${esc(ms.t || '')}</p>`;
    else if (mr) b += `<p class="small okline" style="margin-top:10px">Loaded in this tab.</p><div class="acts">${tpHTML()}<button class="btn pri" data-next="1">${nextLbl}</button><button class="btn ghost" data-uncache>Remove from this browser</button></div>${tpReply()}`;
    else b += `<div class="acts"><button class="btn pri" data-load ${L.hasWebGPU() && catalog ? '' : 'disabled'}>Load model into this tab</button>${runtime.cacheState[m.browser] ? '<button class="btn ghost" data-uncache>Remove from this browser</button>' : ''}</div>${ms.s === 'err' ? `<p class="small warn" style="margin-top:8px">${esc(ms.t)}</p>` : ''}`;
    b += hfHTML();
    const cu = m.custom;
    b += `<details class="adv"><summary>Add a model compiled for WebLLM (MLC format)</summary><p class="small muted" style="margin-top:8px">For models compiled with MLC, such as the repositories under huggingface.co/mlc-ai. Give it a name, the repository address and the model library (.wasm) built for its architecture. Most people want the Hugging Face search above instead.</p><div class="row2"><div><label for="cuId">Name</label><input type="text" id="cuId" value="${esc(cu.id)}" placeholder="Qwen3-8B-q4f16_1-MLC"></div><div><label for="cuCtx">Context window (tokens)</label><input type="number" id="cuCtx" value="${esc(cu.ctx || 4096)}" min="1024" step="1024"></div></div><label for="cuUrl">Hugging Face repository</label><input type="url" id="cuUrl" value="${esc(cu.url)}" placeholder="https://huggingface.co/mlc-ai/Qwen3-8B-q4f16_1-MLC"><label for="cuLib">Model library (.wasm URL)</label><input type="url" id="cuLib" value="${esc(cu.lib)}" placeholder="https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/.../Qwen3-8B-q4f16_1-ctx4k_cs1k-webgpu.wasm"><div class="acts"><button class="btn" data-custom>Add and select</button></div></details>`;
    b += '<p class="small muted" style="margin-top:12px">Inference runs in this tab and nothing is sent anywhere for it. Larger models give much better investigative results.</p>';
  } else if (m.mode === 'local') {
    const on = conn.local === m.endpoint;
    b += `<label for="fE">Endpoint (OpenAI-compatible)</label><input type="text" id="fE" value="${esc(m.endpoint)}" autocomplete="off" spellcheck="false">`;
    b += '<p class="small muted" style="margin-top:6px">Ollama: <code>http://localhost:11434/v1</code>. LM Studio: <code>http://localhost:1234/v1</code>. This app’s server connects to it, so it must be reachable from the machine running the app.</p>';
    if (lc.s === 'busy') b += `<div class="bar"><i class="ind"></i></div><p class="small muted">${esc(lc.t)}</p>`;
    else if (on) b += `<label for="fLM">Model</label><select id="fLM">${runtime.localModels.map(x => `<option${x === m.localModel ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select><p class="small okline" style="margin-top:8px">Connected. ${runtime.localModels.length} model${runtime.localModels.length === 1 ? '' : 's'} available.</p><div class="acts">${tpHTML()}<button class="btn pri" data-next="1">${nextLbl}</button></div>${tpReply()}`;
    else b += `<div class="acts"><button class="btn pri" data-conn="local">Connect</button></div>${lc.s === 'err' ? `<p class="small warn" style="margin-top:8px">${esc(lc.t)}</p>` : ''}`;
  } else {
    const p = m.provider;
    b += `<label for="fP">Provider</label><select id="fP">${Object.entries(L.PROVIDER_NAME).map(([k, v]) => `<option value="${k}"${k === p ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
    b += `<label for="fK">Your ${L.PROVIDER_NAME[p]} API key</label><input type="password" id="fK" data-key-input value="${esc(runtime.keysRef?.[p] || '')}" placeholder="Paste key" autocomplete="off">`;
    b += `<label class="inline"><input type="checkbox" id="fRem" ${runtime.rememberKeys ? 'checked' : ''}> Keep keys until this tab is closed</label>`;
    b += `<label for="fCM">Model</label><input type="text" id="fCM" list="cmList" value="${esc(m.cloudModel[p])}" placeholder="${conn.cloud === p ? 'Choose a model' : 'Verify the key to list models, or type a model name'}" autocomplete="off" spellcheck="false"><datalist id="cmList">${(runtime.cloudModels[p] || []).map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
    b += `<p class="small muted" style="margin-top:6px">The key is kept in this tab only. It is never saved with the case or in exports, and the app’s server only passes it on to ${L.PROVIDER_NAME[p]}.</p>`;
    if (cc.s === 'busy') b += `<div class="bar"><i class="ind"></i></div><p class="small muted">${esc(cc.t)}</p>`;
    else if (mr) b += `<p class="small okline" style="margin-top:8px">Key accepted by ${L.PROVIDER_NAME[p]}. Using ${esc(m.cloudModel[p])}.</p><div class="acts">${tpHTML()}<button class="btn pri" data-next="1">${nextLbl}</button></div>${tpReply()}`;
    else b += `<div class="acts"><button class="btn pri" data-conn="cloud">Verify key</button></div>${cc.s === 'err' ? `<p class="small warn" style="margin-top:8px">${esc(cc.t)}</p>` : ''}`;
  }
  b += '</div>';
  return { k: 1, title: 'Model', sum, chip: mr ? 'Ready' : ms.s === 'loading' ? 'Loading' : 'Needs setup', cls: mr ? 'ok' : 'go', state: mr ? 'done' : 'todo', body: b };
}

export function stepDocs(c, mr, dd, busy, req) {
  let sum;
  let chip;
  let cls = '';
  let state;
  let b = '';
  const ing = runtime.ing;
  const docMsg = runtime.docMsg;
  const dz = (title, sub) => `<div class="dz" data-dz><b>${title}</b><span class="muted">${sub}</span><div class="acts"><button class="btn pri" data-pick="files">Choose PDFs</button><button class="btn" data-pick="dir">Choose a folder</button></div><label class="inline" style="justify-content:center"><input type="checkbox" id="fOcr" ${runtime.ocrOn ? 'checked' : ''}> Read scanned pages with OCR (slower)</label>${docMsg ? `<p class="small warn" style="margin-top:12px">${esc(docMsg)}</p>` : ''}<p class="small muted" style="margin:12px 0 0">Files are read in this tab and are never uploaded.</p></div>`;
  if (busy) {
    sum = 'Reading your files on this device';
    chip = 'Working';
    cls = 'go';
    state = 'todo';
    b = `<div class="bar"><i id="ibar" style="width:${Math.round(ing.p * 100)}%"></i></div><p class="small" id="itxt">${esc(ing.txt)}</p><ul class="stages">${D.STAGES.map((s, i) => `<li data-stg="${i}" class="${i < ing.stage ? 'ok' : i === ing.stage ? 'on' : ''}">${s}<span>${esc(ing.counts[i] || '')}</span></li>`).join('')}</ul><div class="acts"><button class="btn danger" data-stopingest>Stop</button><span class="small muted">Everything here runs in this tab. No file leaves this device.</span></div>`;
  } else if (dd) {
    const d = c.docs;
    sum = `${num(d.n)} PDF${d.n > 1 ? 's' : ''}, ${num(d.pages)} pages, read on this device`;
    chip = 'Indexed';
    cls = 'ok';
    state = 'done';
    b = `<div class="stats"><div><b>${num(d.n)}</b>PDFs, ${fmt(d.bytes)}</div><div><b>${num(d.pages)}</b>pages</div><div><b>${num(d.ocr)}</b>scanned pages read with OCR</div><div><b>${num(d.secs)}</b>searchable sections</div></div>`;
    if (!D.isLoaded(c.id)) b += '<p class="small muted">Loading the index into this tab...</p>';
    if (d.ocrSkipped) b += `<p class="small warn">${num(d.ocrSkipped)} scanned pages were skipped because OCR was off. Add those files again with OCR on to search them.</p>`;
    if (d.names?.length) b += `<h3>Names that recur in the documents</h3><p class="small muted" style="margin:0">Found by pattern matching, so check before relying on them. Choose one to put a question about it in the question box.</p><div class="ents">${d.names.slice(0, 30).map(([n, t, k]) => `<button class="chip ${t}" data-ent="${esc(n)}" title="${k} mentions">${esc(n)} <span class="muted">${k}</span></button>`).join('')}</div>`;
    b += `<details class="adv"><summary>Files (${num(d.files.length)})</summary><ul class="flist">${d.files.map(f => `<li>${esc(f.name)}: ${f.err ? `<span class="warn">${esc(f.err)}</span>` : `${num(f.pages)} pages${f.ocr ? `, ${num(f.ocr)} with OCR` : ''}`}</li>`).join('')}</ul></details>`;
    b += '<div class="acts"><button class="btn pri" data-next="2">Continue to questions</button><button class="btn" data-pick="files">Add more PDFs</button><button class="btn ghost" data-pick="dir">Add a folder</button><button class="btn ghost danger" data-dropdocs>Remove documents</button></div>';
    if (docMsg) b += `<p class="small warn" style="margin-top:10px">${esc(docMsg)}</p>`;
  } else if (!mr) {
    sum = 'Available once a model is ready';
    chip = 'Waiting for model';
    state = 'locked';
    b = '<p class="lockmsg">Set up a model first. It reads the pages that answer your questions.</p>';
  } else {
    sum = req ? 'Add the PDFs you want to investigate' : 'Add PDFs to search alongside the web research';
    chip = req ? 'Add files' : 'Optional';
    cls = req ? 'go' : '';
    state = req ? 'todo' : 'opt';
    b = dz('Drop PDFs or a folder here', 'Scanned pages are read with OCR. Large archives are fine, they just take longer.');
  }
  return { k: 2, title: 'Documents', sum, chip, cls, state, body: b, def: busy || (mr && req && !dd) };
}

export function chipHTML(r) {
  if (!r) return '';
  if (r.cid) return `<button class="pg" data-psg="${esc(r.cid)}" title="Show the passage">${esc(r.label)}</button>`;
  return `<a class="pg" href="${esc(safeUrl(r.u))}" target="_blank" rel="noopener noreferrer" title="${esc(r.title || r.u)}">${esc(r.label)}</a>`;
}

export function paraHTML(t, p) {
  let text = p.t;
  if (p.cites.length && !/^\s*\[\[\d+\]\]/.test(text)) text = `[[${p.cites[0]}]] ` + text.replace(`[[${p.cites[0]}]]`, '');
  const h = esc(text).replace(/\[\[(\d+)\]\]/g, (_, i) => chipHTML(t.refs[+i]) + ' ').replace(/\s+([.,;:])/g, '$1');
  return `<p>${h}${p.chk ? ' <span class="flag" title="Some of this wording was not found in the passages it cites">Check against source</span>' : ''}</p>`;
}

export function keyHTML(t, live) {
  const ch = r => live
    ? chipHTML(t.refs[r])
    : (t.refs[r]?.u ? `<a class="pg" href="${esc(safeUrl(t.refs[r].u))}" target="_blank" rel="noopener noreferrer">${esc(t.refs[r].label)}</a>` : `<span class="pg">${esc(t.refs[r]?.label || '')}</span>`);
  return `<div class="keylines"><div>Key lines, quoted word for word from the ${t.kind === 'web' ? 'pages' : 'documents'}</div>${t.keys.map(k => `<blockquote>“${esc(k.t)}” ${ch(k.r)}</blockquote>`).join('')}</div>`;
}

export function subagentGridHTML(list, turnId = '') {
  if (!list?.length) return '';
  const attr = turnId ? ` data-sagrid="${esc(turnId)}"` : '';
  return `<div class="sagrid"${attr}>${list.map(s => {
    const cls = s.status === 'completed' ? 'ok' : s.status === 'failed' ? 'fail' : s.status === 'partial' ? 'part' : 'run';
    const meta = s.status === 'failed'
      ? (s.error || 'Failed')
      : `${s.pages_ok || 0} page${s.pages_ok === 1 ? '' : 's'} read${s.duration_ms ? ` · ${(s.duration_ms / 1000).toFixed(1)}s` : ''}`;
    const links = (s.sites || []).slice(0, 4).map(x => `<a class="pg" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer" title="${esc(x.title)}">${esc(x.site)}</a>`).join('');
    return `<div class="sacard ${cls}"><div class="sahd"><b>${esc(s.label)}</b><span class="sast">${esc(s.status)}</span></div><div class="small muted">${esc(meta)}</div>${links ? `<div class="ents" style="margin-top:6px">${links}</div>` : ''}${s.error && s.status !== 'failed' ? `<div class="small warn" style="margin-top:4px">${esc(s.error)}</div>` : ''}</div>`;
  }).join('')}</div>`;
}

export function subagentPanelHTML() {
  const roles = runtime.subagentRoles.length ? runtime.subagentRoles : FALLBACK_ROLES;
  const opts = runtime.subagents;
  return `<details class="adv subpanel"><summary>Research subagents (${opts.roles.length} selected)</summary>
  <p class="small muted" style="margin:6px 0 8px">Deploy specialized agents in parallel to gather corroborating reporting, recent news, primary PDFs, archived snapshots, and entity profiles.</p>
  <div class="saroles">${roles.map(r => `<label class="sarole"><input type="checkbox" data-sarole="${esc(r.id)}" ${opts.roles.includes(r.id) ? 'checked' : ''}><span><b>${esc(r.label)}</b><small class="muted">${esc(r.description)}</small></span></label>`).join('')}</div>
  <div class="row2" style="margin-top:8px">
    <div><label for="saEntity">Focus entity (optional)</label><input type="text" id="saEntity" value="${esc(opts.entity)}" placeholder="Person or company name"></div>
    <div><label for="saSites">Limit to domains (optional)</label><input type="text" id="saSites" value="${esc(opts.sites)}" placeholder="reuters.com, sec.gov"></div>
  </div>
  <div class="row2" style="margin-top:4px">
    <div><label for="saTime">News window</label><select id="saTime">${[['', 'Any time'], ['d', 'Past day'], ['w', 'Past week'], ['m', 'Past month'], ['y', 'Past year']].map(([v, l]) => `<option value="${v}"${opts.timelimit === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
    <div><label for="saPages">Pages read per subagent</label><input type="number" id="saPages" min="1" max="5" value="${esc(opts.maxPages)}"></div>
  </div></details>`;
}

export function turnHTML(th, t, i) {
  let h = '';
  if (i > 0) {
    const badgeCls = t.kind === 'web' ? '' : t.kind === 'subagents' ? 'url' : 'doc';
    const badgeLbl = t.kind === 'web' ? 'Open web' : t.kind === 'subagents' ? 'Subagents' : 'Documents';
    const verb = t.kind === 'web' ? 'Searched for' : t.kind === 'subagents' ? 'Deployed for' : 'Follow-up';
    h += `<div class="turnq"><span class="badge ${badgeCls}">${badgeLbl}</span> ${verb}: <b>${esc(t.q)}</b></div>`;
  } else if (t.kind === 'web') {
    h += `<div class="turnq"><span class="badge">Open web</span> Searched for: <b>${esc(t.q)}</b></div>`;
  } else if (t.kind === 'subagents') {
    h += `<div class="turnq"><span class="badge url">Subagents</span> Deployed for: <b>${esc(t.q)}</b></div>`;
  }
  if (t.state === 'busy') {
    return h + `<div class="status"><span data-tstatus="${t.id}">${esc(t.status || 'Working')}</span><button class="btn sm" data-stopturn="${t.id}">Stop</button></div>` + (t.subagents?.length ? subagentGridHTML(t.subagents, t.id) : `<div class="sagrid" data-sagrid="${t.id}"></div>`);
  }
  if (t.subagents?.length) h += subagentGridHTML(t.subagents);
  if (t.warn) h += `<div class="notice warnbox"><p><b>${esc(t.warn)}</b>${/too small|nothing|cite/.test(t.warn) ? ' Answers like this need a bigger model: Qwen3 4B or Phi-4 mini in the browser, a 7B or larger local model, or a cloud model.' : ''}</p></div>`;
  h += (t.ps || []).map(p => paraHTML(t, p)).join('');
  if (t.keys?.length) h += keyHTML(t, true);
  if (t.state === 'error') h += `<p class="small warn">${esc(t.err)} <button class="linkbtn" data-retry="${th.id}:${t.id}">Try again</button></p>`;
  if (t.state === 'stopped') h += `<p class="small muted">Stopped. <button class="linkbtn" data-retry="${th.id}:${t.id}">Run again</button></p>`;
  if (t.refs?.length && t.state !== 'busy') {
    const n = t.read.length;
    const isWebLike = t.kind === 'web' || t.kind === 'subagents';
    h += `<details class="read"><summary>${isWebLike ? `Read ${n} page${n === 1 ? '' : 's'}${t.snippets ? ' (search snippets only)' : ''}${t.failed?.length ? `, ${t.failed.length} could not be read` : ''}` : `Read ${n} passage${n === 1 ? '' : 's'} from ${new Set(t.refs.map(r => r.f + r.p)).size} pages`}</summary><div class="ents">${t.read.map(idx => chipHTML(t.refs[idx])).join('')}</div>${t.failed?.length ? `<p class="small muted" style="margin-top:6px">Not readable: ${t.failed.map(f => esc(f.site + ' (' + f.err + ')')).join(', ')}</p>` : ''}</details>`;
  }
  return h;
}

export function threadHTML(c, th) {
  const busy = th.turns.some(t => t.state === 'busy');
  const dd = docsDone(c);
  return `<article class="ans thread" id="th-${th.id}"><h4>${esc(th.q)}</h4>${th.turns.map((t, i) => turnHTML(th, t, i)).join('<hr class="turnsep">')}
  ${busy ? '' : `<div class="fu"><input type="text" data-fu="${th.id}" value="${esc(runtime.ui.fu[th.id] || '')}" placeholder="Follow up: ask more, or leave blank to search the open web for this question" aria-label="Follow-up question"><div class="acts">${dd ? `<button class="btn sm" data-fudocs="${th.id}">Ask the documents</button>` : ''}<button class="btn sm pri" data-fuweb="${th.id}">Search the open web</button><button class="btn sm" data-fusub="${th.id}">Deploy subagents</button><span class="sp" style="flex:1"></span><label class="inline small"><input type="checkbox" data-inbrief="${th.id}" ${th.brief !== false ? 'checked' : ''}> In briefing</label><button class="linkbtn" data-delthread="${th.id}">Delete</button></div></div>`}</article>`;
}

export const logHTML = c => c.log.slice(0, 80).map(l => `<li${l.e ? ' class="e"' : ''}><time>${esc(l.t)}</time>${esc(l.m)}</li>`).join('');

export function stepAsk(c, unlocked, req, dd, mr) {
  const n = c.threads.length;
  const busy = c.threads.some(th => th.turns.some(t => t.state === 'busy'));
  const sum = unlocked
    ? (n ? `${n} question${n > 1 ? 's' : ''} asked` : dd ? 'Ask anything about your documents' : 'Ask a question to research on the open web')
    : (req && mr && !dd ? 'Available once your documents are loaded' : 'Available once a model is ready');
  const state = !unlocked ? 'locked' : n ? 'done' : 'todo';
  let b = '';
  if (!unlocked) {
    b = `<p class="lockmsg">${req && mr && !dd ? 'Load your documents above, then ask your questions here.' : n ? 'Your earlier answers are below. Set up a model above to ask more.' : 'Set up a model above, then ask your questions here.'}</p>` + c.threads.map(th => threadHTML(c, th)).join('');
    return { k: 3, title: 'Ask', sum: n ? `${n} question${n > 1 ? 's' : ''} asked` : sum, chip: 'Waiting', cls: '', state: n ? 'done' : state, body: b, def: n > 0 };
  }
  const [std, deep] = DEPTH[cfg().mode];
  b += `<div class="askbox"><textarea id="askq" rows="2" placeholder="${dd ? 'Ask a question about your documents' : 'Ask a question to research'}" aria-label="Your question">${esc(c.draft || '')}</textarea><div class="acts">${dd ? '<button class="btn pri" data-askdocs>Ask the documents</button>' : ''}<button class="btn${dd ? '' : ' pri'}" data-askweb>Search the open web</button><button class="btn" data-asksub>Deploy subagents</button>${dd ? `<label class="inline small"><input type="checkbox" id="fDeep" ${runtime.ui.deep ? 'checked' : ''}> Read more widely (${deep} passages instead of ${std}, slower)</label>` : ''}</div>${subagentPanelHTML()}${dd ? `<p class="small muted" style="margin:8px 0 0">The whole index of ${num(c.docs.secs)} sections is searched for every question. The model then reads the best-matching passages in full and cites each one it uses.</p>` : '<p class="small muted" style="margin:8px 0 0">Your question is sent, exactly as written, to free search engines. Deploy subagents to investigate multiple angles in parallel.</p>'}</div>`;
  b += c.threads.map(th => threadHTML(c, th)).join('');
  b += `<details class="adv"><summary>Activity</summary><ul class="log" id="logbox">${logHTML(c)}</ul></details>`;
  return { k: 3, title: 'Ask', sum, chip: busy ? 'Working' : n ? `${n} answered` : 'Ready', cls: busy ? 'go' : '', state, body: b, def: true };
}

export function stepEvidence(c) {
  const leads = collectAnswerLeads(c.threads, 40);
  const n = c.sources.length;
  let b = '<h3>People and organisations in the answers</h3>' + (leads.length
    ? '<p class="small muted" style="margin:0 0 4px">Picked out by pattern matching, so check before relying on them.</p>' + leads.map(o => `<div class="lead"><span class="chip ${o.t}">${esc(o.n)}</span><div class="small muted">In answers to: ${[...o.w].map(esc).join('; ')}</div></div>`).join('')
    : '<div class="empty">None yet.</div>');
  b += `<h3>Sources (${n})</h3>` + (n
    ? c.sources.slice().reverse().map(s => `<div class="src"><b>${s.u ? ext(s.u, s.t) : esc(s.t)}</b><div class="d">${esc(s.d)}${s.date ? ', ' + esc(s.date) : ''}${s.pages ? ', cited pages ' + esc(s.pages.slice(0, 60).map(num).join(', ')) + (s.pages.length > 60 ? '...' : '') : ''}</div>${s.x ? `<p>${esc(s.x)}</p>` : ''}<div class="small muted" style="margin-top:6px">First used for: ${esc(s.by)}${s.kind === 'web' ? ` · <button class="linkbtn" data-srctext="${s.id}">Read the saved text</button>` : ''}${s.archived ? ` · ${ext(s.archived, 'archived copy')}` : ''}</div></div>`).join('')
    : '<div class="empty">No sources yet.</div>');
  b += '<div class="acts"><button class="btn" data-brief>Open briefing</button><button class="btn ghost" data-dlcsv>Export sources CSV</button><button class="btn ghost" data-dlentcsv>Export entities CSV</button><button class="btn ghost" data-export>Export case</button></div>';
  return { k: 4, title: 'Evidence', sum: n ? `${n} source${n > 1 ? 's' : ''}, ${leads.length} names` : 'Sources appear here as answers cite them', chip: n ? `${n} source${n > 1 ? 's' : ''}` : 'No sources yet', cls: '', state: n ? 'done' : 'todo', body: b, def: false };
}

export function stepsOf(c, ensureCatalog) {
  const mr = modelReady();
  const dd = docsDone(c);
  const busy = !!(runtime.ing && runtime.ing.cid === c.id);
  const req = c.kind === 'trove';
  const unlocked = mr && (!req || dd);
  const steps = [
    stepModel(c, mr, req, ensureCatalog),
    stepDocs(c, mr, dd, busy, req),
    stepAsk(c, unlocked, req, dd, mr),
    stepEvidence(c),
  ];
  steps[0].def = !mr;
  steps.forEach((x, i) => {
    const k = i + 1;
    x.open = runtime.ui.t[k] !== undefined ? runtime.ui.t[k] : !!x.def;
  });
  return steps;
}

export function stepLi(s) {
  const done = s.state === 'done';
  const lock = s.state === 'locked';
  return `<li class="step${done ? ' done' : ''}${lock ? ' locked' : ''}${s.open ? ' open' : ''}" id="step${s.k}"><span class="dot" aria-hidden="true">${done ? '&#10003;' : s.k}</span><div class="scard"><button class="shead" data-tog="${s.k}" aria-expanded="${s.open}" aria-controls="sb${s.k}"><span class="stitle">${s.title}</span><span class="ssum">${esc(s.sum)}</span><span class="st ${s.cls || ''}">${esc(s.chip)}</span><span class="chev" aria-hidden="true"></span></button>${s.open ? `<div class="sbody${s.dim ? ' dim' : ''}" id="sb${s.k}" ${s.dim ? 'inert' : ''}>${s.body}</div>` : ''}</div></li>`;
}

export function hdrHTML() {
  const cs = Object.values(S.cases).sort((a, b) => b.id > a.id ? 1 : -1);
  const c = cur();
  const mr = modelReady();
  const ms = runtime.ms;
  const pill = mr
    ? `<span class="pill on" title="${esc(modelLabel())}">${esc(modelLabel())}</span>`
    : ms.s === 'loading'
      ? `<span class="pill busy">Loading model ${Math.round((ms.p || 0) * 100)}%</span>`
      : '<span class="pill">No model ready</span>';
  return `<div class="brand">Investigative Journalism <i>Agent</i></div><div class="sp"></div>${pill}<div class="cwrap"><button class="btn ghost" data-cases aria-haspopup="true" aria-expanded="${runtime.ui.cases}">Cases (${cs.length})</button>${runtime.ui.cases ? `<div class="pop">${cs.map(x => `<div class="it${x.id === S.cur ? ' on' : ''}"><button data-open="${x.id}">${esc(x.topic || 'Untitled investigation')}<small>${x.threads.length} question${x.threads.length === 1 ? '' : 's'}${x.docs?.n ? `, ${num(x.docs.n)} PDFs` : ''}</small></button><button class="x" data-del="${x.id}" aria-label="Delete case" title="Delete case">&times;</button></div>`).join('') || '<p class="small muted" style="padding:8px 10px;margin:0">No cases yet.</p>'}<div class="foot"><button class="btn sm ghost" data-import>Import a case file</button></div></div>` : ''}</div><button class="btn" data-brief ${c ? '' : 'disabled'}>Briefing</button><button class="btn ghost" data-new>New case</button>`;
}

export const bannerHTML = () => runtime.backend.ok === false
  ? '<div class="banner"><b>The app’s server is not reachable.</b> Web search, page reading and cloud or local models need it. Start it with <code>python app.py</code> and open <code>http://127.0.0.1:5000</code>.</div>'
  : '';

export const startHTML = () => '<div class="start"><h1>Where does the story start?</h1><button class="drop" data-st="trove"><b>Got data? Start with the files.</b><span>Drop a stack of PDFs or a whole folder. Pages are read, OCRed and indexed on this device. Nothing is uploaded.</span><em>Start case from files</em></button><div class="or">Or start from a question</div><div class="ask"><input type="text" id="q" placeholder="Type the question you want answered" aria-label="Question"><button class="btn pri" data-go>Start case</button></div><p class="small muted" style="margin-top:26px">You ask the questions. The model searches your documents, or the open web when you ask it to, reads the best-matching pages and answers with a citation for every point.</p></div>';

export function caseHTML(c, flash, ensureCatalog) {
  const sub = (c.kind === 'trove' ? 'Investigation from your documents' : 'Investigation from a question') + (c.kind !== 'trove' && docsDone(c) ? ', with documents' : '');
  return `<input class="ctitle" id="ctitle" value="${esc(c.topic)}" placeholder="Name this case" aria-label="Case name"><div class="muted small">${sub}</div><section class="where${flash ? ' flash' : ''}" id="where" aria-label="Where your data goes">${whereHTML(c)}</section><ol class="steps">${stepsOf(c, ensureCatalog).map(stepLi).join('')}</ol>`;
}
