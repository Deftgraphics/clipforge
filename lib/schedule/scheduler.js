'use strict';

const store = require('./store');
const { runPost } = require('./publish');

const INTERVAL_MS = 15_000;
const inFlight = new Set();
let timer = null;

function recover() {
  const db = store.load();
  let changed = false;
  for (const post of db.posts) {
    if (post.status === 'publishing') {
      post.status = 'scheduled';
      for (const target of post.platforms) {
        if (target.status === 'publishing') target.status = 'scheduled';
      }
      changed = true;
    }
  }
  if (changed) store.save();
}

async function tick() {
  const now = Date.now();
  for (const post of [...store.posts()]) {
    if (post.status !== 'scheduled') continue;
    if (!post.scheduledAt) continue;
    if (new Date(post.scheduledAt).getTime() > now) continue;
    if (inFlight.has(post.id)) continue;

    inFlight.add(post.id);
    runPost(post.id)
      .catch((error) => console.error(`[schedule] ${post.id} failed:`, error.message))
      .finally(() => inFlight.delete(post.id));
  }
}

function start() {
  recover();
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    tick().catch((error) => console.error('[schedule] tick error:', error.message));
  }, INTERVAL_MS);
  tick().catch(() => {});
  console.log(`[schedule] running - checking every ${INTERVAL_MS / 1000}s`);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tick, recover };
