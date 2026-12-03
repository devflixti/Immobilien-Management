# Sicherheit & Datenschutz

**Grundsatz:** Keine Information darf zwischen Verwaltungen, Häusern oder Mietern „durchrutschen“. Deshalb verlassen wir uns nicht nur auf korrekten Anwendungscode. Die Datenbank selbst verweigert alles, was eine Rolle nicht sehen darf.

## 1. Wer darf was sehen?

| Daten | Admin | Verwalter:in | Hausmeister:in | Mieter:in |
|---|---|---|---|---|
| Häuser, Wohnungen der eigenen Verwaltung | ✅ | ✅ | ✅ (lesen) | nur eigenes Haus (ohne interne Notizen) |
| Tickets | alle der Verwaltung | alle | alle | **eigene** + von der Verwaltung **veröffentlichte** des eigenen Hauses |
| Melder:in eines Tickets | ✅ | ✅ | ✅ | nur bei eigenen Tickets („Sie“) |
| Kommentare | alle | alle | alle | „an Meldende“ (nur eigene Tickets) + „an alle“ |
| Fotos | alle | alle | alle | eigene Tickets + von der Verwaltung freigegebene Fotos öffentlicher Tickets |
| Pinnwand | alle | alle | alle | nur Beiträge für das eigene Haus |
| Andere Mieter:innen | ✅ | ✅ | ✅ | ❌ nie (auch nicht über „Betrifft mich auch“) |
| Team, Rollen, Protokoll | ✅ | Team lesen | Team lesen | ❌ |

## 2. Wie wird das technisch garantiert?

### Datenbank-Rollen und Row-Level-Security (PostgreSQL)
- Die Anwendung verbindet sich als `hl_app`. Diese Rolle hat **keine eigenen Rechte** (`NOINHERIT`) und darf nur `SET ROLE` ausführen.
- Jede Anfrage läuft in einer eigenen Transaktion mit
  `SET LOCAL ROLE hl_anon | hl_tenant | hl_staff` sowie `app.user_id`, `app.org_id` und `app.role`.
  Ohne diesen Kontext liefert die Datenbank nichts („fail-closed“).
- **Policies auf allen Tabellen** filtern nach Organisation und für Mieter zusätzlich nach ihren aktiven Mietverhältnissen.
- **Mieter haben keinerlei SELECT-Recht auf die Ticket-Tabellen.** Sie lesen ausschließlich über die Views `tenant_tickets`, `tenant_ticket_comments`, `tenant_ticket_attachments` und `tenant_ticket_events` (`security_barrier`). Diese Views
  - zeigen bei fremden öffentlichen Tickets nur den von der Verwaltung formulierten **öffentlichen Titel/Text**,
  - enthalten keine Melder-, Zuständigkeits-, Kosten- oder internen Felder,
  - zeigen bei Kommentaren nur den Namen von Mitarbeiter:innen (Ansprechperson). Andere Mieter:innen erscheinen immer nur als „Nachbar:in“, man selbst als „Sie“.
- **Spaltenrechte**: Passwort-Hashes, Sitzungen und Einladungs-Hashes sind für keine Laufzeitrolle lesbar. Zugriff gibt es nur über eng definierte `SECURITY DEFINER`-Funktionen im Schema `auth`.
- **Fremdschlüssel inklusive `org_id`** (`(id, org_id)`): Ein Ticket kann gar nicht auf das Haus einer anderen Verwaltung zeigen.
- Mehrere Verwaltungen auf einer Instanz sind vollständig getrennt. Ein Nutzer mit Konten bei zwei Verwaltungen arbeitet immer nur im Kontext **einer** Verwaltung.

### Konten & Sitzungen
- Passwörter: **Argon2id** (OWASP-Parameter), mindestens 10 Zeichen mit Buchstaben und Ziffer oder Sonderzeichen.
- Login: gleiche Fehlermeldung für unbekannte E-Mail und falsches Passwort, Gegenprüfung mit Dummy-Hash (kein Timing-Leck), Sperre nach 10 Fehlversuchen für 15 Minuten, Rate-Limit pro IP.
- Sitzungen liegen serverseitig in der Datenbank (nur der SHA-256-Hash des Tokens) und werden als `httpOnly`-, `SameSite=Lax`- und in Produktion `Secure`-Cookie übertragen. Sie haben eine absolute Laufzeit (30 Tage) und einen Leerlauf-Timeout (14 Tage) und lassen sich sofort widerrufen, etwa beim Sperren eines Nutzers oder bei einer Passwortänderung.
- **CSRF**: Jede ändernde Anfrage braucht den Header `x-csrf-token` (Double-Submit, an die Sitzung gebunden).
- **Einladungen**: 12 Zeichen aus einem eindeutigen Alphabet (≈ 60 Bit), nur als Hash gespeichert, einmalig verwendbar, ablaufend und widerrufbar. Die Zuordnung zur Wohnung legt die Verwaltung fest, nicht der Mieter.
- **Auszug**: Mit dem Enddatum endet der Zugriff auf die Wohnung und ihre Tickets automatisch (Policies prüfen `end_date`).

### Fotos & Dateien
- Upload nur als Bild (max. 15 MB, max. 20 pro Ticket). Jedes Bild wird mit `sharp` **neu kodiert** (WebP). **EXIF-, GPS- und Kameradaten werden entfernt.**
- Dateinamen und Pfade erzeugt ausschließlich der Server (`org/<org>/tickets/<ticket>/<uuid>.webp`). Ausgeliefert wird nur nach einer Berechtigungsprüfung über dieselben RLS-Policies, nie als öffentliche URL.

### Web-Sicherheit
- Strikte **Content-Security-Policy** (`script-src 'self'`), `frame-ancestors 'self'`, HSTS (über Caddy), `nosniff` und `Referrer-Policy` (Helmet).
- Keine externen Skripte, Schriften oder Tracker. Der Service Worker cacht **nie** API-Antworten.
- Alle Eingaben werden serverseitig mit zod validiert. SQL läuft ausschließlich parametrisiert (postgres.js Tagged Templates).
- Globales Rate-Limit sowie strengere Limits für Login, Einladungen und Mitarbeiter-Anlage.

### Nachvollziehbarkeit
- **Audit-Log** für sicherheitsrelevante Aktionen: Anmeldungen, Fehlversuche, Passwortänderungen, Einladungen, Auszüge, Rollenwechsel, Löschungen, Veröffentlichungen.
- **DSGVO**: Jede:r Nutzer:in kann die eigenen Daten als JSON exportieren (Art. 15/20).

## 3. Automatische Tests

`pnpm test` startet 28 Sicherheitstests gegen eine echte PostgreSQL-Datenbank, unter anderem:

- Mieter A sieht weder Tickets noch Fotos noch Kommentare von Mieter B, auch nicht bei direktem Zugriff per ID.
- Ein öffentliches Ticket zeigt Nachbarn **nicht**, wer es gemeldet hat, nur den öffentlichen Text.
- Interne Kommentare und Kommentare an den Melder sind für Nachbarn unsichtbar.
- Hochgeladene Fotos enthalten keine EXIF-Daten mehr.
- Verwaltung A sieht nichts von Verwaltung B, auch nicht mit geratenen IDs.
- Auch mit direktem Datenbankzugriff als Mieterrolle sind die Ticket-Tabellen gesperrt.
- CSRF-Schutz, Einmal-Einladungen, identische Login-Fehlermeldungen, Auszug, Sperrung und einmalige Ersteinrichtung.

## 4. Betrieb – Checkliste vor dem Echtbetrieb

- [ ] Server in Deutschland/EU (z. B. Hetzner), Festplattenverschlüsselung, SSH nur mit Schlüssel
- [ ] Starke Passwörter in `.env` (`openssl rand -base64 32`); `.env` nie committen
- [ ] Domain mit HTTPS (Caddy erledigt das automatisch)
- [ ] Backups: Volume `backups` regelmäßig **außerhalb** des Servers sichern und die Wiederherstellung testen
- [ ] Datenschutzerklärung, AVV mit dem Hoster, Verzeichnis der Verarbeitungstätigkeiten
- [ ] `OSM_USER_AGENT` mit Kontaktadresse setzen (Nutzungsrichtlinie von Nominatim/Overpass)
- [ ] Updates: `docker compose pull && docker compose up -d --build` mindestens monatlich

## 5. Sicherheitslücke gefunden?

Bitte nicht öffentlich melden, sondern direkt an die Betreiber:innen der Instanz.
