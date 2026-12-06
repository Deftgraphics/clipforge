# ClipForge — Social Media Setup Guide

Connect YouTube, Facebook Pages, Instagram Reels, TikTok, X, Rumble and Twitch to ClipForge's **Schedule** tab.

- E: build → `http://localhost:4310`
- Portable G: build → `http://localhost:4311`

Use the redirect URI that matches the build you are connecting from. Credentials stay on your PC in `data/schedule.json`.

---

## Quick start

1. Create the developer app in the platform console and enable its upload/publishing product.
2. Register the redirect URI exactly — scheme, host, port, path, no trailing slash.
3. Paste the keys into **Schedule → API settings**, press **Save credentials**, then **Connect**.
4. Approve access, confirm **Connected**, and queue a test post from Library → **Schedule**.

---

## Platform matrix

| Platform | Method | Setup | Cost | Main blocker |
|---|---|---|---|---|
| YouTube | Native | 10–15 min | Free | Google Cloud project + OAuth consent |
| Facebook Page | Native | 15–20 min | Free | A Page; personal profiles cannot post via API |
| Instagram Reels | Native | 20–30 min | Free | Business account linked to a Page + public video URL |
| TikTok | Native | 30–60 min | Free | HTTPS redirect + app audit for public posts |
| X | Native | 10–15 min | Paid credits | API plan and write permissions |
| Rumble | Assisted | 2 min | Free | No public upload API |
| Twitch | Not supported | — | — | No video upload API; live only |

---

## YouTube

1. `console.cloud.google.com` → create project **ClipForge**.
2. **APIs & Services → Library** → enable **YouTube Data API v3**.
3. **OAuth consent screen** → External → app name, support email → add your account under **Test users**.
4. **Credentials → Create credentials → OAuth client ID** → **Web application**.
5. Add redirect URI: `http://localhost:4310/api/schedule/callback/youtube` (4311 for G:).
6. Paste **Client ID** + **Client secret** into ClipForge → API settings → Save.
7. **Connect YouTube** → choose channel → allow upload.

Scopes: `youtube.upload`, `youtube.readonly`.

Notes:
- Testing-mode refresh tokens expire after **7 days**. Reconnect weekly or publish the app.
- Quota is 10,000 units/day; one upload costs ~1,600 → about 6 uploads/day. Resets midnight Pacific.

---

## Facebook Page

1. Create the Page you will post from.
2. `developers.facebook.com/apps` → **Create app** → **Business**.
3. Add **Facebook Login for Web**.
4. **App settings → Basic** → copy **App ID** and **App secret**.
5. **Facebook Login → Settings** → add redirect URI: `http://localhost:4310/api/schedule/callback/facebook`.
6. Add yourself under **App roles** (Admin/Tester).
7. Paste credentials in ClipForge → Save → **Connect Facebook Page** → grant Page access.

Scopes: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`.

Notes:
- Personal profiles cannot be posted to through the API.
- In Development mode only app admins/testers can authorize.

---

## Instagram Reels

Prerequisites:
- Instagram account switched to **Professional** (Business or Creator).
- Linked to a Facebook Page in **Meta Business Suite**.
- Same Meta app as Facebook (or separate App ID/secret).

Steps:
1. Add **Instagram Graph API** + **Facebook Login for Web** to the Meta app.
2. Redirect URI: `http://localhost:4310/api/schedule/callback/instagram`.
3. Permissions: `instagram_basic`, `instagram_content_publish`, plus Page permissions.
4. Paste app credentials in ClipForge → Save → **Connect Instagram** → pick the Page that owns the IG account.
5. Set **Public media base URL** to an HTTPS folder serving the same files as `clips\`, e.g. `https://yoursite.com/clips`.
6. Queue a test Reel.

Notes:
- Instagram only accepts a public `video_url`. A localhost URL will not work.
- Reels: 9:16, MP4 H.264 + AAC, 3 s–15 min, ≤1 GB, caption ≤2,200 characters.

---

## TikTok

1. `developers.tiktok.com` → **Manage apps** → **Create app**.
2. Add **Login Kit** + **Content Posting API**.
3. Start an HTTPS tunnel to ClipForge: `cloudflared tunnel --url http://localhost:4310`.
4. In ClipForge API settings set **Public OAuth base URL** to the tunnel URL. Save.
5. Copy the TikTok redirect URI shown in ClipForge into the TikTok app. It must start with `https://`.
6. Paste **Client key** + **Client secret** → Save → **Connect TikTok**.
7. Submit the app for **Content Posting API audit** — before approval posts are private/self-only.

Scopes: `user.info.basic`, `video.publish`, `video.upload`.

Notes:
- TikTok rejects `http://` redirect URIs. That is why ClipForge has a separate OAuth base URL.
- The tunnel only needs to be live during the OAuth callback; posting uses the saved token.

---

## X (Twitter)

1. `developer.x.com` → create Project/App.
2. **User authentication settings** → OAuth 2.0 → **Web App**.
3. Redirect URI: `http://localhost:4310/api/schedule/callback/x` (or the HTTPS tunnel URI).
4. Scopes: `tweet.read`, `tweet.write`, `users.read`, `media.write`, `offline.access`.
5. Paste **Client ID** (+ secret if confidential) → Save → **Connect X**.
6. Ensure the account has API credits.

Notes:
- X is pay-per-use; the old free posting tier is gone.
- Captions are truncated to 280 characters; video limit ~512 MB / 2 min 20 s.

---

## Rumble (assisted)

1. Create and verify a Rumble account.
2. Queue a post with **Rumble** ticked; ClipForge marks it **Manual**.
3. Press **Open upload**, choose the rendered file from `clips\`, paste the caption, publish.

Rumble has no public video-upload API.

---

## Twitch (not supported for uploads)

Twitch's public API does not allow uploading VODs or clips as new videos. Publishing to Twitch means going live with OBS or Twitch Studio. ClipForge can queue a reminder target that copies the caption and opens the Twitch dashboard.

---

## Content specs

| Platform | Aspect | Length | Caption | Notes |
|---|---|---|---|---|
| YouTube Shorts | 9:16 | ≤3 min | 5,000 | Add #Shorts |
| YouTube | 16:9 | Any | 5,000 | Title ≤100 |
| Facebook | 9:16 / 16:9 | ≤240 min | 5,000 | Page posts only |
| Instagram Reels | 9:16 | 3 s–15 min | 2,200 | Public URL, ≤1 GB |
| TikTok | 9:16 | 3 s–10 min | 2,200 | Audit for public posts |
| X | 16:9 / 1:1 | ≤2 min 20 s | 280 | ≤512 MB, paid API |
| Rumble | 16:9 | No hard limit | — | Manual upload |

Limits change; the platform is the final judge.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `redirect_uri_mismatch` | Exact scheme/host/port/path; copy from ClipForge, no trailing slash |
| `invalid_client` | Wrong client ID/secret or wrong OAuth client type |
| Facebook “App not active” | Add yourself as app Admin/Tester; check redirect URI |
| Instagram “No Business account linked” | Convert IG to Professional and link a Page |
| Instagram cannot reach URL | Public HTTPS URL must download the MP4 without login |
| TikTok redirect error | Must be HTTPS; set Public OAuth base URL; tunnel running |
| TikTok posts private | App not audited for Content Posting API |
| YouTube quota exceeded | ~6 uploads/day; wait for midnight Pacific or new project |
| YouTube `invalid_grant` | 7-day testing token expired; reconnect or publish app |
| X 403 | Missing write scopes or no API credits; reconnect after adding scopes |
| Post stuck scheduled | ClipForge must be running; check local time and clip file |
| Disconnected after moving PC | Reconnect; confirm port matches registered redirect URI |

---

## Security

- Credentials and tokens are stored in plain text in `data/schedule.json`; protect the PC/SSD.
- ClipForge only contacts the platform's own OAuth/upload endpoints.
- Revoke access: Google → Security → Third-party access; Facebook → Business Integrations; TikTok → Authorized apps; X → Connected apps.
- Stop the TikTok tunnel when not connecting; the token keeps working.
- Delete `data/schedule.json` to reset all connections; back it up to keep them.

---

## Official consoles

- YouTube: https://console.cloud.google.com/apis/credentials
- Facebook / Instagram: https://developers.facebook.com/apps/
- TikTok: https://developers.tiktok.com/apps/
- X: https://developer.x.com/en/portal/dashboard
- Rumble upload: https://rumble.com/upload.php
- Twitch dashboard: https://dashboard.twitch.tv

Updated November 2026.
