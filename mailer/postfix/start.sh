#!/bin/sh
# Fill in the settings, make the DKIM key on first start (kept in the /dkim volume), start OpenDKIM, then
# run Postfix in the foreground.
set -eu
: "${DOMAIN:=versoeditor.co.za}" "${MAIL_HOST:=mail.versoeditor.co.za}" "${DKIM_SELECTOR:=verso}"
: "${MAILER_NET:?set MAILER_NET to the mailer network, e.g. 172.31.250.0/28}"
for v in "$DOMAIN" "$MAIL_HOST" "$DKIM_SELECTOR" "$MAILER_NET"; do
  case "$v" in *[!A-Za-z0-9./-]*|'') echo "bad setting: $v" >&2; exit 1;; esac
done
fill() { sed -i -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__MAIL_HOST__|$MAIL_HOST|g" \
  -e "s|__SELECTOR__|$DKIM_SELECTOR|g" -e "s|__MAILER_NET__|$MAILER_NET|g" "$1"; }
fill /etc/postfix/main.cf
fill /etc/opendkim.conf
if [ ! -s "/dkim/$DKIM_SELECTOR.private" ]; then
  opendkim-genkey -b 2048 -h sha256 -s "$DKIM_SELECTOR" -d "$DOMAIN" -D /dkim
  echo "New DKIM key made. Put this DNS record in place before sending:"
  cat "/dkim/$DKIM_SELECTOR.txt"
fi
chown -R opendkim:opendkim /dkim && chmod 700 /dkim && chmod 600 "/dkim/$DKIM_SELECTOR.private"
mkdir -p /run/opendkim && chown opendkim:opendkim /run/opendkim
opendkim -x /etc/opendkim.conf
postconf -e "smtp_helo_name = $MAIL_HOST"
newaliases 2>/dev/null || true
exec postfix start-fg
