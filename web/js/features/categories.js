// 分类管理预留接口：读接口可用，写接口当前返回 501 并提示
import { api } from '../core/api.js';
import { $, $$, el } from '../core/dom.js';
import { on } from '../core/events.js';
import { toast } from '../ui/toast.js';

function notImplemented(r) {
  if (r && r.error === 'not_implemented') {
    toast('分类管理即将开放');
    return true;
  }
  return false;
}

export async function listCategories() {
  const r = await api('GET', '/api/categories');
  return r.ok && Array.isArray(r.categories) ? r.categories : [];
}

export async function createCategory({ name, sort }) {
  const r = await api('POST', '/api/categories', { name, sort });
  if (notImplemented(r)) return { ok: false, error: 'not_implemented' };
  return r;
}

export async function updateCategory(id, patch) {
  const r = await api('PUT', `/api/categories/${encodeURIComponent(id)}`, patch);
  if (notImplemented(r)) return { ok: false, error: 'not_implemented' };
  return r;
}

export async function deleteCategory(id) {
  const r = await api('DELETE', `/api/categories/${encodeURIComponent(id)}`);
  if (notImplemented(r)) return { ok: false, error: 'not_implemented' };
  return r;
}

export function initCategories() {
  const placeholder = $('#categories-placeholder');
  if (placeholder) {
    $$('[data-cat-action]', placeholder).forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.catAction;
        if (action === 'create') createCategory({ name: '新分类' });
        else if (action === 'update') updateCategory('cat_default', { name: '默认' });
        else if (action === 'delete') deleteCategory('cat_default');
        else toast('分类管理即将开放');
      });
    });
  }
  on('center:section', ({ sec }) => { if (sec === 'categories') listCategories(); });
}
