// 聊天室：消息收发、去重与轮询
import { API_BASE, CHAT_POLL_INTERVAL, STORAGE_KEYS } from '../core/constants.js';
import * as store from '../core/store.js';
import { $, el, escapeHtml } from '../core/dom.js';
import { on } from '../core/events.js';

let lastId = 0;
let timer = null;
const renderedIds = new Set();

function render(messages) {
  const box = $('#chat-messages');
  if (!box) return;
  const frag = document.createDocumentFragment();
  let added = 0;
  messages.forEach(m => {
    if (m.id != null && renderedIds.has(m.id)) return;
    if (m.id != null) renderedIds.add(m.id);
    const timeStr = new Date(m.created_at * 1000).toLocaleString();
    const item = el('div', { class: 'msg' });
    item.innerHTML = `<div class="meta">${escapeHtml(m.username || '匿名')} • ${timeStr}</div><div class="content">${escapeHtml(m.content || '')}</div>`;
    frag.appendChild(item);
    added++;
  });
  if (added) box.appendChild(frag);
  box.scrollTop = box.scrollHeight;
}

async function list() {
  try {
    const r = await fetch(`${API_BASE}/chat?action=list&since_id=${lastId}`);
    const data = await r.json();
    if (data && data.ok && Array.isArray(data.messages) && data.messages.length) {
      lastId = data.messages[data.messages.length - 1].id;
      render(data.messages);
    }
  } catch (err) {
    console.warn('拉取消息失败', err);
  }
}

async function send() {
  const usernameInput = $('#chat-username');
  const contentInput = $('#chat-content');
  const username = (usernameInput.value || '').trim().slice(0, 32);
  const content = (contentInput.value || '').trim().slice(0, 500);
  if (!content) return;
  try {
    const r = await fetch(`${API_BASE}/chat?action=send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, content }),
    });
    const data = await r.json();
    if (data && data.ok) {
      if (username) store.setLocal(STORAGE_KEYS.CHAT_USERNAME, username);
      contentInput.value = '';
      await list();
    }
  } catch (err) {
    console.warn('发送失败', err);
  }
}

export function pollStart() {
  if (timer) return;
  list();
  timer = setInterval(list, CHAT_POLL_INTERVAL);
}

export function pollStop() {
  if (timer) { clearInterval(timer); timer = null; }
}

export function initChat() {
  const usernameInput = $('#chat-username');
  const saved = store.getLocal(STORAGE_KEYS.CHAT_USERNAME);
  usernameInput.value = saved || `游客${Math.floor(Math.random() * 900 + 100)}`;
  $('#chat-send').addEventListener('click', send);
  $('#chat-content').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); send(); }
  });
  $('#chat-content').addEventListener('focus', () => {
    setTimeout(() => { const box = $('#chat-messages'); box.scrollTop = box.scrollHeight; }, 100);
  });
  on('route:change', ({ view }) => { if (view === 'chat') pollStart(); else pollStop(); });
}
