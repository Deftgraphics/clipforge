'use strict';

function mapPrivacy(value) {
  const v = String(value || 'public').toLowerCase();
  if (v === 'private') return 'private';
  if (v === 'unlisted') return 'unlisted';
  return 'public';
}

function buildCaption(post, max = 5000) {
  const caption = String(post.caption || '').trim();
  const tags = String(post.tags || '')
    .split(/[,\s]+/)
    .map((t) => t.replace(/^#+/, '').trim())
    .filter(Boolean);
  let text = caption;
  if (tags.length) {
    const line = tags.map((t) => `#${t}`).join(' ');
    text = text ? `${text}\n\n${line}` : line;
  }
  return text.slice(0, max);
}

async function errorText(res) {
  const raw = await res.text().catch(() => '');
  try {
    const json = JSON.parse(raw);
    const message =
      json?.error?.message ||
      json?.error?.error_user_msg ||
      json?.message ||
      json?.error_description ||
      json?.error?.code ||
      json?.detail;
    if (message) return String(message);
  } catch {
    /* not json */
  }
  return raw.slice(0, 400) || `HTTP ${res.status}`;
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = data?.error?.message || data?.error_description || data?.detail || text.slice(0, 400);
    throw new Error(message || `HTTP ${res.status}`);
  }
  return data;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { mapPrivacy, buildCaption, errorText, fetchJson, sleep };
