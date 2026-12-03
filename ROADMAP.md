# Hauslotse – Fahrplan

> Lebendes Dokument. Ganz oben steht immer, **wo wir gerade sind** und **was als Nächstes kommt**.
> Legende: ✅ fertig · 🚧 in Arbeit · ⏭️ als Nächstes · 💡 Idee/Backlog

---

## 📍 Stand heute (Dezember 2026)

**v0.2 – „betreibbar als Plattform“:** Mehrere Hausverwaltungen laufen sauber getrennt auf einer Instanz.
- Sie als Betreiber:in laden neue Verwaltungen per Link ein (Testphase, Sperren, Löschen) und sehen in der **Betreiber-Konsole** nur Kennzahlen.
- Verwaltungen laden ihr Team per E-Mail ein oder nutzen ihr **Firmenkonto per SSO** (Microsoft, Google, Keycloak … – jeder OIDC-Anbieter).
- Passwort-vergessen, E-Mail-Benachrichtigungen (Postausgang mit Wiederholung), CI/CD mit Container-Images und eine Schritt-für-Schritt-Anleitung für den eigenen Server sind fertig.
- **Termine (Integrationen Stufe 1):** Kalender im Portal mit Export als .ics (iPhone, Outlook, Google), Terminanfrage per E-Mail oder SMS mit „Passt / Passt nicht“-Antwort, die direkt im System landet, Erinnerung vor dem Termin. Mieter:innen wählen selbst: E-Mail, SMS oder gar nicht.
- **107 automatische Tests** gegen eine echte Datenbank, inklusive vollständigem SSO-Ablauf und Termin-Trennung.
- **Härtung nach der Projektanalyse (Dezember 2026):** Bibliotheken ohne bekannte Lücken (die CI bricht jetzt bei schweren Lücken ab), Testphasen laufen automatisch ab, Ticket-Eingang mit echten Links und Kartenansicht fürs Handy, keine Einmal-Links im Server-Protokoll, keine Datenbank-Interna in Fehlermeldungen, Fehlermeldungen auf Deutsch.

Darauf baut v0.1 auf: Mieter melden Schäden mit Foto, die Verwaltung bearbeitet und veröffentlicht sie. Dazu kommen Pinnwand mit Sammelterminen, Synergie-Radar, digitaler Zwilling, Adress-Import und DSGVO-Export.

**Als Nächstes:** Test-Server aufsetzen (Anleitung: [docs/BETRIEB.md](docs/BETRIEB.md)), danach Pilot mit 1–2 echten Häusern. Technisch als Nächstes: Zwei-Faktor-Anmeldung und Passkeys, E2E-Tests, Objektspeicher, Rechtstexte.

---

## Phase 0 – Fundament ✅

- ✅ Monorepo (pnpm): `apps/api`, `apps/web`, `packages/shared`, `packages/twin`
- ✅ TypeScript strikt, gemeinsame Typen & Validierung (zod) für Server und Client
- ✅ PostgreSQL 16 mit Migrationen
- ✅ Docker-Image, `docker-compose.yml` mit Caddy (automatisches HTTPS) und täglichen Backups
- ✅ Demo-Daten (`pnpm db:seed`)

## Phase 1 – MVP ✅

### Sicherheit & Konten
- ✅ Row-Level-Security: Jede Abfrage läuft in einer Rolle (`hl_anon`/`hl_tenant`/`hl_staff`) mit Org- und Nutzerkontext. Fehler im Code können keine fremden Daten liefern.
- ✅ Mieter lesen Tickets nur über maskierende Views. Die Melder fremder Tickets sind technisch nicht abrufbar.
- ✅ Argon2id-Passwörter, serverseitige Sitzungen (httpOnly-Cookie, widerrufbar), CSRF-Schutz, Rate-Limits, Login-Sperre
- ✅ Einmal-Einladungscodes (nur Hash gespeichert, 30 Tage gültig) mit QR-Brief zum Drucken
- ✅ Rollen: Admin, Verwalter:in, Hausmeister:in, Mieter:in
- ✅ Auszug beenden: Zugriff endet sofort, Historie bleibt für die Verwaltung erhalten
- ✅ Protokoll (Audit-Log) und DSGVO-Datenexport für jede:n Nutzer:in

### Häuser & Wohnungen
- ✅ Häuser anlegen oder per Adressliste importieren (CSV, Excel-Copy-Paste, Freitext)
- ✅ Automatische Geokodierung + OSM-Umgebung im Hintergrund
- ✅ Wohnungen generieren („4 Etagen × 2“ → WE 01 … WE 08)

### Ticketing
- ✅ Melde-Assistent für Mieter (Handy): Ort (Wohnung oder Gemeinschaftsfläche) → Gewerk → Fotos & Details
- ✅ Kamera direkt aus dem Browser, Bilder werden vor dem Upload verkleinert
- ✅ Server entfernt EXIF/GPS-Daten und kodiert jedes Foto neu (WebP + Vorschaubild)
- ✅ Notfall-Hinweise (Wasser, Gas, Strom) mit Notdienst-Nummer
- ✅ Doppelmeldungen vermeiden: Beim Melden werden bekannte Schäden im Haus angezeigt
- ✅ Status-Workflow, Priorität, Zuständigkeit, Handwerker, Termin, Fälligkeit, Kosten, interne Notiz
- ✅ Drei Sichtbarkeiten für Kommentare: intern / an Meldende / an alle Mieter des Hauses
- ✅ **Öffentliche Tickets**: Die Verwaltung formuliert einen neutralen Titel, wählt Fotos aus, und alle Mieter des Hauses sehen „bekannt – wird bearbeitet“. Der Melder bleibt anonym.
- ✅ „Betrifft mich auch“: Mieter zeigen Betroffenheit an, ohne ein Doppelticket anzulegen
- ✅ Verlauf/Timeline pro Ticket, In-App-Benachrichtigungen

### Pinnwand & Synergien
- ✅ Beiträge für ein, mehrere oder alle Häuser: Info, Termin, Warnung, **Sammeltermin**
- ✅ Sammeltermin: „Firma X kommt am … – habt ihr auch Schäden?“ mit Countdown. Mieter melden direkt dazu, die Verwaltung exportiert die Liste als CSV für den Handwerker.
- ✅ **Synergie-Radar** im Cockpit: findet offene Tickets desselben Gewerks in nahen Häusern (1/3/10 km) und legt mit einem Klick einen Sammeltermin an

### Digitaler Zwilling
- ✅ 3D-Modell je Haus aus OpenStreetMap: eigenes Gebäude, Nachbarhäuser, Straßen, Grünflächen, Bäume
- ✅ Sonnenstand für jedes Datum und jede Uhrzeit, Schatten, Sonnenbahn-Diagramm, Schlüsseltage (Tag-und-Nacht-Gleichen, Sonnenwenden)
- ✅ Tickets als Pins am Haus, betroffene Etagen eingefärbt
- ✅ Auch für Mieter (nur eigenes Haus, nur erlaubte Tickets)

### Oberfläche
- ✅ Mieter-PWA (installierbar, mobil zuerst) und Verwaltungs-Cockpit (Desktop)
- ✅ Keine externen Schriften oder Tracker (DSGVO), strenge Content-Security-Policy

---

## Phase 2 – Plattform & Pilot-reif 🚧 (Ziel: echter Betrieb mit 1–2 Häusern)

| # | Aufgabe | Warum | Aufwand |
|---|---------|-------|---------|
| 2.1 | ✅ **E-Mail-Versand**: transaktionaler Postausgang (Wiederholung, Backoff, Inhalte nach Versand gelöscht), Benachrichtigungen mit Opt-out | Ohne Mails wird das Portal vergessen | M |
| 2.2 | ✅ **Passwort vergessen** (Einmal-Link, 60 min) und **Team-Einladung per E-Mail** | Support-Aufwand ↓ | S |
| 2.3 | ✅ **CI/CD** (GitHub Actions): Typecheck, Tests gegen Postgres, Build, Image nach GHCR (`:staging`/`:latest`/`:sha-…`) | Qualität bei jedem Push, reproduzierbare Auslieferung | S |
| 2.4 | ✅ **Mehrmandanten-Betrieb**: Betreiber-Konsole, Onboarding per Link, Testphase/Sperren/Löschen, Verwaltungs-Wechsler | Mehrere Kunden auf einer Instanz | L |
| 2.5 | ✅ **SSO per OpenID Connect** pro Verwaltung (Entra, Google, Keycloak, Zitadel, Okta …) | Firmen-Login, MFA-Regeln der Kundin gelten | M |
| 2.6 | ✅ **Staging-Betrieb**: cloud-init für Hetzner, Mailpit-Testpostfach, Betriebshandbuch | Infrastruktur verstehen, bevor Kunden kommen | S |
| 2.7 | ⏭️ **Test-Server live schalten** (Hetzner CX22 + Domain) – braucht Ihren Hetzner-Account | Erste echte URL | S |
| 2.8 | ⏭️ **Zwei-Faktor (TOTP)** für Mitarbeiter-Konten, Pflicht-Option pro Verwaltung | Mitarbeiter-Konten sehen viele Mieterdaten | M |
| 2.9 | ⏭️ **E2E-Tests** (Playwright) in der CI | Kernabläufe abgesichert | M |
| 2.10 | ⏭️ Rechtstexte: Datenschutzerklärung, AVV-Vorlage, Impressum im Portal | Pflicht vor Echtbetrieb | S |
| 2.11 | Offsite-Backup (restic → Storage Box) + Restore-Skript | Backups sind nur so gut wie der Restore | S |
| 2.12 | Monitoring (Uptime Kuma, GlitchTip) | Betriebssicherheit | S |
| 2.13 | Passkeys (WebAuthn) für alle | Passwortlos, phishing-sicher | M |
| 2.14 | Web-Push-Benachrichtigungen (PWA) | Mieter erfahren sofort vom Termin | M |
| 2.15 | Hausmeister:innen nur für zugewiesene Häuser | Größere Verwaltungen | S |
| 2.16 | Objektspeicher (S3-kompatibel, z. B. Hetzner) statt lokaler Platte | Skalierung, Backups | S |
| 2.17 | Interne Anhänge (Angebote, Rechnungen als PDF), Antwortbausteine | Alles an einem Ort, schneller antworten | S |
| 2.18 | Eigene Nominatim/Overpass-Instanz oder Kontingent-Puffer | OSM-Nutzungsregeln bei vielen Häusern | M |

### Aus der Projektanalyse (Dezember 2026) – noch offen

Sofort-Punkte der Analyse sind erledigt (siehe „Stand heute“). Offen, nach Priorität:

**Vor dem ersten echten Kunden**

| Aufgabe | Warum | Aufwand |
|---|---|---|
| Zwei-Faktor-Anmeldung (→ 2.8) | Mitarbeiter-Konten sehen viele persönliche Daten | M |
| Klick-Tests der Kernabläufe (→ 2.9): melden, bearbeiten, Termin, Einladung | Bisher prüft kein Test die Oberfläche | M |
| ESLint (inkl. React-Hooks- und Barrierefreiheits-Regeln) in der CI | Fehler früh finden, einheitlicher Code | S |
| Code-Splitting: Mieter laden das Verwaltungs-Cockpit nicht mit (heute 174 kB gzip beim ersten Aufruf) | Schnellerer Start auf dem Handy | S |
| Ticket-Eingang mit „weitere laden“ statt fester Grenze von 200 | Große Verwaltungen sehen sonst nicht alle Tickets | S |
| Server vorab nach JavaScript übersetzen statt `tsx` zur Laufzeit; Source-Maps nicht öffentlich ausliefern | Schnellerer Start, weniger Speicher, kein Quelltext im Browser | S |
| Rechtstexte (→ 2.10) und Offsite-Backup mit getesteter Wiederherstellung (→ 2.11) | Pflicht vor Echtbetrieb | S |
| Automatische Update-Vorschläge für Abhängigkeiten (Dependabot/Renovate, wöchentlich) | Lücken werden behoben, bevor die CI rot wird | S |

**Damit sich das Produkt durchsetzt**

| Aufgabe | Warum |
|---|---|
| Mehrsprachigkeit für Mieter:innen (DE/EN/TR/AR/RU/PL/UK …) | Viele Mieter:innen sprechen nicht gut Deutsch |
| Push-Benachrichtigungen (→ 2.14) | Ohne sie wird die App vergessen |
| Mieter-Massenimport (Wohnung, Name, E-Mail → Einladungen per Mail) und Anbindung an Verwaltungssoftware (Domus, Haufe PowerHaus, Karthago, immoware24) | Größter Stolperstein beim Einstieg großer Verwaltungen |
| Postfach als Ticket-Eingang (→ Integrationen Stufe 2) | Verwaltungen arbeiten in Outlook |
| Abrechnung für Kund:innen (→ Phase 4) | Testphasen laufen jetzt ab – danach braucht es einen Bezahlweg |
| Barrierefreiheit vollständig prüfen lassen (Tastatur, Screenreader, Kontraste) | Qualität und rechtliche Anforderungen |
| Pilot mit 1–2 echten Häusern | Zeigt, was Verwalter und Mieter wirklich vermissen |

## Integrationen – Postfach & Kalender 💡 (größter Hebel)

Hauslotse dorthin bringen, wo Verwaltungen ohnehin arbeiten. Entwürfe, Begründung und Sicherheitsregeln: **[docs/architektur.html](docs/architektur.html)** (Abschnitt „Outlook, Kalender & Co.“).

| Stufe | Bausteine | Größenordnung |
|---|---|---|
| **1 · Termine** ✅ | Wochenkalender für die Verwaltung (pro Haus filterbar, Termin am Ticket planen) · „Meine Termine“ im Mieterportal, Export mit einem Klick als .ics · Terminanfrage per E-Mail/SMS, Antwort per Link oder im Portal → landet automatisch am Termin und im Ticketverlauf · Änderungen und Absagen aktualisieren den Kalendereintrag · Erinnerung 24 h vorher · Kanalwahl E-Mail / SMS / keine · SMS pro Verwaltung zuschaltbar, mit Verbrauchsanzeige | fertig |
| 1b · später, bei Bedarf | Kalender-Abo (ICS-Feed) für Mitarbeiter:innen · Handwerker-Auftrag per Link (vorerst telefonisch, Termin pflegt die Verwaltung) · Terminvorschläge (Mieter:in wählt aus 2–3 Slots) | je ca. 1 Woche |
| **2 · Postfach wird Eingang** | schaden@verwaltung.de → Ticket (Absender-Erkennung, unbekannte Absender in „Zu prüfen“) · Antworten per Mail landen als Kommentar · Notfälle als Karte im Teams-Kanal | 3–4 Wochen |
| **3 · Hauslotse in Outlook** | Outlook-Add-in (Seitenleiste: Absender erkennen, Ticket anlegen, Mail/Anhang anhängen) · Terminfindung mit Mieter:innen · Zwei-Wege-Abgleich mit Microsoft 365 / Google (nur delegierte Rechte) | 4–6 Wochen |

Die Zeitangaben sind grobe Schätzungen. SMS kosten ca. 7,5–8 ct pro Nachricht (Details: [docs/BETRIEB.md](docs/BETRIEB.md), Abschnitt SMS).

## Phase 3 – „Aha“-Features 💡 (Unterschied zur Konkurrenz)

- 💡 **Handwerker-Portal per Magic-Link**: Der Handwerker sieht nur seine Aufträge mit Fotos, Zugangshinweisen und Erreichbarkeit und meldet „erledigt“ mit Foto zurück. Er braucht keinen Account.
- 💡 **Wartungsplaner**: wiederkehrende Pflichten pro Haus (Rauchmelder, Heizungswartung, Legionellenprüfung, Spielplatz, Dachrinne), die automatisch Tickets und Aushänge erzeugen
- 💡 **Sammeltermin-Optimierer**: schlägt Tag und Reihenfolge der Häuser vor (Routenplanung) und berechnet die gesparten Anfahrten
- 💡 **Kosten-Cockpit**: Kosten pro Haus, Gewerk und Wohnung; Auswertung der Einsparung durch Sammeltermine
- 💡 **Besonnung pro Wohnung**: Sonnenstunden je Fassade und Etage aus dem Zwilling (Vermietung, Exposé, Photovoltaik-Potenzial)
- 💡 **Genauere 3D-Gebäude** (LoD2-Daten der Länder) und Wohnungslage im Modell
- 💡 **KI-Triage**: Gewerk, Dringlichkeit und Rückfragen automatisch aus Foto und Text vorschlagen; Übersetzung für Mieter mit anderer Muttersprache
- 💡 **Dokumente je Haus/Mieter**: Hausordnung, Nebenkostenabrechnung, Protokolle (Mieter sehen nur Freigegebenes)
- 💡 **Umfragen & Abstimmungen** („Neue Fahrradständer – welcher Standort?“)
- 💡 **Zählerstände per Foto** zum Stichtag
- 💡 **Mehrsprachigkeit** (DE/EN/TR/AR/UK/PL …) für Mieter
- 💡 **Barrierefreiheit** nach WCAG 2.2 AA, vollständig geprüft

## Phase 4 – Produkt & Vertrieb 💡

- 💡 Selbst-Registrierung für Verwaltungen (heute: Einladung durch Betreiber:in)
- 💡 Abrechnung (Abo pro Wohneinheit) mit Stripe/GoCardless, Rechnungen; Testphase ist schon da
- 💡 SCIM-Provisioning aus Entra/Google
- 💡 White-Label: Logo, Farben und eigene Domain je Verwaltung
- 💡 Schnittstellen zu Verwaltungssoftware (z. B. Domus, Karthago, immoware24, Haufe) für den Stammdaten-Import
- 💡 Native Apps (Capacitor) für App-Store-Präsenz
- 💡 Sicherheits-Audit/Pentest durch Dritte, Datenschutz-Folgenabschätzung

---

## Entscheidungen (Architecture Decision Log)

| Datum | Entscheidung | Begründung |
|-------|-------------|------------|
| 2026-12 | Mandantentrennung per Postgres-RLS statt nur im Code | Ein vergessenes `WHERE` darf nie zu Datenlecks führen |
| 2026-12 | Mieter lesen über maskierende Views, keine direkte Tabelle | Anonymität der Melder ist eine Datenbank-Garantie |
| 2026-12 | Einladungscodes statt offener Registrierung | Die Zuordnung Mieter ↔ Wohnung ist eindeutig und durch die Verwaltung bestätigt |
| 2026-12 | Ein Container (API liefert die Web-App aus) + Postgres + Caddy | Einfach zu betreiben, günstig (ein kleiner Server reicht für Hunderte Häuser) |
| 2026-12 | Keine externen Schriften/CDNs, Fotos ohne EXIF | DSGVO und Privatsphäre der Mieter |
| 2026-12 | Zwilling als eigenes Paket (`packages/twin`) aus dem bestehenden Artefakt | Wiederverwendbar (z. B. Exposé, Website) |
| 2026-12 | Eigene Konten + OIDC pro Verwaltung statt SaaS-Identity (Auth0/Clerk) | Mieterdaten bleiben in DE, keine Kosten pro Person, Kund:innen bringen ihren Anbieter mit; Keycloak/Zitadel als Vermittler später möglich ([IDENTITAET.md](docs/IDENTITAET.md)) |
| 2026-12 | Betreiber:innen sehen nur Kennzahlen, keine Inhalte der Verwaltungen | Auftragsverarbeitung: so wenig Zugriff wie möglich; Rechte nur per Server-CLI |
| 2026-12 | Transaktionaler Postausgang in Postgres (eigene DB-Rolle) statt Queue-Dienst | Mail entsteht in derselben Transaktion wie die Aktion – keine verlorenen oder doppelten Mails, keine weitere Infrastruktur |
| 2026-12 | Kein Databricks/Data-Lake, kein Kubernetes | Datenmengen einer Hausverwaltung passen in Postgres; ein Server reicht für Hunderte Häuser |
| 2026-12 | Testphasen-Ablauf als Sperre mit Grund (`trial_expired`), ausgelöst vom Hintergrund-Worker | Alle Regeln für gesperrte Verwaltungen (Login, Mails, SMS, Einladungen) greifen ohne doppelte Logik; Verlängern öffnet den Zugang wieder |
| 2026-12 | Hetzner (DE) + GHCR-Images + docker compose | Günstig, DSGVO-freundlich, verständlich; Umzug auf Managed-Postgres später ohne Code-Änderung |
