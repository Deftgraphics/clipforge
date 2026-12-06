'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DIRS } = require('../util');
const store = require('./store');
const platforms = require('./platforms');

function summarize(post) {
  const statuses = post.platforms.map((t) => t.status);
  if (!statuses.length) return 'failed';
  if (statuses.some((s) => s === 'failed')) {
    return statuses.some((s) => s === 'published' || s === 'manual') ? 'partial' : 'failed';
  }
  if (statuses.some((s) => s === 'publishing' || s === 'scheduled')) return 'publishing';
  if (statuses.every((s) => s === 'published')) return 'published';
  if (statuses.every((s) => s === 'manual')) return 'manual';
  return 'partial';
}

async function runPost(postId) {
  const post = store.post(postId);
  if (!post) return null;
  if (post.status === 'canceled') return post;

  post.status = 'publishing';
  post.startedAt = new Date().toISOString();
  store.save();

  const mediaPath = path.join(DIRS.clips, post.mediaFile);
  const exists = fs.existsSync(mediaPath);

  for (const target of post.platforms) {
    if (target.status === 'published' || target.status === 'manual') continue;

    const meta = platforms.get(target.platform);
    if (!meta) {
      target.status = 'failed';
      target.error = 'Unknown platform.';
      store.save();
      continue;
    }

    if (meta.kind === 'manual') {
      target.status = 'manual';
      target.note = meta.blurb;
      target.url = meta.uploadUrl || null;
      store.save();
      continue;
    }

    if (!exists) {
      target.status = 'failed';
      target.error = `Clip file not found: ${post.mediaFile}`;
      store.save();
      continue;
    }

    const adapter = platforms.adapter(target.platform);
    const account = store.account(target.accountId) || store.account(target.platform);
    if (!account) {
      target.status = 'failed';
      target.error = `No ${meta.label} account connected.`;
      store.save();
      continue;
    }

    target.status = 'publishing';
    target.error = null;
    store.save();

    try {
      const result = await adapter.publish({ account, post, mediaPath, settings: store.settings(), target });
      if (result?.manual) {
        target.status = 'manual';
        target.note = result.note || meta.blurb;
        target.url = result.url || meta.uploadUrl || null;
      } else {
        target.status = 'published';
        target.url = result?.url || null;
        target.publishId = result?.publishId || null;
        target.note = result?.note || null;
        target.publishedAt = new Date().toISOString();
        target.accountId = account.id;
      }
    } catch (error) {
      target.status = 'failed';
      target.error = String(error?.message || error).slice(0, 800);
    }
    store.save();
  }

  post.status = summarize(post);
  post.finishedAt = new Date().toISOString();
  store.save();
  return post;
}

module.exports = { runPost, summarize };
