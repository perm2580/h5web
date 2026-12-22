// 统一 API 请求：自动 JSON、携带 token、401 清登录态、统一报错
import { API_BASE } from './constants.js';
import { state, clearAuth } from './state.js';
import { emit } from './events.js';

function appendToken(url, token) {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

export async function api(method, path, body, opts = {}) {
  const m = String(method || 'GET').toUpperCase();
  const url = path.startsWith('/') ? path : `${API_BASE}${path}`;
  const headers = {};
  let payload;

  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  if (!opts.noAuth && state.token) {
    if (m === 'GET') {
      return request(m, appendToken(url, state.token), headers, payload);
    }
    if (payload !== undefined) {
      const obj = JSON.parse(payload);
      if (obj.token === undefined) obj.token = state.token;
      payload = JSON.stringify(obj);
    }
  }
  return request(m, url, headers, payload);
}

async function request(method, url, headers, payload) {
  try {
    const resp = await fetch(url, { method, headers, body: payload });
    const data = await resp.json();
    if (resp.status === 401) {
      clearAuth();
      emit('auth:expired');
    }
    if (!resp.ok && data && data.ok !== false) {
      return { ok: false, error: `HTTP_${resp.status}` };
    }
    return data;
  } catch (err) {
    return { ok: false, error: '网络错误' };
  }
}
