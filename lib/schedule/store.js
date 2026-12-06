'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DIRS } = require('../util');

const FILE = () => path.join(DIRS.data, 'schedule.json');
let cache = null;

function normalize(db) {
  db.accounts = Array.isArray(db.accounts) ? db.accounts : [];
  db.posts = Array.isArray(db.posts) ? db.posts : [];
  db.settings = db.settings && typeof db.settings === 'object' ? db.settings : {};
  db.settings.platforms = db.settings.platforms && typeof db.settings.platforms === 'object' ? db.settings.platforms : {};
  db.settings.pending = db.settings.pending && typeof db.settings.pending === 'object' ? db.settings.pending : {};
  if (!db.settings.stateSecret) db.settings.stateSecret = crypto.randomBytes(24).toString('hex');
  if (typeof db.settings.publicBaseUrl !== 'string') db.settings.publicBaseUrl = '';
  if (typeof db.settings.oauthBaseUrl !== 'string') db.settings.oauthBaseUrl = '';
  return db;
}

function load() {
  if (cache) return cache;
  try {
    cache = normalize(JSON.parse(fs.readFileSync(FILE(), 'utf8')));
  } catch {
    cache = normalize({});
  }
  return cache;
}

function save() {
  const db = load();
  fs.mkdirSync(DIRS.data, { recursive: true });
  const tmp = `${FILE()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE());
  return db;
}

function id(prefix) {
  return `${prefix}${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function settings() {
  return load().settings;
}

function creds(platform) {
  return load().settings.platforms[platform] || {};
}

function setCreds(platform, values) {
  const db = load();
  db.settings.platforms[platform] = { ...(db.settings.platforms[platform] || {}), ...values };
  save();
}

function accounts() {
  return load().accounts;
}

function account(idOrPlatform) {
  const list = accounts();
  return list.find((a) => a.id === idOrPlatform) || list.find((a) => a.platform === idOrPlatform) || null;
}

function upsertAccount(data) {
  const db = load();
  const existing = db.accounts.find(
    (a) => a.platform === data.platform && String(a.externalId) === String(data.externalId)
  );
  if (existing) {
    Object.assign(existing, data, { id: existing.id, connectedAt: new Date().toISOString() });
    save();
    return existing;
  }
  const created = { ...data, id: id('acc_'), connectedAt: new Date().toISOString() };
  db.accounts.push(created);
  save();
  return created;
}

function removeAccount(idValue) {
  const db = load();
  const before = db.accounts.length;
  db.accounts = db.accounts.filter((a) => a.id !== idValue);
  if (db.accounts.length !== before) save();
  return before !== db.accounts.length;
}

function posts() {
  return load().posts;
}

function post(idValue) {
  return posts().find((p) => p.id === idValue) || null;
}

function addPost(data) {
  const db = load();
  const created = {
    ...data,
    id: id('post_'),
    createdAt: new Date().toISOString(),
    status: data.scheduledAt && new Date(data.scheduledAt).getTime() > Date.now() ? 'scheduled' : 'scheduled',
    platforms: (data.platforms || []).map((platform) => ({
      platform,
      status: 'scheduled',
      url: null,
      error: null,
      note: null,
      publishId: null,
    })),
  };
  db.posts.unshift(created);
  save();
  return created;
}

function removePost(idValue) {
  const db = load();
  const before = db.posts.length;
  db.posts = db.posts.filter((p) => p.id !== idValue);
  if (db.posts.length !== before) save();
  return before !== db.posts.length;
}

function publicAccount(a) {
  return {
    id: a.id,
    platform: a.platform,
    name: a.name,
    avatar: a.avatar || null,
    externalId: a.externalId,
    connectedAt: a.connectedAt,
    expiresAt: a.tokenExpiresAt || null,
  };
}

module.exports = {
  load,
  save,
  id,
  settings,
  creds,
  setCreds,
  accounts,
  account,
  upsertAccount,
  removeAccount,
  posts,
  post,
  addPost,
  removePost,
  publicAccount,
};
