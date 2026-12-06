'use strict';

const youtube = require('./youtube');
const facebook = require('./facebook');
const instagram = require('./instagram');
const tiktok = require('./tiktok');
const x = require('./x');
const manual = require('./manual');

const adapters = { youtube, facebook, instagram, tiktok, x, rumble: manual, twitch: manual };

const meta = [
  {
    key: 'youtube',
    label: 'YouTube',
    kind: 'oauth',
    color: '#ff3b3b',
    blurb: 'Upload as a regular video or a Short.',
    fields: [
      { key: 'clientId', label: 'OAuth Client ID' },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
  },
  {
    key: 'facebook',
    label: 'Facebook Page',
    kind: 'oauth',
    color: '#1877f2',
    blurb: 'Publish to a Page you manage.',
    fields: [
      { key: 'appId', label: 'App ID' },
      { key: 'appSecret', label: 'App secret', secret: true },
    ],
    consoleUrl: 'https://developers.facebook.com/apps/',
  },
  {
    key: 'instagram',
    label: 'Instagram Reels',
    kind: 'oauth',
    color: '#e1306c',
    blurb: 'Business/Creator account linked to a Facebook Page. Needs a public clip URL.',
    fields: [
      { key: 'appId', label: 'App ID (defaults to Facebook)' },
      { key: 'appSecret', label: 'App secret (defaults to Facebook)', secret: true },
    ],
    consoleUrl: 'https://developers.facebook.com/apps/',
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    kind: 'oauth',
    color: '#25f4ee',
    blurb: 'Direct post through the Content Posting API.',
    fields: [
      { key: 'clientKey', label: 'Client key' },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
    consoleUrl: 'https://developers.tiktok.com/apps/',
  },
  {
    key: 'x',
    label: 'X (Twitter)',
    kind: 'oauth',
    color: '#111111',
    blurb: 'OAuth 2.0 with media upload. Requires paid X API credits.',
    fields: [
      { key: 'clientId', label: 'Client ID' },
      { key: 'clientSecret', label: 'Client secret (optional for public client)', secret: true },
    ],
    consoleUrl: 'https://developer.x.com/en/portal/dashboard',
  },
  {
    key: 'rumble',
    label: 'Rumble',
    kind: 'manual',
    color: '#85c742',
    blurb: 'No public upload API - assisted hand-off.',
    uploadUrl: 'https://rumble.com/upload.php',
  },
  {
    key: 'twitch',
    label: 'Twitch',
    kind: 'manual',
    color: '#9146ff',
    blurb: 'No video upload API - live only. Assisted hand-off.',
    uploadUrl: 'https://dashboard.twitch.tv',
  },
];

function list() {
  return meta;
}

function get(key) {
  return meta.find((m) => m.key === key) || null;
}

function adapter(key) {
  return adapters[key] || null;
}

module.exports = { list, get, adapter, adapters };
