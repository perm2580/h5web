// 分类管理（仅管理员）：创建 / 修改 / 删除分类，调整游戏归属、排序与名称
import { api } from '../core/api.js';
import { state } from '../core/state.js';
import { $, el } from '../core/dom.js';
import { on, emit } from '../core/events.js';
import { toast } from '../ui/toast.js';

export async function listCategories() {
  const r = await api('GET', '/api/categories');
  return r.ok && Array.isArray(r.categories) ? r.categories : [];
}

export async function listGames() {
  const r = await api('GET', '/api/games');
  return r.ok && Array.isArray(r.games) ? r.games : [];
}

export async function createCategory({ name, sort }) {
  return api('POST', '/api/categories', { name, sort });
}

export async function updateCategory(id, patch) {
  return api('PUT', `/api/categories/${encodeURIComponent(id)}`, patch);
}

export async function deleteCategory(id) {
  return api('DELETE', `/api/categories/${encodeURIComponent(id)}`, {});
}

export async function updateGame(id, patch) {
  return api('PUT', `/api/games/${encodeURIComponent(id)}`, patch);
}

function errText(r) {
  if (r && r.error === 'FORBIDDEN') return '无管理员权限';
  return (r && r.error) || '未知错误';
}

async function refreshHome() {
  // 分类 / 归属变化后刷新门户首页清单与分类按钮
  try { emit('games:reload'); } catch (e) {}
}

export async function renderCategories() {
  if (!state.isAdmin) return;
  const box = $('#cat-list');
  const gameSel = $('#cat-game-id');
  const targetSel = $('#cat-target');
  if (!box || !gameSel || !targetSel) return;
  const [cats, games] = await Promise.all([listCategories(), listGames()]);
  box.innerHTML = '';
  gameSel.innerHTML = '';
  targetSel.innerHTML = '';

  cats.forEach(c => {
    const name = el('input', { type: 'text', value: c.name || '', maxlength: '24' });
    const sort = el('input', { class: 'cat-sort', type: 'number', value: String(c.sort ?? 0) });
    const save = el('button', { type: 'button', text: '保存' });
    save.addEventListener('click', async () => {
      const r = await updateCategory(c.id, { name: name.value.trim(), sort: Number(sort.value) || 0 });
      if (r.ok) { toast('分类已更新', 'success'); await renderCategories(); await refreshHome(); }
      else toast('修改失败：' + errText(r), 'error');
    });
    const del = el('button', { class: 'cat-del', type: 'button', text: '删除' });
    del.addEventListener('click', async () => {
      if (window.confirm && !window.confirm('确定删除分类「' + (c.name || c.id) + '」？该分类下的游戏会回到默认分类。')) return;
      const r = await deleteCategory(c.id);
      if (r.ok) { toast('分类已删除', 'success'); await renderCategories(); await refreshHome(); }
      else toast('删除失败：' + errText(r), 'error');
    });
    box.appendChild(el('div', { class: 'bk-row cat-row' }, [name, sort, save, del]));
  });
  if (!cats.length) box.appendChild(el('div', { class: 'mod-empty', text: '暂无分类' }));

  games.forEach(g => {
    gameSel.appendChild(el('option', { value: String(g.id), text: g.name || g.id }));
  });
  cats.forEach(c => {
    targetSel.appendChild(el('option', { value: c.id, text: c.name || c.id }));
  });
  const cur = games[0];
  if (cur) {
    targetSel.value = cur.categoryId || 'cat_default';
    const nameInput = $('#cat-game-name');
    const sortInput = $('#cat-game-sort');
    if (nameInput) nameInput.value = cur.name || '';
    if (sortInput) sortInput.value = String(cur.sort ?? 0);
  }
}

function syncGameFields(games) {
  const g = games.find(x => String(x.id) === String($('#cat-game-id')?.value));
  if (!g) return;
  const target = $('#cat-target'), name = $('#cat-game-name'), sort = $('#cat-game-sort');
  if (target) target.value = g.categoryId || 'cat_default';
  if (name) name.value = g.name || '';
  if (sort) sort.value = String(g.sort ?? 0);
}

export function initCategories() {
  const create = $('#cat-create');
  const assign = $('#cat-assign');
  if (create) create.addEventListener('click', async () => {
    if (!state.isAdmin) { toast('无管理员权限', 'error'); return; }
    const name = ($('#cat-new-name')?.value || '').trim();
    if (!name) { toast('请填写分类名称', 'error'); return; }
    const sort = Number($('#cat-new-sort')?.value) || 0;
    const r = await createCategory({ name, sort });
    if (r.ok) {
      toast('分类已创建', 'success');
      const n = $('#cat-new-name'), s = $('#cat-new-sort');
      if (n) n.value = '';
      if (s) s.value = '0';
      await renderCategories();
      await refreshHome();
    } else toast('创建失败：' + errText(r), 'error');
  });
  if (assign) assign.addEventListener('click', async () => {
    if (!state.isAdmin) { toast('无管理员权限', 'error'); return; }
    const id = $('#cat-game-id')?.value;
    if (!id) { toast('请先选择游戏', 'error'); return; }
    const patch = { categoryId: $('#cat-target')?.value || 'cat_default' };
    const nm = ($('#cat-game-name')?.value || '').trim();
    const st = $('#cat-game-sort')?.value;
    if (nm) patch.name = nm;
    if (st !== undefined && st !== '') patch.sort = Number(st) || 0;
    const r = await updateGame(id, patch);
    if (r.ok) { toast('游戏已更新', 'success'); await renderCategories(); await refreshHome(); }
    else toast('保存失败：' + errText(r), 'error');
  });
  const gameSel = $('#cat-game-id');
  if (gameSel) gameSel.addEventListener('change', async () => { syncGameFields(await listGames()); });

  on('center:section', ({ sec }) => { if (sec === 'categories') renderCategories(); });
  on('admin:changed', ({ isAdmin }) => { if (isAdmin) renderCategories(); });
}
