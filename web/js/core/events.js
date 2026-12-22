// 轻量事件总线：解耦 feature 模块，禁止 core 反向依赖 feature
const listeners = new Map();

export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => off(name, fn);
}

export function off(name, fn) {
  const set = listeners.get(name);
  if (!set) return;
  set.delete(fn);
  if (!set.size) listeners.delete(name);
}

export function emit(name, detail) {
  const set = listeners.get(name);
  if (!set) return;
  Array.from(set).forEach(fn => {
    try { fn(detail); } catch (err) { console.warn('[events]', name, err); }
  });
}
