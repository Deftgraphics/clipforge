'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildCaption, errorText } = require('./util');

const GRAPH = 'https://graph.facebook.com/v21.0';

function credentials(settings) {
  const c = settings?.platforms?.facebook || {};
  return { appId: c.appId || '', appSecret: c.appSecret || '' };
}

function isConfigured(settings) {
  const { appId, appSecret } = credentials(settings);
  return Boolean(appId && appSecret);
}

async function toBlob(filePath) {
  if (typeof fs.openAsBlob === 'function') return fs.openAsBlob(filePath, { type: 'video/mp4' });
  const buffer = await fs.promises.readFile(filePath);
  return new Blob([buffer], { type: 'video/mp4' });
}

async function publish({ account, post, mediaPath }) {
  const pageId = account.meta?.pageId || account.externalId;
  const token = account.accessToken;
  if (!pageId) throw new Error('No Facebook Page linked. Reconnect and grant Page access.');
  if (!token) throw new Error('Facebook Page token missing. Reconnect the Page.');

  const blob = await toBlob(mediaPath);
  const form = new FormData();
  form.append('access_token', token);
  form.append('source', blob, path.basename(mediaPath));
  form.append('description', buildCaption(post, 5000));
  if (post.title) form.append('title', String(post.title).slice(0, 200));

  const res = await fetch(`https://graph-video.facebook.com/v21.0/${pageId}/videos`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) throw new Error(`Facebook upload failed: ${await errorText(res)}`);

  const data = await res.json().catch(() => ({}));
  if (!data.id) throw new Error('Facebook did not return a video id.');
  return { publishId: data.id, url: `https://www.facebook.com/watch/?v=${data.id}` };
}

async function refreshToken(account, settings) {
  const userToken = account.meta?.userToken;
  if (!userToken) throw new Error('Facebook session expired. Reconnect the Page.');
  const { appId, appSecret } = credentials(settings);
  const url = `${GRAPH}/me/accounts?fields=id,name,access_token&access_token=${encodeURIComponent(userToken)}`;
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || 'Facebook token refresh failed');
  const page = (data.data || []).find((p) => p.id === account.meta?.pageId) || data.data?.[0];
  if (!page?.access_token) throw new Error('Facebook refused to refresh the Page token.');
  account.accessToken = page.access_token;
  account.meta = { ...(account.meta || {}), pageId: page.id, pageName: page.name };
  return account.accessToken;
}

module.exports = { key: 'facebook', label: 'Facebook Page', isConfigured, publish, refreshToken };
