'use strict';

const { buildCaption } = require('./util');

/**
 * Assisted platforms: no public upload API exists.
 * The queue records the caption and gives the user a one-click hand-off.
 */
const MANUAL = {
  rumble: {
    key: 'rumble',
    label: 'Rumble',
    uploadUrl: 'https://rumble.com/upload.php',
    note: 'Rumble has no public upload API. ClipForge prepares the caption and opens Rumble upload for you.',
  },
  twitch: {
    key: 'twitch',
    label: 'Twitch',
    uploadUrl: 'https://dashboard.twitch.tv',
    note: 'Twitch does not accept video uploads. Go live with OBS or export the clip to YouTube/TikTok.',
  },
};

function forPlatform(key) {
  return MANUAL[key] || null;
}

async function publish({ post, target }) {
  const meta = MANUAL[target.platform];
  return {
    manual: true,
    url: meta?.uploadUrl || null,
    note: meta?.note || 'Manual upload required.',
    caption: buildCaption(post, 2200),
  };
}

module.exports = { forPlatform, publish, MANUAL };
