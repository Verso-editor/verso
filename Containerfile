# Verso document editor. server.py (Python stdlib) is the front door with the Sign in add-on (auth.py, which
# also uses cryptography for passkeys and segno for QR codes, pinned by hash in requirements.txt). Everything
# else is the core shared with the desktop app (core/, with the Sync engine in sync/), on Node.js 24 (the program from its
# official image: Debian's own version gets its security fixes late).
# Both images are pinned by digest; tools/deps.py moves them to the newest build, with its security fixes.
FROM docker.io/library/node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS node
FROM docker.io/library/python:3.13-slim@sha256:608ead88b4be5e5f73e861b3fc7cc07076c9565a907051140a252e4d7be36534
RUN apt-get update && apt-get -y upgrade && apt-get install -y --no-install-recommends libstdc++6 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN node --version
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check --require-hashes --only-binary=:all: -r requirements.txt && rm requirements.txt
COPY server.py auth.py people.py ./
COPY static ./static
COPY extensions ./extensions
COPY sync/agent.js sync/engine.js sync/identity.js sync/peer.js sync/picks.js sync/relay.js sync/share.js sync/ws.js ./sync/
COPY core ./core
RUN chmod -R a+rX /app
ENV VERSO_DATA=/data VERSO_HOST=0.0.0.0 VERSO_PORT=8470 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8470
HEALTHCHECK --interval=60s --timeout=5s CMD python3 -c "import urllib.request as u; u.urlopen(u.Request('http://127.0.0.1:8470/api/auth/state', headers={'Host': 'localhost'}))"
# An ordinary user, never root (compose also sets user 1000:1000; this covers a plain `podman run`).
USER 1000:1000
CMD ["python3", "-u", "server.py"]
