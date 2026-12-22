// 数值修改器预留接口：仅保留注册与查询契约，具体游戏存档格式确定后接入
import { $ } from '../core/dom.js';
import { on } from '../core/events.js';
import { toast } from '../ui/toast.js';

const registry = new Map();

export function registerModifier(gameId, { read, write, schema }) {
  if (!gameId) return;
  registry.set(String(gameId), { read, write, schema });
}

export function getModifier(gameId) {
  return registry.get(String(gameId));
}

export function openModifier(gameId) {
  const modifier = getModifier(gameId);
  if (modifier) {
    toast('数值修改器即将开放');
    return modifier;
  }
  toast('数值修改器即将开放');
  return null;
}

export function initModifier() {
  $('#mod-fab').addEventListener('click', () => toast('数值修改器即将开放'));
  const placeholder = $('#modifier-placeholder');
  if (placeholder) {
    placeholder.addEventListener('click', () => toast('数值修改器即将开放'));
  }
  on('center:section', ({ sec }) => { if (sec === 'modifier') toast('数值修改器即将开放'); });
}
