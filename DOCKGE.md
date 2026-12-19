# Sonora on TrueNAS with Dockge

## Managed accounts (new, standalone stack)

Use **`dockge/accounts.yaml`** for password sign-in. Updating the image in the old listener stack does not switch authentication. The default image command is still the original player, **not** the account gateway. Never publish the player, vault, MeTube or the Docker socket directly.

1. Build and publish the commit containing `accounts.mjs` using the Docker image workflow. Use that build's `sha-…` tag, not `sha-1101e90`.
2. In a new Dockge stack, paste `dockge/accounts.yaml`. Set `SONORA_TAG`, `SONORA_ORIGIN` (for example `https://music.example.com`, no path or trailing slash) and a random temporary `SONORA_ADMIN_PASSWORD` of 12–256 characters. Keep secrets out of Git. Choose a free `LOCAL_PORT` (default 4180).
3. Reverse proxy a dedicated HTTPS hostname to `127.0.0.1:LOCAL_PORT` on the same host. Preserve the browser Origin header. Set request limits for login and downloads at the proxy. Allow over 60 seconds for the queue request. Do not cache authenticated responses. If the proxy runs in a container, use a private network to the gateway instead of exposing ports publicly.
4. Sign in as `admin`, change the temporary password, then remove `SONORA_ADMIN_PASSWORD` from Dockge and recreate the container. The bootstrap value is used only when the admin does not exist. Restarting signs everyone out. Sessions expire after 12 hours.
5. Create lowercase usernames and temporary passwords at `/account`. Deliver each temporary password privately. New users and users with reset passwords must set a different password before music access. Disable/enable accounts without deleting data. The administrator has no music UI or access to listener endpoints. Use a separate listener account to play music. Users can change passwords or sign out in Settings → Account. Password reset grants control of the account to whoever receives the temporary password; restrict administrator access accordingly.

Each active listener has a private player process, library, history and download list; budget memory and cache space per active listener. Audio files and embedded tags are shared. Click Download once in the web player. Keep the requesting tab open: it starts a browser download when the server copy is ready. If blocked, use Save or Library → My Downloads → Save to this device. Other tabs and devices never auto-save. Desktop handoff still requires browser confirmation.

The managed stack now runs bundled yt-dlp first, then MeTube. If neither succeeds it checks an optional read-only MP3 library (uncomment the /alternate volume in dockge/accounts.yaml, using exact YouTube video IDs as filenames) and otherwise tries Sonora's playback stream with FFmpeg. Only mount files all listeners may access. Playback can also depend on YouTube: an upstream block may affect both routes. Playback conversion does not guarantee artwork, tags or higher fidelity. No automatic title-based substitutions. Failed jobs can be retried; restarting during a download may require another click. In Search, use **Select**, choose tracks, then **Add to Library (Favorites)** or **Add to playlist**.

**Migration:** This stack creates new named volumes. It does not automatically import legacy accounts, playlist history or download selections. Back up the old volumes first. Export each old library and import it under the matching listener, then reselect downloads. Keep old volumes until verified; do not point two workers at the same folder. Back up both the new accounts and songs volumes together. Avoid reusing a hostname with an old cached service worker; clear old site data before switching.

**Settings → Downloads:** Test connection checks the bundled yt-dlp version, FFmpeg, FFprobe and MeTube's private /version endpoint. It does not request a song or verify YouTube availability. Recent activity shows the last 20 distinct tracks requested by the signed-in listener, including cached results, fallback source and sanitized errors. Existing library items appear here only after a new request. Set SONORA_MP3_KBPS in Dockge to 128, 192 or 320 (default) and recreate the gateway to change the target for new encodes. This does not change existing MP3s or improve source fidelity. The legacy listener stack still uses MeTube first.

**Queue troubleshooting:** Check `sonora` and `metube` logs. A 401 requires sign-in; an origin mismatch means the HTTPS origin does not match. Check the private worker URL `http://metube:8081`, shared `/downloads` volume and UID/GID 1000 write access. Queued does not mean downloaded: check the worker log for source restrictions or extraction failures. Do not post credentials or cookies. Run `node --test accounts.test.mjs vault.test.mjs` after bundling the server to test locally with a simulated worker.

## Legacy per-listener stack (not managed accounts)

This public code is based on Musike 1.6.0 (MIT). Account data, hashes, listening history and music stay on your server. Only download music you have permission to store. Do not use the inherited root docker-compose.yml: it runs the upstream Musike image.

## Publish the image

1. This update overlays UnsubFromBigTech/sonora main at 41706772a4c1e774e3bf1731ca28711fa1529cf4 (Musike 1.5.1). Extract the update ZIP, then upload its **contents**, preserving subdirectories, at the repository root on a new branch. Do not commit the ZIP or any Dockge .env files. Review the diff and merge. Existing docker.yml is unchanged.
2. GitHub → Actions → enable workflows if disabled on the fork. Select **Docker image** → Run workflow → main. Wait for a green build. Manual builds publish `ghcr.io/unsubfrombigtech/sonora:sha-…`, not `latest`. Use the exact tag shown under Packages. No v* release tag is required.
3. Check the **sonora** container package visibility separately. Public source does not guarantee public GHCR pulls. If necessary set the package public in Package settings before using anonymous pulls. A public image does not make the server public.

## Deploy via Dockge

Requires Docker Compose 2.23.1+ for inline configs. This is a two-stack preview, not a hosted service. Only the proxy and Sonora gateways should be trusted; never expose the internal vault or MeTube. No real TrueNAS deployment has been performed.

1. Dockge → Compose a stack → `sonora-core`. Paste `dockge/core.yaml`. In Dockge's .env editor set `SONORA_TAG` to the exact published tag, e.g. `SONORA_TAG=sha-xxxxxxx` with the real suffix. Deploy once. It creates the shared audio volume, private selections database, and gateway network.
2. Create `sonora-joey` in Dockge using `dockge/listener.yaml`. Set these values locally in the stack .env, not GitHub:

```dotenv
SONORA_TAG=sha-xxxxxxx
LOGIN=joey
LOCAL_PORT=4411
HASH='replace-with-local-bcrypt-hash'
```

Generate a bcrypt hash interactively with `docker run --rm -it caddy:2-alpine caddy hash-password` on a trusted Docker machine. Keep single quotes around the hash to preserve dollar signs. Never send the password or hash in chat. Use a different project name, port, hash, lowercase login and HTTPS hostname for each person. Do not reuse logins or projects.
3. The listener is deliberately **loopback-only**. A host-network HTTPS reverse proxy can forward to `127.0.0.1:4411` and must preserve Authorization. A bridge-network proxy cannot use that address: put the proxy and listener gateway on a dedicated proxy network and target a unique gateway alias instead. Do not expose Basic authentication over plaintext LAN or WAN. Do not join a proxy to the internal vault network. The desktop Download action requires the resulting HTTPS origin.
4. Verify wrong/missing credentials get 401. Check a real song, queue it, refresh My Downloads, and save a device copy. Confirm a second user can stream that same ID without seeing the first user's list. Shared tags are editable by the first saver. Test backup and recovery before production.

Storage: Docker named volumes on the Docker host, not custom TrueNAS dataset paths. Back up `sonora-audio`, core selections and each listener library. Never delete volumes during upgrades. Use the same new image tag in every stack, redeploy core then listeners, retain the last working tag. Pin MeTube and Caddy to tested versions before production. Local tests used mock upstreams; live Docker, Caddy, FFmpeg and MeTube still need verification.
