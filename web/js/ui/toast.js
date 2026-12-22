// 全局轻提示
import { $ } from '../core/dom.js';

let timer = null;

export function toast(msg, type = 'info') {
  const node = $('#toast');
  if (!node) return;
  node.textContent = msg;
  node.className = `show ${type}`;
  clearTimeout(timer);
  timer = setTimeout(() => { node.className = ''; }, 2200);
}
