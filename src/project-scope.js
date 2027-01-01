// Project and function scoping across turns, plus a non-blocking background wait cap.
// Pure logic: no network, no DOM, every side effect is injected.

export const DEFAULT_WAIT_CAP_MS = 5500;

/**
 * Holds the active project and function for the whole session. Tool calls inherit it, and a
 * call that names a different project is refused until the scope is changed on purpose.
 */
export function createProjectScope({ project = null, fn = null } = {}) {
  let active = { project, fn };
  return Object.freeze({
    get: () => ({ ...active }),
    set(next = {}) {
      active = {
        project: next.project !== undefined ? next.project : active.project,
        fn: next.fn !== undefined ? next.fn : active.fn,
      };
      return { ...active };
    },
    apply(args = {}) {
      const given = args.projectId ?? args.project ?? null;
      if (given && active.project && given !== active.project) {
        return { ok: false, code: 'scope_mismatch', message: `This session is scoped to ${active.project}.` };
      }
      return { ok: true, args: { ...args, projectId: given || active.project, fn: args.fn || active.fn } };
    },
    wrap(tool) {
      return async args => {
        const scoped = this.apply(args);
        return scoped.ok ? tool(scoped.args) : scoped;
      };
    },
  });
}

/**
 * Starts long work, waits at most `waitCapMs` for it, then hands back a running ref so the
 * conversation never blocks. Finished results are spoken once the session is idle.
 */
export function createBackgroundRunner({
  waitCapMs = DEFAULT_WAIT_CAP_MS, isIdle = () => true, speak = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  const queued = [];
  let counter = 0;

  function flush() {
    let spoken = 0;
    while (queued.length && isIdle()) { speak(queued.shift()); spoken += 1; }
    return spoken;
  }

  return Object.freeze({
    async run(label, work) {
      const ref = `bg-${++counter}`;
      const job = Promise.resolve().then(work);
      let timer;
      const cap = new Promise(resolve => { timer = setTimer(() => resolve({ timedOut: true }), waitCapMs); });
      const first = await Promise.race([
        job.then(result => ({ result }), error => ({ error })),
        cap,
      ]);
      clearTimer(timer);
      if (first.timedOut) {
        job.then(
          () => { queued.push(`${label} is finished.`); flush(); },
          () => { queued.push(`${label} did not finish. You can retry it.`); flush(); },
        );
        return { status: 'running', ref, speech: `${label} is running in the background. I will tell you when it is done.` };
      }
      if (first.error) return { status: 'failed', ref, speech: `${label} did not finish.` };
      return { status: 'done', ref, result: first.result };
    },
    flush,
    get pending() { return queued.length; },
  });
}
