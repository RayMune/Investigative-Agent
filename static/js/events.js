import * as L from './llm.js';
import * as D from './docs.js';
import { $, download, slug, toast } from './utils.js';
import { S, cur, docsDone, keys, log, modelReady, runtime, save, storeKeys } from './state.js';
import { ask, runTurn, thread } from './agent.js';
import { deleteCase, exportCase, handleFiles, importCase, openCase, startCase, updIng, walk } from './cases.js';
import { briefHTML, briefMD, downloadEntitiesCSV, downloadSourcesCSV, passageModalHTML, sourceTextModalHTML } from './briefing.js';

export function openModal(html) {
  $('#sheet').innerHTML = html;
  $('#modal').classList.add('open');
  $('#sheet [data-close]')?.focus();
}

export function closeModal() {
  $('#modal').classList.remove('open');
}

export function goStep(k) {
  const el = $('#step' + k);
  if (el) el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

export function bindEvents(hooks) {
  const { render, renderRaw, renderHdr, refocus, ensureCatalog, refreshCache, loadModel, testModel, connectLocal, verifyCloud, hfSearch, hfAdd } = hooks;

  document.addEventListener('click', async e => {
    if (runtime.ui.cases && !e.target.closest('.cwrap')) {
      runtime.ui.cases = false;
      renderHdr();
    }
    if (e.target.id === 'modal') {
      closeModal();
      return;
    }
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    const c = cur();
    if (d.close !== undefined) { closeModal(); return; }
    if (d.copymd !== undefined) { navigator.clipboard.writeText(briefMD(c)).then(() => toast('Briefing copied'), () => toast('Could not copy')); return; }
    if (d.dlmd !== undefined) { download(briefMD(c), slug(c.topic) + '-briefing.md', 'text/markdown'); return; }
    if (d.dlcsv !== undefined) { downloadSourcesCSV(c); return; }
    if (d.dlentcsv !== undefined) { downloadEntitiesCSV(c); return; }
    if (d.print !== undefined) { window.print(); return; }
    if (d.brief !== undefined) { if (c) openModal(briefHTML(c)); return; }
    if (d.cases !== undefined) { runtime.ui.cases = !runtime.ui.cases; renderHdr(); return; }
    if (d.import !== undefined) { $('#fCase').click(); return; }
    if (d.del) { deleteCase(d.del, render); return; }
    if (d.new !== undefined) { S.cur = null; runtime.ui.cases = false; save(); render(); return; }
    if (d.open) { openCase(d.open, hooks); return; }
    if (d.st === 'trove') { startCase('Untitled investigation', 'trove', render); return; }
    if (d.go !== undefined) {
      const v = ($('#q').value || '').trim();
      if (v) startCase(v, 'topic', render);
      else $('#q').focus();
      return;
    }
    if (d.psg) {
      const html = await passageModalHTML(d.psg);
      if (html) openModal(html);
      return;
    }
    if (d.srctext) {
      const html = await sourceTextModalHTML(d.srctext);
      if (html) openModal(html);
      return;
    }
    if (!c) return;
    if (d.m) {
      S.model.mode = d.m;
      runtime.ui.flash = true;
      runtime.ui.t[1] = true;
      runtime.tp = { s: 'idle' };
      save();
      renderRaw();
      $('#tab-' + d.m)?.focus();
      return;
    }
    if (d.tog) {
      const k = +d.tog;
      const li = $('#step' + k);
      runtime.ui.t[k] = !(li && li.classList.contains('open'));
      renderRaw();
      return;
    }
    if (d.load !== undefined) { loadModel(); return; }
    if (d.uncache !== undefined) {
      if (confirm('Remove the downloaded weights for this model from the browser? You can download them again later.')) {
        L.unloadBrowser()
          .then(() => L.deleteCached(S.model.browser, S.model.custom))
          .then(() => {
            runtime.cacheState[S.model.browser] = false;
            toast('Model removed from this browser');
            render();
          });
      }
      return;
    }
    if (d.custom !== undefined) {
      const cu = {
        id: $('#cuId').value.trim(),
        url: $('#cuUrl').value.trim(),
        lib: $('#cuLib').value.trim(),
        ctx: +$('#cuCtx').value || 4096,
      };
      if (!cu.id || !/^https:\/\//.test(cu.url) || !/^https:\/\/.+\.wasm$/.test(cu.lib)) {
        toast('Give a name, an https repository address and a .wasm library URL');
        return;
      }
      S.model.custom = cu;
      S.model.browser = cu.id;
      runtime.catalog = null;
      save();
      ensureCatalog();
      return;
    }
    if (d.hfsearch !== undefined) { hfSearch(); return; }
    if (d.hfadd !== undefined) {
      const v = ($('#hfRepo')?.value || '').trim();
      runtime.hf.repo = v;
      if (v) hfAdd(v);
      else $('#hfRepo')?.focus();
      return;
    }
    if (d.hfpick) { hfAdd(d.hfpick); return; }
    if (d.hfdrop) {
      delete S.model.hf[d.hfdrop];
      L.setHFModels(S.model.hf);
      if (S.model.browser === d.hfdrop) {
        S.model.browser = L.DEFAULT_BROWSER;
        runtime.loadTok++;
        runtime.ms = { s: 'idle', p: 0, t: '' };
      }
      L.deleteCached(d.hfdrop).catch(() => { });
      runtime.catalog = null;
      save();
      ensureCatalog();
      return;
    }
    if (d.test !== undefined) { testModel(); return; }
    if (d.conn === 'local') { connectLocal(); return; }
    if (d.conn === 'cloud') { verifyCloud(); return; }
    if (d.next) {
      const from = +d.next;
      const to = from === 1 && c.kind === 'trove' && !docsDone(c) ? 2 : 3;
      runtime.ui.t[from] = false;
      runtime.ui.t[to] = true;
      renderRaw();
      goStep(to);
      return;
    }
    if (d.pick === 'files') { $('#fPdf').click(); return; }
    if (d.pick === 'dir') { $('#fDir').click(); return; }
    if (d.stopingest !== undefined) {
      if (runtime.ing) {
        runtime.ing.stop = true;
        runtime.ing.txt = 'Stopping...';
        updIng();
      }
      return;
    }
    if (d.dropdocs !== undefined) {
      if (confirm('Remove the indexed documents from this case? Answers already written are kept.')) {
        D.dropCase(c.id);
        c.docs = null;
        log(c, 'You removed the documents from this case.');
        save();
        render();
      }
      return;
    }
    if (d.ent) {
      c.draft = `What do the documents say about ${d.ent}?`;
      runtime.ui.t[3] = true;
      save();
      renderRaw();
      goStep(3);
      const q = $('#askq');
      if (q) {
        q.focus({ preventScroll: true });
        q.setSelectionRange(q.value.length, q.value.length);
      }
      return;
    }
    if (d.askdocs !== undefined) { ask('docs', $('#askq')?.value, null, hooks); return; }
    if (d.askweb !== undefined) { ask('web', $('#askq')?.value, null, hooks); return; }
    if (d.asksub !== undefined) { ask('subagents', $('#askq')?.value, null, hooks); return; }
    if (d.fudocs) { ask('docs', document.querySelector(`[data-fu="${d.fudocs}"]`)?.value, d.fudocs, hooks); return; }
    if (d.fuweb) { ask('web', document.querySelector(`[data-fu="${d.fuweb}"]`)?.value, d.fuweb, hooks); return; }
    if (d.fusub) { ask('subagents', document.querySelector(`[data-fu="${d.fusub}"]`)?.value, d.fusub, hooks); return; }
    if (d.stopturn) { runtime.tasks.get(d.stopturn)?.abort(); return; }
    if (d.retry) {
      const [hid, tid] = d.retry.split(':');
      const th = thread(c, hid);
      const turn = th?.turns.find(x => x.id === tid);
      if (turn && !runtime.tasks.has(turn.id)) {
        if (!modelReady()) {
          toast('Set up a model first');
          return;
        }
        Object.assign(turn, { state: 'busy', status: 'Starting', ps: [], refs: [], read: [], keys: [], warn: '', err: '', failed: [], snippets: false });
        save();
        render();
        runTurn(c, th, turn, hooks);
      }
      return;
    }
    if (d.delthread) {
      const th = thread(c, d.delthread);
      if (th && confirm(`Delete the question “${th.q}” and its answers?`)) {
        c.threads = c.threads.filter(x => x !== th);
        log(c, `You deleted the question "${th.q}".`);
        save();
        render();
      }
      return;
    }
    if (d.export !== undefined) { exportCase(); }
  });

  document.addEventListener('input', e => {
    const el = e.target;
    const c = cur();
    const m = S.model;
    if (el.dataset && el.dataset.fu) { runtime.ui.fu[el.dataset.fu] = el.value; return; }
    if (el.id === 'askq' && c) { c.draft = el.value; save(); return; }
    if (el.id === 'ctitle' && c) { c.topic = el.value; save(); return; }
    if (el.id === 'hfQ') { runtime.hf.q = el.value; return; }
    if (el.id === 'hfRepo') { runtime.hf.repo = el.value; return; }
    if (el.id === 'saEntity') { runtime.subagents.entity = el.value; return; }
    if (el.id === 'saSites') { runtime.subagents.sites = el.value; return; }
    if (el.id === 'fE') {
      m.endpoint = el.value;
      save();
      if (runtime.conn.local || runtime.lc.s !== 'idle') {
        runtime.conn.local = null;
        runtime.lc = { s: 'idle', t: '' };
        refocus();
      }
      return;
    }
    if (el.id === 'fK') {
      keys[m.provider] = el.value.trim();
      storeKeys();
      if (runtime.conn.cloud || runtime.cc.s !== 'idle') {
        runtime.conn.cloud = null;
        runtime.cc = { s: 'idle', t: '' };
        refocus();
      }
      return;
    }
    if (el.id === 'fCM') {
      m.cloudModel[m.provider] = el.value.trim();
      save();
      if (runtime.cc.s === 'err') runtime.cc = { s: 'idle', t: '' };
      if (runtime.conn.cloud === m.provider) {
        runtime.tp = { s: 'idle' };
        refocus();
      }
    }
  });

  document.addEventListener('change', e => {
    const el = e.target;
    const m = S.model;
    if (el.id === 'fB') {
      runtime.loadTok++;
      m.browser = el.value;
      runtime.ms = { s: 'idle', p: 0, t: '' };
      runtime.tp = { s: 'idle' };
      save();
      render();
      refreshCache();
    } else if (el.id === 'fLM') {
      m.localModel = el.value;
      runtime.tp = { s: 'idle' };
      save();
      render();
    } else if (el.id === 'fP') {
      m.provider = el.value;
      runtime.conn.cloud = null;
      runtime.cc = { s: 'idle', t: '' };
      runtime.tp = { s: 'idle' };
      save();
      render();
    } else if (el.id === 'fRem') {
      runtime.rememberKeys = el.checked;
      storeKeys();
    } else if (el.id === 'fOcr') {
      runtime.ocrOn = el.checked;
    } else if (el.id === 'hfCtx') {
      const h = S.model.hf[S.model.browser];
      if (h) {
        h.ctx = Math.max(2048, Math.min(+el.value || h.ctx, h.maxCtx || 32768));
        L.setHFModels(S.model.hf);
        runtime.catalog = null;
        save();
        ensureCatalog();
      }
    } else if (el.id === 'fDeep') {
      runtime.ui.deep = el.checked;
    } else if (el.id === 'saTime') {
      runtime.subagents.timelimit = el.value;
    } else if (el.id === 'saPages') {
      runtime.subagents.maxPages = Math.max(1, Math.min(5, Number(el.value) || 3));
    } else if (el.dataset?.sarole) {
      const roleId = el.dataset.sarole;
      const roles = runtime.subagents.roles;
      if (el.checked && !roles.includes(roleId)) roles.push(roleId);
      else if (!el.checked) runtime.subagents.roles = roles.filter(x => x !== roleId);
      renderRaw();
    } else if (el.dataset?.inbrief) {
      const th = thread(cur(), el.dataset.inbrief);
      if (th) {
        th.brief = el.checked;
        save();
      }
    }
  });

  document.addEventListener('keydown', e => {
    const el = e.target;
    const c = cur();
    if (e.key === 'Escape') {
      if (runtime.ui.cases) {
        runtime.ui.cases = false;
        renderHdr();
      }
      closeModal();
    }
    if (el.id === 'q' && e.key === 'Enter') {
      const v = el.value.trim();
      if (v) startCase(v, 'topic', render);
    }
    if (el.id === 'hfQ' && e.key === 'Enter') hfSearch();
    if (el.id === 'hfRepo' && e.key === 'Enter') {
      runtime.hf.repo = el.value.trim();
      if (runtime.hf.repo) hfAdd(runtime.hf.repo);
    }
    if (c && el.id === 'askq' && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      ask(docsDone(c) ? 'docs' : 'web', el.value, null, hooks);
    }
    if (c && el.dataset?.fu && e.key === 'Enter') {
      e.preventDefault();
      ask(docsDone(c) && el.value.trim() ? 'docs' : 'web', el.value, el.dataset.fu, hooks);
    }
    if (c && el.getAttribute && el.getAttribute('role') === 'tab' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const ks = ['browser', 'local', 'cloud'];
      const n = ks[(ks.indexOf(el.dataset.m) + (e.key === 'ArrowRight' ? 1 : 2)) % 3];
      S.model.mode = n;
      runtime.ui.flash = true;
      save();
      renderRaw();
      $('#tab-' + n).focus();
    }
  });

  $('#fPdf').addEventListener('change', e => {
    const f = [...e.target.files];
    e.target.value = '';
    handleFiles(f, hooks);
  });
  $('#fDir').addEventListener('change', e => {
    const f = [...e.target.files];
    e.target.value = '';
    handleFiles(f, hooks);
  });
  $('#fCase').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) importCase(f, hooks);
  });

  const clearOver = () => document.querySelectorAll('.dz.over').forEach(x => x.classList.remove('over'));
  ['dragenter', 'dragover'].forEach(ev => {
    window.addEventListener(ev, e => {
      e.preventDefault();
      clearOver();
      const z = e.target.closest && e.target.closest('[data-dz]');
      if (z) z.classList.add('over');
    });
  });
  window.addEventListener('dragleave', e => {
    if (!e.relatedTarget) clearOver();
  });
  window.addEventListener('drop', async e => {
    e.preventDefault();
    clearOver();
    const z = e.target.closest && e.target.closest('[data-dz]');
    if (!z || !e.dataTransfer) return;
    const items = [...(e.dataTransfer.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (items.some(x => x.isDirectory)) handleFiles(await walk(items), hooks);
    else handleFiles(e.dataTransfer.files, hooks);
  });
  window.addEventListener('beforeunload', e => {
    if (runtime.ing || runtime.tasks.size) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
