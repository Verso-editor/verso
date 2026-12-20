# The Verso sync relay

The Sync add-on keeps your pages the same on your devices. Devices are usually behind home routers or
phone networks that don't accept incoming connections, so they meet at a **relay**: each device
connects out to it, and the relay joins two devices that belong together. This page explains what the
relay does, what it can see, and how to run your own.

## How a connection works

1. When Sync starts, the device connects to the relay over `wss://` (port 443) and proves which device
   it is by signing a one-time challenge with its own key. Its device ID is a fingerprint of that key,
   so nobody else can use it.
2. The device gives the relay the IDs of the devices it is paired with. The relay only tells two devices
   about each other when **both** list each other, so a stranger who learns your ID can't see when
   you're online or reach you.
3. To sync, one device asks the relay to join it to the other. The relay passes bytes between them.
   Inside that pipe the two devices run TLS 1.3 with their own certificates and check each other's ID.
   The relay can't read the data and can't pretend to be either device.
4. **Pairing** uses a one-time code shown on one device and typed on the other. The first part of the
   code tells the relay which devices to join; the rest is a secret that never leaves the two devices.
   Each side proves it knows the secret, tied to that exact encrypted connection. A code works once
   and for 10 minutes.

## What the relay sees and keeps

| | |
|---|---|
| Can see | your device's internet address, its device ID, when it is connected, how much data passes |
| Cannot see | page text, page names, folder names, pictures, anything inside the encrypted pipe |
| Keeps on disk | nothing |
| Keeps in memory | who is connected right now, and per-device byte counts for today (for the limits) |
| Logs | counts only (devices online, data passed), never addresses or IDs |

## Limits on the shared relay

To keep a shared relay fair and affordable, each pair of devices is limited in speed and each device in
data per day (512 KB/s and 500 MB a day unless the relay's owner sets other values). The Sync dialog
shows the limits of the relay you use. Notes are small, so most people never get near them; the first
sync of a library with many pictures or videos is what comes closest.

When a device has sent its day's allowance, both devices are told: the Sync dialog says so and when
sync carries on (midnight UTC). Nothing is lost: whatever didn't get across goes over the next day.

## Running your own relay

The relay is one small Node.js program with no other dependencies and nothing to store.

```bash
node sync/relay.js                                  # listens on 0.0.0.0:8490
docker compose -f sync/relay.compose.yaml up -d     # or as a container, on 127.0.0.1:8490
```

Put a TLS proxy in front (Caddy, nginx, Cloudflare) that passes WebSockets to it, then set the address
in every device's *Sync > Use a different relay* (for example `wss://relay.example.org`). All your
devices must use the same relay.

### Changing the limits

Every limit is a setting (an environment variable; in `sync/relay.compose.yaml` they are all listed).
Change it and restart the relay. `0` means no limit. Anything that isn't a whole number stops the relay
from starting, with a message saying which setting is wrong, so a typo never quietly removes a limit.

| Setting | Standard | What it limits |
|---|---|---|
| `RELAY_RATE_KB` | 512 | speed of each pair of linked devices, KB per second |
| `RELAY_DAILY_MB` | 500 | data each device may send per day (UTC), MB |
| `RELAY_MAX_PER_IP` | 20 | connections from one internet address |
| `RELAY_MAX_CLIENTS` | 5000 | devices online at the same time |
| `RELAY_MAX_SESSIONS` | 8 | links one device may have open at once |
| `RELAY_OWNER_IDS` | none | device IDs (as the Sync dialog shows them, comma-separated) that skip all of the above; a link where either device is listed is not limited |

Devices learn the limits from the relay when they connect, so nothing needs changing on them. If the
relay is only for your own devices, either list their IDs in `RELAY_OWNER_IDS` (strangers stay limited)
or set `RELAY_RATE_KB` and `RELAY_DAILY_MB` to `0`.

Other settings: `RELAY_PORT`, `RELAY_HOST`, `RELAY_TRUST_PROXY=1` (take the visitor's address from the
last `X-Forwarded-For` entry, the one your own proxy adds; only when the relay can be reached solely
through that proxy. Behind Cloudflare, let the proxy work out the real address from Cloudflare's ranges,
e.g. nginx `set_real_ip_from` + `real_ip_header CF-Connecting-IP`, then
`proxy_set_header X-Forwarded-For $remote_addr`). The relay prints the limits it uses when it starts.
