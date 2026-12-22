# Verso's mail service

The web app's **Sign in** add-on can email you a 6-digit code each time you sign in. Those emails need a
mail server. You don't have to set one up: by default Verso sends them through **Verso's mail service**
at `https://smtp.versoeditor.co.za`. You can still use your own mail account instead (Sign-in settings >
Code by email > Send codes through > My own mail server).

## What it does

It does one job. Your Verso asks it to send *"your Verso code is 123456"* to your address, and it sends
exactly that, in Verso's own words, from `no-reply@versoeditor.co.za`. It can't send anything else: the
caller chooses only the address, the kind of email (sign-in code, set-up code, password reset code, recovery address code, test) and the 6 digits.

It can also email the one-time link for a new person (*People and groups*), but only links to Verso addresses that
whoever runs the service has listed in `MAILER_INVITE_HOSTS`. Without that rule anyone could use it to mail people a
link to a bad site. On other addresses Verso shows you the link to send yourself, or use your own mail server.

## What it sees and keeps

- It sees the address and the code, because it has to put them in the email.
- It keeps neither. The log has counts only ("sent (signin)"), never addresses, codes or internet addresses.
- To count the limits it keeps, in memory and only until the end of the day, a keyed hash of each address
  and the internet address that asked. A restart forgets them.
- A code is only the second step: on its own, without your password, it doesn't get anyone into your Verso.
  If you'd rather nobody else ever sees your codes, use your own mail server or an authenticator app.

## Limits

So that nobody can use it to flood someone with emails:

| Limit | Default |
|---|---|
| Emails to one address per day | 10 |
| Time between two emails to one address | 20 seconds |
| Emails one internet address (IPv6: one /48) may ask for per day | 30 |
| Emails in all per day | 1000 |

Days are UTC. When a limit is reached, Verso shows why. Your backup codes always work.

## Turning it off

Set `VERSO_MAILER=off` where the web app runs. With no mail server of its own, Verso then can't send email
codes. `VERSO_MAILER=https://…` points Verso at a mail service you run yourself (plain `http://` is only
allowed to the same computer).

## Running your own

The service is in `mailer/`: `mailer.py` (the web part, Python standard library only) and `postfix/` (Postfix +
OpenDKIM, which sign and deliver the mail). `docker compose -f mailer/compose.yaml up -d --build` starts both.
Neither publishes a port: put a TLS proxy (nginx, Caddy) in front of the mailer, and only the mailer can hand
mail to Postfix. Postfix takes no mail from the internet.

The proxy **must overwrite** `X-Forwarded-For` with the real caller's address (nginx:
`proxy_set_header X-Forwarded-For $remote_addr;`), because the mailer counts its per-caller limit by the
last entry there (`MAILER_TRUST_PROXY=1`). Behind Cloudflare, first restore the real address (nginx
`set_real_ip_from` Cloudflare's ranges + `real_ip_header CF-Connecting-IP;`), or every caller looks like a
Cloudflare server. Never append to the header (`$proxy_add_x_forwarded_for`): a caller could then
choose their own address.

For the mail to arrive (and not land in spam), the sending server needs, besides outgoing port 25:

1. A name for the server, e.g. `mail.example.com` with an A record to its address (not behind a proxy).
2. Reverse DNS (PTR) for that address pointing back at the same name: set it in your hosting provider's panel.
3. An SPF record on that name: `mail.example.com TXT "v=spf1 ip4:<address> -all"`.
4. The DKIM record that `docker logs verso-postfix` prints on the first start, at `verso._domainkey.example.com`.
5. A DMARC record on the From domain, e.g. `_dmarc.example.com TXT "v=DMARC1; p=reject"`.

Then set `DOMAIN`, `MAIL_HOST` and the `MAILER_*` settings in `mailer/compose.yaml`. Back up `mailer/dkim/`:
it holds the private signing key.
