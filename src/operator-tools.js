// Voice operator tools: brief_me, dispatch_parallel, configure_project_view,
// handoff_to_ide, log_friction and switch_machine. Every backend is injected or read from
// configuration, so nothing here knows about a particular server.

export const BRIEF_MAX_SECONDS = 90;
const WORDS_PER_SECOND = 2.5;
const CARD_ACTIONS = Object.freeze(['retry', 'approve', 'open']);
const VIEW_KEYS = Object.freeze(['title', 'pinned', 'hidden', 'order', 'layout']);
const fail = (code, message) => ({ ok: false, code, message });
const words = text => String(text ?? '').split(/\s+/).filter(Boolean).length;

/**
 * Build a decision deck that reads out in at most 90 seconds. No model call: it only
 * orders and trims the items you pass in. Each card carries Retry, Approve and Open taps.
 */
export function buildBriefDeck(items = [], { maxSeconds = BRIEF_MAX_SECONDS } = {}) {
  const rank = { blocked: 0, approval: 1, failed: 2, running: 3, done: 4 };
  const sorted = [...items].sort((a, b) => (rank[a.state] ?? 5) - (rank[b.state] ?? 5));
  const cards = [];
  let seconds = 0;
  for (const item of sorted) {
    const cost = Math.ceil((words(item.title) + words(item.detail)) / WORDS_PER_SECOND) + 1;
    if (seconds + cost > maxSeconds) break;
    seconds += cost;
    cards.push({
      id: String(item.id ?? cards.length), title: String(item.title ?? ''), detail: String(item.detail ?? ''),
      state: item.state ?? 'running', stage: 'fullscreen',
      actions: CARD_ACTIONS.map(action => ({ action, cardId: String(item.id ?? cards.length) })),
    });
  }
  return { cards, seconds, dropped: sorted.length - cards.length };
}

export function createOperatorTools({
  bridgeUrl = '', fetchImpl = globalThis.fetch, authHeaders = () => ({}),
  viewStore = null, alerts = null, machines = [], onMachine = () => {},
  getItems = async () => [],
} = {}) {
  const base = String(bridgeUrl || '').replace(/\/$/, '');
  let activeMachine = machines[0] ?? null;

  async function post(path, body) {
    if (!base) return fail('not_configured', 'Set a bridge URL first.');
    try {
      const response = await fetchImpl(`${base}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders() }, body: JSON.stringify(body),
      });
      if (!response.ok) return fail('bridge_error', `The bridge answered ${response.status}.`);
      return { ok: true, data: await response.json().catch(() => ({})) };
    } catch {
      return fail('bridge_unreachable', 'The bridge is not reachable.');
    }
  }

  return Object.freeze({
    async brief_me({ projectId } = {}) {
      const items = await getItems(projectId);
      return { ok: true, ...buildBriefDeck(items) };
    },

    async dispatch_parallel({ projectId, tasks } = {}) {
      if (!Array.isArray(tasks) || !tasks.length || tasks.length > 5) {
        return fail('invalid_tasks', 'Give me between one and five tasks.');
      }
      const settled = await Promise.allSettled(tasks.map(async (task, index) => {
        const result = await post('/dispatch', { projectId, task: String(task).slice(0, 500) });
        if (!result.ok) throw new Error(result.code);
        const runId = result.data.runId ?? `run-${index + 1}`;
        alerts?.bind?.(runId, String(task).slice(0, 80));
        return { runId, task: String(task) };
      }));
      const runs = settled.filter(item => item.status === 'fulfilled').map(item => item.value);
      return { ok: runs.length > 0, runs, failed: settled.length - runs.length };
    },

    async configure_project_view({ projectId, patch } = {}) {
      if (!viewStore) return fail('not_configured', 'No dashboard store is connected.');
      if (!projectId || !patch || typeof patch !== 'object') return fail('invalid_patch', 'I need a project and a change.');
      const clean = Object.fromEntries(Object.entries(patch).filter(([key]) => VIEW_KEYS.includes(key)));
      if (!Object.keys(clean).length) return fail('invalid_patch', `Only ${VIEW_KEYS.join(', ')} can change.`);
      const current = (await viewStore.read()) ?? {};
      const next = { ...current, [projectId]: { ...(current[projectId] ?? {}), ...clean } };
      await viewStore.write(next);
      return { ok: true, view: next[projectId] };
    },

    async handoff_to_ide({ projectId, note } = {}) {
      if (!projectId) return fail('invalid_project', 'Which project should I hand off?');
      return post('/handoff', { projectId, note: String(note ?? '').slice(0, 1000) });
    },

    async log_friction({ projectId, text } = {}) {
      const line = String(text ?? '').trim();
      if (!line) return fail('invalid_text', 'What went wrong?');
      return post('/friction', { projectId, text: line.slice(0, 1000) });
    },

    async switch_machine({ machine } = {}) {
      if (!machines.includes(machine)) return fail('unknown_machine', `Choose one of: ${machines.join(', ') || 'none configured'}.`);
      activeMachine = machine;
      onMachine(machine);
      return { ok: true, machine };
    },

    get activeMachine() { return activeMachine; },
  });
}

/** Gemini Live function declarations for the six tools. */
export function operatorToolDeclarations() {
  const str = description => ({ type: 'STRING', description });
  const obj = (properties, required = []) => ({ type: 'OBJECT', properties, required });
  return [
    { name: 'brief_me', description: 'Read a 90-second decision deck for the active project.', parameters: obj({ projectId: str('Project id') }) },
    { name: 'dispatch_parallel', description: 'Start up to five tasks in parallel and alert on completion.',
      parameters: obj({ projectId: str('Project id'), tasks: { type: 'ARRAY', items: { type: 'STRING' } } }, ['tasks']) },
    { name: 'configure_project_view', description: 'Change how a project appears on the dashboard.',
      parameters: obj({ projectId: str('Project id'), patch: { type: 'OBJECT', description: `Any of ${VIEW_KEYS.join(', ')}` } }, ['projectId', 'patch']) },
    { name: 'handoff_to_ide', description: 'Hand the active project over to your IDE.', parameters: obj({ projectId: str('Project id'), note: str('Short note') }, ['projectId']) },
    { name: 'log_friction', description: 'Record something that slowed you down.', parameters: obj({ text: str('What happened') }, ['text']) },
    { name: 'switch_machine', description: 'Switch which machine runs the work.', parameters: obj({ machine: str('Machine name') }, ['machine']) },
  ];
}
