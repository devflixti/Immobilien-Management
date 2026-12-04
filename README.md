# 🏠 Hauslotse

**Das Mieterportal für Hausverwaltungen:** Mieter melden Schäden per Handyfoto, die Verwaltung bearbeitet sie an einem Ort und bündelt Handwerkertermine über Häuser hinweg. Zu jedem Haus gibt es einen digitalen 3D-Zwilling mit Umgebung und Sonnenstand.

<p>
  <img src="docs/screenshots/cockpit.webp" width="64%" alt="Verwaltungs-Cockpit mit Synergie-Radar">
  <img src="docs/screenshots/mieter-start.webp" width="30%" alt="Mieter-Startseite auf dem Handy">
</p>

> **Status:** v0.1, lauffähig und getestet. Was als Nächstes kommt, steht im **[Fahrplan (ROADMAP.md)](ROADMAP.md)**.

---

## Was kann Hauslotse?

### Für Mieter:innen (Handy, als App installierbar)
- **Schaden melden in 3 Schritten:** wo (eigene Wohnung oder Treppenhaus, Hof, Keller …) → was (Gewerk) → Foto und Beschreibung. Die Kamera öffnet sich direkt.
- **Notfall-Hinweise:** Bei Wasser, Gas oder Strom erscheint sofort die Notdienstnummer.
- **Status verfolgen:** eingegangen → bekannt → Termin → erledigt, mit Nachrichten der Verwaltung.
- **„Im Haus bekannt“:** Schäden, die die Verwaltung veröffentlicht hat, sehen alle im Haus, *ohne* zu erfahren, wer gemeldet hat. Mit **„Betrifft mich auch“** statt einer Doppelmeldung.
- **Pinnwand:** Infos, Termine, Warnungen und **Sammeltermine** („Sanitärfirma kommt am … – noch 12 Tage zum Melden“).
- **Das eigene Haus in 3D** mit Sonnenstand für jeden Tag des Jahres.

### Für die Verwaltung (Desktop)
- **Cockpit:** offene Tickets, Notfälle, überfällige Tickets, Ø Reaktionszeit, Tickets nach Gewerk und Haus.
- **⚡ Synergie-Radar:** erkennt gleiche Gewerke in nahen Häusern (z. B. „3 × Sanitär in 2 Häusern im Umkreis von 3 km“). Ein Klick legt den Sammeltermin an. Eine Anfahrt statt drei.
- **Ticket-Eingang** mit Filtern und Suche. Pro Ticket: Status, Priorität, Zuständigkeit, Handwerker, Termin, Kosten, interne Notiz und Kommentare in drei Stufen (*intern*, *an Meldende*, *an alle im Haus*).
- **Öffentlich machen:** neutralen Titel formulieren, Fotos auswählen, fertig. Alle Mieter des Hauses werden informiert.
- **Häuser per Adressliste importieren** (CSV, Excel kopieren & einfügen oder einfach Adressen untereinander). Koordinaten und 3D-Umgebung kommen automatisch aus OpenStreetMap.
- **Wohnungen generieren** („4 Etagen × 2“) und **Einladungsbriefe mit QR-Code** drucken. Der Mieter scannt, legt ein Passwort fest und ist mit seiner Wohnung verknüpft.
- **Auszug** mit einem Klick: Der Zugriff endet sofort, die Historie bleibt.
- **Team & Rollen** (Admin, Verwalter:in, Hausmeister:in), **Team-Einladung per E-Mail**, **Protokoll** und **DSGVO-Export**.
- **Firmen-Login (SSO)** mit Microsoft 365, Google Workspace, Keycloak & Co., pro Verwaltung einstellbar ([docs/IDENTITAET.md](docs/IDENTITAET.md)).
- **E-Mail-Benachrichtigungen** und **Passwort vergessen**.

### Für Sie als Betreiber:in (mehrere Verwaltungen)
- **Betreiber-Konsole:** Hausverwaltungen per Link einladen, Testphase verlängern, aktivieren, sperren, löschen. Sie sehen **nur Kennzahlen**, keine Tickets oder Mieter.
- Jede Verwaltung ist ein eigener, in der Datenbank abgeschotteter Mandant. Wer in mehreren Verwaltungen arbeitet, wechselt per Auswahlliste.

<img src="docs/screenshots/betreiber-konsole.webp" alt="Betreiber-Konsole mit zwei Verwaltungen">

<p>
  <img src="docs/screenshots/ticket-verwaltung.webp" width="49%" alt="Ticket-Detail der Verwaltung">
  <img src="docs/screenshots/einladungsbrief.webp" width="49%" alt="Einladungsbrief mit QR-Code">
</p>
<p>
  <img src="docs/screenshots/zwilling.webp" width="64%" alt="Digitaler Zwilling mit Ticket-Pins">
  <img src="docs/screenshots/mieter-oeffentliches-ticket.webp" width="30%" alt="Öffentliches Ticket aus Mietersicht">
</p>

## 🔒 Sicherheit in einem Satz

Die **Datenbank selbst** (PostgreSQL Row-Level-Security) verhindert, dass Daten zwischen Verwaltungen, Häusern oder Mietern vermischt werden. Mieter können die Ticket-Tabellen nicht einmal lesen, sondern nur maskierte Sichten. 107 automatische Tests prüfen das bei jedem Push in der CI, auch Plattform, SSO und Termine. Details: **[docs/SICHERHEIT.md](docs/SICHERHEIT.md)**.

---

## Ausprobieren per Doppelklick (ohne Terminal)

Einzige Voraussetzung ist **[Docker Desktop](https://www.docker.com/products/docker-desktop/)** (einmal installieren und starten).

| System | Datei im Repo doppelklicken |
|---|---|
| Windows | **`Hauslotse starten (Windows).bat`** |
| macOS | **`Hauslotse starten (Mac).command`** (beim ersten Mal freigeben, siehe unten) |
| Linux | `./"Hauslotse starten (Mac).command"` im Terminal |

**macOS meldet beim ersten Mal „nicht geöffnet“?** Das passiert bei Dateien aus dem Internet (z. B. ZIP-Download), weil das Skript nicht bei Apple registriert ist. Einmalig freigeben:

1. Im Hinweis auf **Fertig** klicken (nicht in den Papierkorb legen).
2. **Systemeinstellungen → Datenschutz & Sicherheit** öffnen und ganz nach unten scrollen.
3. Bei „Hauslotse starten (Mac).command wurde blockiert …“ auf **Dennoch öffnen** klicken und mit Passwort oder Touch ID bestätigen.
4. Die Datei erneut doppelklicken und im nächsten Hinweis **Öffnen** wählen. Ab dann startet sie ohne Rückfrage.

Wer das Repository mit GitHub Desktop klont statt als ZIP lädt, bekommt den Hinweis gar nicht.

Das Skript startet Docker Desktop bei Bedarf, baut Hauslotse, legt Datenbank und Demo-Daten an und öffnet **http://localhost:8088** im Browser. Beim allerersten Mal dauert das einige Minuten, danach Sekunden. Alle E-Mails und SMS landen im Test-Postfach unter **http://localhost:8025**, nichts geht nach draußen. Demo-Konten stehen in der Tabelle unten, das Passwort ist `Demo-Passwort-2026`.

Zum Beenden im Fenster des Skripts eine Taste bzw. Enter drücken. Die Daten bleiben erhalten. Wer frische Demo-Daten möchte, löscht in Docker Desktop unter *Volumes* die Einträge `hauslotse-lokal_*` und startet neu.

## Schnellstart für Entwicklung (lokal)

Voraussetzungen: Node.js 22, pnpm 10 und PostgreSQL 16 auf `localhost:5432` mit Superuser `postgres`.

```bash
pnpm install
```

```bash
createdb -h localhost -U postgres hl_dev
```

```bash
pnpm db:migrate
```

```bash
pnpm db:seed
```

```bash
pnpm dev
```

Danach **http://localhost:5173** öffnen (bzw. **http://localhost:8088** beim Start per Doppelklick). Für alle Demo-Konten gilt das Passwort `Demo-Passwort-2026`:

| Rolle | E-Mail |
|---|---|
| Admin **und Betreiber:in** (Betreiber-Konsole) | `admin@demo.hauslotse.de` |
| Admin einer zweiten Verwaltung (Testphase) | `chef@elbblick.demo.hauslotse.de` |
| Verwalterin | `verwaltung@demo.hauslotse.de` |
| Hausmeister | `hausmeister@demo.hauslotse.de` |
| Mieterin (Haus Hauptstraße, WE 04) | `mieterin@demo.hauslotse.de` |

Der Seed gibt außerdem einen **Einladungscode** aus. Damit lässt sich die Registrierung als neue Mieterin durchspielen. Am besten zwei Browserfenster nebeneinander öffnen, eines als Verwaltung, eines als Mieterin.

Tests (benötigen einen Postgres-Superuser, legen die Datenbank `hl_test` an):

```bash
pnpm test
```

## Betrieb auf einem Server

So läuft es bei Kund:innen:

- ein kleiner Server in Deutschland (Hetzner CX22, ca. 5 €/Monat)
- Caddy holt das HTTPS-Zertifikat automatisch
- die CI liefert fertige Container-Images
- die Datenbank wird täglich gesichert
- E-Mails gehen über einen EU-Anbieter

**Schritt für Schritt, inklusive Test-Server mit abgefangenen E-Mails: [docs/BETRIEB.md](docs/BETRIEB.md).**

Kurzform:

```bash
cp .env.example .env
```

In `.env` setzen Sie die Domain, die Passwörter, `APP_SECRET` und den SMTP-Zugang. Danach starten:

```bash
docker compose --profile staging up -d
```

Ohne `--profile staging` gehen die Mails an echte Empfänger, statt im Test-Postfach unter `/mailpit/` zu landen.

Beim ersten Aufruf führt das Portal durch die **Ersteinrichtung**. Wer sie durchführt, wird Betreiber:in. Alternativ lassen sich Demo-Daten laden:

```bash
docker compose exec app node --import tsx src/seed.ts
```

Vor dem Echtbetrieb arbeiten Sie die Checklisten in [docs/BETRIEB.md](docs/BETRIEB.md#10-checkliste-vor-dem-ersten-echten-kunden) und [docs/SICHERHEIT.md](docs/SICHERHEIT.md#4-betrieb--checkliste-vor-dem-echtbetrieb) ab.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `apps/api` | Fastify-API, Migrationen (Schema, RLS, Rollen), Dienste (Bilder, OSM, Synergie), Tests |
| `apps/web` | React-PWA: Mieter-App und Verwaltungs-Cockpit |
| `packages/shared` | gemeinsame Typen, Validierung, Kategorien und Status |
| `packages/twin` | digitaler Zwilling (three.js), entstanden aus dem Artefakt „Haus Hauptstraße“ |

Mehr dazu in **[docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md)**. Als klickbares Blockschaltbild mit Schichten, Abläufen und den geplanten Outlook-/Kalender-Integrationen: **[docs/architektur.html](docs/architektur.html)** (im Browser öffnen).

## Lizenzhinweise

Kartendaten und Gebäudeumrisse © [OpenStreetMap](https://www.openstreetmap.org/copyright)-Mitwirkende (ODbL). Der Hinweis wird im Zwilling angezeigt.
