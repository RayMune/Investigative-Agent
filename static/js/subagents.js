import * as L from './llm.js';

export const FALLBACK_ROLES = [
  {
    id: 'web_scout',
    label: 'Web Scout',
    description: 'Broad open-web discovery and full-page text extraction.',
    search_kind: 'web',
    default_timelimit: null,
    use_archive: true,
    default_enabled: true,
  },
  {
    id: 'news_monitor',
    label: 'News Monitor',
    description: 'Recent news coverage, statements, and breaking developments.',
    search_kind: 'news',
    default_timelimit: 'm',
    use_archive: true,
    default_enabled: true,
  },
  {
    id: 'fact_checker',
    label: 'Fact Checker',
    description: 'Cross-checks claims for corroboration, denials, or contradictions.',
    search_kind: 'web',
    default_timelimit: null,
    use_archive: true,
    default_enabled: true,
  },
  {
    id: 'entity_profiler',
    label: 'Entity Profiler',
    description: 'Profiles named individuals, companies, filings, and affiliations.',
    search_kind: 'web',
    default_timelimit: null,
    use_archive: true,
    default_enabled: false,
  },
  {
    id: 'archive_hunter',
    label: 'Archive Hunter',
    description: 'Hunts primary PDFs, reports, and archived snapshots via Wayback.',
    search_kind: 'web',
    default_timelimit: null,
    use_archive: true,
    default_enabled: false,
  },
];

export async function fetchSubagentRoles() {
  try {
    const response = await fetch('/api/subagents/roles');
    if (!response.ok) return FALLBACK_ROLES;
    const data = await response.json();
    return Array.isArray(data.roles) && data.roles.length ? data.roles : FALLBACK_ROLES;
  } catch {
    return FALLBACK_ROLES;
  }
}

export async function dispatchSubagentJob(payload, signal) {
  return L.post('/api/subagents/dispatch', payload, signal);
}

export async function fetchSubagentJob(jobId, signal) {
  const response = await fetch(`/api/subagents/jobs/${encodeURIComponent(jobId)}`, { signal });
  let data = null;
  try { data = await response.json(); } catch { }
  if (!response.ok) throw new Error((data && data.error) || ('Server error ' + response.status));
  return data;
}

export function parseSitesInput(raw) {
  return String(raw || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, 6);
}

export async function pollSubagentJob(jobId, { onUpdate, signal, intervalMs = 600, maxPolls = 150 } = {}) {
  for (let attempt = 0; attempt < maxPolls; attempt++) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const job = await fetchSubagentJob(jobId, signal);
    if (onUpdate) onUpdate(job);
    if (job.status !== 'running') return job;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, intervalMs);
      if (signal) {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('Stopped', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
  throw new Error('Subagents took too long to finish.');
}

export function summarizeSubagentsStatus(job) {
  const list = job?.subagents || [];
  if (!list.length) return 'Deploying subagents';
  const done = list.filter(s => s.status !== 'queued' && s.status !== 'running').length;
  const labels = list.map(s => s.label).join(', ');
  return `Subagents (${done}/${list.length}): ${labels}`;
}
