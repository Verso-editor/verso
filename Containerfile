# Verso document editor. server.py (Python stdlib) is the front door with the Sign in add-on (auth.py, which
# also uses cryptography for passkeys and segno for QR codes, pinned by hash in requirements.txt). Everything
# else is the core shared with the desktop app (core/, with the Sync engine in sync/), on Node.js from Debian.
FROM docker.io/library/python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/* && node --version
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
