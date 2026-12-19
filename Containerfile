# Verso document editor - stdlib Python server + static web app. The Sign in add-on (auth.py) also uses
# cryptography (passkey signatures) and segno (QR codes), pinned by hash in requirements.txt.
FROM docker.io/library/python:3.13-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check --require-hashes --only-binary=:all: -r requirements.txt && rm requirements.txt
COPY server.py auth.py ./
COPY static ./static
COPY extensions ./extensions
RUN chmod -R a+rX /app
ENV VERSO_DATA=/data VERSO_HOST=0.0.0.0 VERSO_PORT=8470 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8470
HEALTHCHECK --interval=60s --timeout=5s CMD python3 -c "import urllib.request as u; u.urlopen(u.Request('http://127.0.0.1:8470/api/auth/state', headers={'Host': 'localhost'}))"
CMD ["python3", "-u", "server.py"]
