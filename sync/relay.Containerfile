# Verso sync relay (sync/relay.js): the meeting point Verso devices use to reach each other.
# Build from the Verso folder:  podman build -f sync/relay.Containerfile -t verso-relay .
# It needs no data folder and keeps nothing on disk. Put TLS in front (Cloudflare, Caddy, nginx).
FROM docker.io/library/node:22-alpine
WORKDIR /relay
COPY sync/relay.js sync/ws.js sync/identity.js ./
RUN chmod -R a+rX /relay
USER node
ENV RELAY_PORT=8490 RELAY_HOST=0.0.0.0 NODE_ENV=production
EXPOSE 8490
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8490/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "relay.js"]
