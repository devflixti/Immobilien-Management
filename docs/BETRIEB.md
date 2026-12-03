# Betrieb: vom Code zur Website beim Kunden

Diese Anleitung bringt Hauslotse so ins Internet, wie es später auch bei Kund:innen läuft: eigener Server in Deutschland, eigene Domain mit HTTPS, echte E-Mails, tägliche Backups und automatische Updates aus der CI.

Für einen **Test-Server (Staging)** brauchen Sie etwa 45 Minuten und rund **5 € im Monat**.

---

## 1. Das Gesamtbild

```
  Entwickler:in                GitHub                                Server (Hetzner, DE)
 ─────────────┐        ┌──────────────────────┐            ┌──────────────────────────────────────┐
  git push    │ ─────▶ │ Actions (CI)          │            │  Caddy  ◀── HTTPS (Let's Encrypt)     │
              │        │  • Typecheck          │            │    │                                  │
              │        │  • 107 Tests gegen    │   docker   │    ▼                                  │
              │        │    echte PostgreSQL   │   pull     │  app (API + Web, 1 Container)         │
              │        │  • Image bauen        │ ─────────▶ │    │  ├─ Mail-Worker ──▶ SMTP-Anbieter │
              │        │  → ghcr.io/…:staging  │            │    ▼                                  │
              │        └──────────────────────┘            │  PostgreSQL 16 (RLS) ◀── backup (tägl.)│
                                                            │  Volume: Fotos                         │
                                                            └──────────────────────────────────────┘
                     Browser / Handy ──── https://portal.ihre-domain.de ────▶ Caddy
                     Firmen-Login (optional) ◀──── OIDC ────▶ Entra ID / Google / Keycloak …
```

| Baustein | Wofür | Kosten (ca.) |
|---|---|---|
| **Server** Hetzner CX22 (2 vCPU, 4 GB RAM, 40 GB SSD), Standort Nürnberg/Falkenstein | alles in Docker | 4–5 €/Monat |
| **Domain**, z. B. bei INWX oder Hetzner | `portal.ihre-domain.de` | ca. 1 €/Monat |
| **TLS-Zertifikat** | Caddy holt es automatisch von Let's Encrypt | 0 € |
| **E-Mail-Versand** (Brevo, Mailjet, Amazon SES eu-central-1, Postmark EU) | Einladungen, Passwort-Reset, Benachrichtigungen | 0–15 €/Monat |
| **SMS** (optional: seven.io oder Twilio) | Terminanfragen und Erinnerungen für Mieter:innen, die SMS gewählt haben | ca. 7,5–8 ct pro SMS, nur Verbrauch |
| **Offsite-Backup**: Hetzner Storage Box BX11 (1 TB) | Kopie der DB-Sicherungen und Fotos außerhalb des Servers | ca. 4 €/Monat |
| **Monitoring**: Uptime Kuma (selbst gehostet) oder Better Stack/UptimeRobot (Free) | Alarm, wenn das Portal nicht erreichbar ist | 0 € |
| **CI/CD + Image-Registry**: GitHub Actions + GHCR | Tests, Build, Auslieferung | 0 € bei üblichem Volumen |

**Was wir nicht brauchen:** Databricks, Snowflake oder ein Data Lake sind für Big-Data-Analysen über Terabytes gedacht. Eine Hausverwaltung mit 5.000 Wohnungen erzeugt im Jahr einige zehntausend Tickets. Das schafft PostgreSQL mühelos, Auswertungen inklusive. Ebenfalls unnötig sind Kubernetes, Microservices und ein eigener Identity-Server, solange es keine eigene Kundenanforderung dafür gibt (siehe [IDENTITAET.md](IDENTITAET.md)). Erst ab etwa 100 Verwaltungen lohnt sich eine verwaltete Datenbank, z. B. bei Hetzner, StackIT oder IONOS, mit Point-in-Time-Recovery.

---

## 2. Server anlegen (einmalig)

1. **Hetzner Cloud Console** → Projekt anlegen → *Server hinzufügen*.
   - Standort: Nürnberg oder Falkenstein. Image: **Ubuntu 24.04**. Typ: **CX22**.
   - Netzwerk: IPv4 und IPv6.
   - SSH-Key: Ihren öffentlichen Schlüssel hinzufügen.
   - *Cloud config*: Inhalt von [`deploy/cloud-init.yaml`](../deploy/cloud-init.yaml) einfügen und darin den eigenen SSH-Schlüssel eintragen.
   - Optional *Backups* aktivieren (+20 %): tägliche Server-Snapshots.
2. **DNS**: beim Domain-Anbieter einen `A`-Record (IPv4) und einen `AAAA`-Record (IPv6) für `portal.ihre-domain.de` auf die Server-IP setzen.
3. Nach 2–3 Minuten anmelden mit `ssh deploy@portal.ihre-domain.de`. Die Firewall erlaubt nur die Ports 22, 80 und 443. Das Root-Login ist gesperrt, Sicherheitsupdates laufen automatisch.

> Ist das Repository privat, kann cloud-init die Dateien nicht klonen. Dann kopieren Sie sie vom eigenen Rechner aus auf den Server:
> ```bash
> scp docker-compose.yml .env.example deploy@portal.ihre-domain.de:/opt/hauslotse/
> ```
> ```bash
> scp deploy/Caddyfile deploy@portal.ihre-domain.de:/opt/hauslotse/deploy/
> ```

## 3. Konfigurieren und starten

```bash
cd /opt/hauslotse
cp .env.example .env
nano .env
```

Mindestens diese Werte setzen:

| Variable | Wert |
|---|---|
| `DOMAIN` | `portal.ihre-domain.de` |
| `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` | je `openssl rand -base64 32` |
| `APP_SECRET` | `openssl rand -base64 48`. Danach nicht mehr ändern, sonst werden gespeicherte SSO-Secrets unlesbar. |
| `HAUSLOTSE_IMAGE` | Test-Server: `ghcr.io/devflixti/immobilien-management:staging` |
| `SMTP_URL` | Test-Server: `smtp://mailpit:1025` (alle Mails landen im Test-Postfach) |
| `MAILPIT_AUTH` | `team:<passwort>` für das Test-Postfach |
| `SMS_URL` | Test-Server: `mail:` (SMS landen als Mail in Mailpit, Empfänger `sms-49170…@sms.test`). Leer lassen = kein SMS-Kanal |

Ist das GitHub-Paket privat, meldet sich der Server einmalig an. Dafür brauchen Sie einen Personal Access Token (classic) mit nur dem Recht `read:packages`:

```bash
echo <TOKEN> | docker login ghcr.io -u <github-name> --password-stdin
```

Starten:

```bash
docker compose --profile staging up -d
```

```bash
docker compose logs -f app
```

Warten Sie auf die Meldungen „Migrationen aktuell“ und „Server listening“. Danach erreichen Sie:

- **https://portal.ihre-domain.de**: das Portal. Beim ersten Aufruf erscheint *Verwaltung einrichten*; wer das ausführt, wird automatisch **Betreiber:in**.
- **https://portal.ihre-domain.de/mailpit/**: das Test-Postfach mit allen versendeten E-Mails (Login mit `MAILPIT_AUTH`).

Optional legen Sie Demo-Daten an (vier Häuser, Tickets, zwei Verwaltungen):

```bash
docker compose exec app node --import tsx src/seed.ts
```

## 4. Einmal durchspielen: so läuft es beim Kunden

1. **Als Betreiber:in** → *Betreiber-Konsole* → **Verwaltung einladen** (Name der Hausverwaltung und E-Mail der Ansprechperson).
2. Die Einladungsmail liegt im **Mailpit-Postfach**. Den Link in einem privaten Browserfenster öffnen. Dort richtet die neue Kundin ihr Konto ein, mit 30 Tagen Testphase. In den letzten 14 Tagen sieht ihr Team einen Hinweis. Läuft die Testphase ab, sperrt der Server die Verwaltung automatisch (Daten bleiben erhalten); in der Konsole steht sie dann als *Abgelaufen* und lässt sich mit **+14 Tage** oder **Aktivieren** wieder öffnen.
3. **Als neue Verwaltung**:
   1. Unter *Import* eine Adressliste einfügen. Die Häuser werden per OpenStreetMap angelegt, inklusive digitalem Zwilling.
   2. Unter *Haus → Wohnungen* Wohnungen anlegen.
   3. Unter *Einladen* einen Brief mit QR-Code drucken oder die Einladung direkt per E-Mail senden.
4. **Als Mieter:in** den QR-Code mit dem Handy scannen, ein Konto anlegen und einen Schaden mit Foto melden.
5. **Team einladen**: *Personen → Team → Mitarbeiter:in einladen*. Die Mail landet wieder in Mailpit.
6. **Firmen-Login (SSO)** testen, z. B. mit einem kostenlosen Microsoft-Entra-Testmandanten: siehe [IDENTITAET.md](IDENTITAET.md).
7. In der **Betreiber-Konsole** sehen Sie beide Verwaltungen mit Kennzahlen, aber keine Inhalte. Testen Sie hier auch Sperren und Entsperren.

## 5. Vom Test-Server zur Produktion

| | Staging (Test) | Produktion |
|---|---|---|
| Image | `:staging` (jeder Push auf einen Arbeits-Branch) | `:latest` (nur `main`) oder fest `:sha-abc1234` |
| E-Mails | Mailpit fängt alles ab | echter SMTP-Anbieter (EU, mit AVV) |
| Start | `docker compose --profile staging up -d` | `docker compose up -d` |
| Daten | Demo-Daten erlaubt | **nie** `seed.ts --reset` (in Produktion gesperrt) |

Für die Produktion in `.env` ändern:

```
HAUSLOTSE_IMAGE=ghcr.io/devflixti/immobilien-management:latest
SMTP_URL=smtps://BENUTZER:PASSWORT@smtp-relay.brevo.com:465
MAIL_FROM=Hausverwaltung XY <portal@ihre-domain.de>
```

Optional SMS (siehe unten):

```
SMS_URL=seven://IHR_API_KEY
```

Beim Mail-Anbieter tragen Sie **SPF, DKIM und DMARC** für die Absenderdomain ein, sonst landen Einladungen im Spam.

### SMS für Termine (optional)

Mieter:innen wählen im Profil, wie sie über Termine informiert werden: **E-Mail** (Standard), **SMS** oder **gar nicht**. SMS gibt es nur, wenn alle drei Bedingungen erfüllt sind:

1. Der Server hat einen SMS-Anbieter (`SMS_URL`).
2. Die Verwaltung hat SMS unter *Einstellungen → SMS für Termine* eingeschaltet (nur Admins). Dort steht auch der Verbrauch dieses und des letzten Monats.
3. Die Person hat ihre Handynummer mit einem 6-stelligen Code bestätigt.

Fehlt etwas davon, geht die Nachricht automatisch per E-Mail raus.

| `SMS_URL` | Anbieter | Preis Deutschland (ca., netto) |
|---|---|---|
| `seven://API_KEY` | seven.io, Berlin, AVV nach DSGVO, Prepaid | 7,5 ct |
| `twilio://SID:TOKEN@+49151…` | Twilio (oder `@MG…` für einen Messaging-Service) | ca. 8 ct |
| `mail:` | Test-Server: SMS als Mail in Mailpit | 0 € |
| `log:` | nur ins Log (Standard in der Entwicklung) | 0 € |

**Rechenbeispiel:** 200 Mieter:innen, davon 30 % mit SMS, je 3 Termine im Jahr mit Anfrage und Erinnerung → 360 SMS ≈ **27–29 € pro Jahr**.

Kostenschutz ist eingebaut:
- Nur Nummern mit den Vorwahlen aus `SMS_ALLOWED_PREFIXES` (Standard DE, AT, CH)
- Bestätigungscodes: höchstens 3 pro Person und Stunde sowie 30 pro Verwaltung und Tag
- SMS-Texte bleiben unter 160 Zeichen und enthalten nur Datum, Uhrzeit, Titel und einen Antwortlink

Weitere Einstellungen: `SMS_FROM` (Absendername, max. 11 Zeichen) und `APPT_REMINDER_HOURS` (Erinnerung, Standard 24 h vorher).

## 6. Updates und Rollback

```bash
cd /opt/hauslotse
docker compose pull app
```

```bash
docker compose up -d app
```

Datenbank-Migrationen laufen beim Start automatisch. Sie sind idempotent und laufen jeweils in einer Transaktion.

**Rollback:** In `.env` die vorherige Version fest eintragen (`HAUSLOTSE_IMAGE=…:sha-<vorher>`) und danach `docker compose up -d app` ausführen.

Migrationen sind nur additiv angelegt. Bei Schema-Änderungen, die ältere Versionen nicht verkraften, spielen Sie vorher die Sicherung ein (Abschnitt 7).

Automatisch einspielen lässt sich das z. B. mit einem Cronjob (täglich 4 Uhr) für Staging:

```cron
0 4 * * * cd /opt/hauslotse && docker compose pull -q app && docker compose --profile staging up -d app
```

## 7. Backups

- **Datenbank**: Der Container `backup` sichert täglich nach `/var/lib/docker/volumes/hauslotse_backups`. Er behält 7 Tages-, 4 Wochen- und 6 Monatssicherungen.
- **Fotos**: liegen im Volume `hauslotse_storage`.
- **Offsite**, Pflicht für den Echtbetrieb: beides nächtlich per `restic` oder `borg` auf eine Hetzner Storage Box spiegeln, verschlüsselt. Beispiel:
  ```bash
  restic -r sftp:u123456@u123456.your-storagebox.de:hauslotse backup \
    /var/lib/docker/volumes/hauslotse_backups /var/lib/docker/volumes/hauslotse_storage
  ```
- **Wiederherstellung testen**, einmal pro Quartal:
  ```bash
  gunzip -c <datei>.sql.gz | docker compose exec -T db psql -U postgres hauslotse
  ```

## 8. Betreiber-Aufgaben auf dem Server

Betreiber-Rechte werden bewusst **nicht** im Browser vergeben:

```bash
docker compose exec app node --import tsx src/cli.ts operator list
```

```bash
docker compose exec app node --import tsx src/cli.ts operator add kollegin@firma.de
```

```bash
docker compose exec app node --import tsx src/cli.ts operator remove kollegin@firma.de
```

Notfall-Link zum Passwort-Zurücksetzen, wenn keine E-Mail ankommt (60 Minuten gültig):

```bash
docker compose exec app node --import tsx src/cli.ts operator reset-link person@firma.de
```

## 9. Überwachen

- **Erreichbarkeit**: `https://portal.ihre-domain.de/api/health` minütlich prüfen, z. B. mit Uptime Kuma oder UptimeRobot.
- **Logs**: `docker compose logs --since 1h app`. Die Logs sind strukturiertes JSON, gut für Loki oder Better Stack.
- **Mail-Warteschlange**:
  ```bash
  docker compose exec db psql -U postgres hauslotse -c "select status, count(*) from email_outbox group by 1"
  ```
  ```bash
  docker compose exec db psql -U postgres hauslotse -c "select channel, status, count(*) from email_outbox group by 1, 2"
  ```
  Bleibt `failed` stehen, stimmt der SMTP-Zugang (bzw. bei `channel = sms` der SMS-Zugang) nicht.
- **Fehler-Tracking** (später): GlitchTip, selbst gehostet und Sentry-kompatibel.

## 10. Checkliste vor dem ersten echten Kunden

- [ ] Produktions-Image (`:latest` oder fester `:sha-…`), **kein** Mailpit-Profil
- [ ] SMTP-Anbieter mit AVV; SPF, DKIM und DMARC gesetzt; Test-Mail kommt nicht im Spam an
- [ ] Falls SMS genutzt: Anbieter-Konto mit AVV, Guthaben-Warnung eingerichtet, Test-SMS an eigenes Handy
- [ ] Offsite-Backup läuft, Wiederherstellung einmal getestet
- [ ] Monitoring alarmiert per E-Mail oder Push
- [ ] Impressum und Datenschutzerklärung verlinkt, AVV-Vorlage für Kund:innen vorbereitet
- [ ] Zwei Betreiber:innen eingetragen (Vier-Augen-Prinzip, Ausfallsicherheit)
- [ ] `.env` liegt nur auf dem Server; Passwortmanager-Eintrag für alle Geheimnisse
- [ ] Siehe auch [SICHERHEIT.md](SICHERHEIT.md), Abschnitt 4
