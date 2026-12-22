// 通用弹窗管理：遮罩、ESC 与焦点管理（存档决策弹窗由 save.js 单独控制）
import { $, $$ } from '../core/dom.js';

let lastFocused = null;

export function openModal(id) {
  const mask = typeof id === 'string' ? $(`#${id}`) : id;
  if (!mask) return;
  lastFocused = document.activeElement;
  mask.classList.add('show');
  const focusable = mask.querySelector('input:not([type="hidden"]), button:not([disabled])');
  if (focusable) focusable.focus();
}

export function closeModal(id) {
  const mask = typeof id === 'string' ? $(`#${id}`) : id;
  if (!mask) return;
  mask.classList.remove('show');
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  lastFocused = null;
}

export function closeAllModals() {
  $$('.acct-mask.show').forEach(mask => mask.classList.remove('show'));
  lastFocused = null;
}

export function initModals() {
  $$('.acct-mask').forEach(mask => {
    mask.addEventListener('click', e => { if (e.target === mask) closeModal(mask); });
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const open = $$('.acct-mask.show');
    if (open.length) closeModal(open[open.length - 1]);
  });
}
