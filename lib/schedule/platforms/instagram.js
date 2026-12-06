'use strict';

const path = require('node:path');
const { buildCaption, errorText, sleep } = require('./util');

const GRAPH = 'https://graph.facebook.com/v21.0';

function publicUrl(settings, mediaPath) {
  const base = String(settings?.publicBaseUrl || '').trim();
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/${encodeURIComponent(path.basename(mediaPath))}`;
}

async function reachable(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    return res.ok;
  } catch {
    return false;
  }
}

async function publish({ account, post, mediaPath, settings }) {
  const igUserId = account.meta?.igUserId || account.externalId;
  const token = account.meta?.pageToken || account.accessToken;
  if (!igUserId) throw new Error('No Instagram Business account linked. Reconnect Instagram.');
  if (!token) throw new Error('Instagram token missing. Reconnect the account.');

  const videoUrl = publicUrl(settings, mediaPath);
  if (!videoUrl) {
    throw new Error(
      'Instagram needs a public video URL. Add "Public media base URL" in Schedule settings and host the clips folder there.'
    );
  }
  if (!(await reachable(videoUrl))) {
    throw new Error(`Instagram could not reach ${videoUrl}. Make sure the file is publicly accessible.`);
  }

  const createRes = await fetch(`${GRAPH}/${igUserId}/media`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      media_type: 'REELS',
      video_url: videoUrl,
      caption: buildCaption(post, 2200),
      share_to_feed: 'true',
      access_token: token,
    }),
  });
  const created = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !created.id) {
    throw new Error(`Instagram rejected the Reel: ${await errorText(createRes)}`);
  }

  let status = 'IN_PROGRESS';
  for (let i = 0; i < 60; i += 1) {
    await sleep(5000);
    const res = await fetch(
      `${GRAPH}/${created.id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`
    );
    const data = await res.json().catch(() => ({}));
    status = data.status_code || status;
    if (status === 'FINISHED') break;
    if (status === 'ERROR' || status === 'EXPIRED') {
      throw new Error(`Instagram could not process the video (${status}): ${data.status || 'unknown'}`);
    }
  }
  if (status !== 'FINISHED') throw new Error('Instagram timed out processing the video.');

  const publishRes = await fetch(`${GRAPH}/${igUserId}/media_publish`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ creation_id: created.id, access_token: token }),
  });
  const published = await publishRes.json().catch(() => ({}));
  if (!publishRes.ok || !published.id) {
    throw new Error(`Instagram publish failed: ${await errorText(publishRes)}`);
  }

  let url = null;
  try {
    const info = await fetch(
      `${GRAPH}/${published.id}?fields=permalink&access_token=${encodeURIComponent(token)}`
    ).then((r) => r.json());
    url = info.permalink || null;
  } catch {
    /* permalink is optional */
  }

  return { publishId: published.id, url, note: 'Published as an Instagram Reel.' };
}

async function refreshToken(account) {
  return account.accessToken;
}

module.exports = { key: 'instagram', label: 'Instagram Reels', publish, refreshToken, publicUrl };
