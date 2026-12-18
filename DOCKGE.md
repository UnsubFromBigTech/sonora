# Sonora preview on TrueNAS with Dockge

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
