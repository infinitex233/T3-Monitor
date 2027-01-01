// Load before the host keymap. Only claim Escape when monitor UI is actually open.
const key = Symbol.for('t3-monitor.escape');
const dismissers = globalThis[key] ?? new Set();
if (typeof window !== 'undefined' && !globalThis[key]) {
  globalThis[key] = dismissers;
  let held = false;
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    if (!event.repeat) held = [...dismissers].some(dismiss => dismiss());
    if (!held) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener('keyup', event => {
    if (event.key !== 'Escape' || !held) return;
    held = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener('blur', () => { held = false; });
}

export function onMonitorEscape(dismiss) {
  dismissers.add(dismiss);
  return () => dismissers.delete(dismiss);
}
