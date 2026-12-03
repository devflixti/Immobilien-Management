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
| SSO-Konfiguration | ✅ (Secret nie lesbar) | ❌ | ❌ | ❌ |

**Betreiber:innen** (Plattform-Ebene) sehen über die Betreiber-Konsole nur Kennzahlen jeder Verwaltung: Name, Status, Admins, Anzahl der Häuser, Wohnungen und Tickets sowie die letzte Aktivität. Tickets, Mieter:innen, Fotos und Kommentare sehen sie nicht, und sie können nicht in fremde Verwaltungen wechseln. Betreiber-Rechte werden nur per Server-Befehl vergeben (`cli.ts operator add`).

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
- **Einmal-Links** für Passwort-Reset (60 min), Team-Einladung (7 Tage) und Onboarding neuer Verwaltungen (14 Tage):
  - 256 Bit Zufall, in der Datenbank nur als SHA-256-Hash mit Zweck-Präfix gespeichert.
  - Einmalig nutzbar, widerrufbar. Team-Einladungen sind an die eingeladene E-Mail gebunden.
  - „Passwort vergessen“ antwortet immer gleich, ob es das Konto gibt oder nicht, und ist pro Konto und IP begrenzt.
  - Nach einem Reset enden alle Sitzungen.
- **Gesperrte Verwaltung**: Alle Sitzungen enden sofort; Login, SSO und Benachrichtigungs-Mails sind blockiert.
- **Letzte:r Admin** kann weder entfernt noch herabgestuft werden; das garantiert ein Datenbank-Trigger.
- **SSO (OIDC)**: Code-Flow mit PKCE, state und nonce. Das Client-Secret ist mit AES-256-GCM verschlüsselt. Ein Firmenkonto wird nur über eine bestätigte E-Mail mit freigegebener Domain verknüpft. Details: [IDENTITAET.md](IDENTITAET.md).

### E-Mails
- Mails werden in **derselben Transaktion** wie die auslösende Aktion in einen Postausgang geschrieben und von einem Worker mit eigener Datenbankrolle (`hl_worker`) versendet. Diese Rolle sieht ausschließlich den Postausgang, keine Fachdaten.
- Nach dem Versand werden Mail-Inhalte (Links, Namen) gelöscht; übrig bleiben nur Empfänger, Vorlage und Zeitpunkt.
- Benachrichtigungs-Mails nennen nur den Titel, nie Melder:innen oder interne Inhalte. Jede:r kann sie im Profil abschalten.

### Termine
- Mieter:innen lesen Termine nur über eine eigene Sicht: **ihre eigenen** Termine, ohne andere Teilnehmende, ohne interne Notizen und mit Ticket-Bezug nur, wenn sie das Ticket ohnehin sehen dürfen. Termine anderer Verwaltungen sind per RLS unsichtbar.
- **Antwortlinks** in Mail und SMS: 24 zufällige Bytes, nur als SHA-256-Hash gespeichert, gültig für genau **einen Termin und eine Person**, Ablauf mit dem Termin. Der Link zeigt nur Datum, Titel und Adresse.
- Ein **Aufruf des Links ändert nichts**: Mail-Scanner öffnen Links automatisch. Zu- oder Absage erfordert einen Klick auf der Seite (POST).
- Die Antwort wird mit Herkunft (Portal oder Link) gespeichert und erscheint im Ticketverlauf. Absagen nach Terminbeginn oder für abgesagte Termine werden abgelehnt.

### SMS
- Handynummern sind nur für die Person selbst sichtbar. Die Verwaltung sieht nur den gewählten Kanal (E-Mail/SMS/keine), **nie die Nummer**.
- Eine Nummer gilt erst nach Bestätigung mit einem 6-stelligen Code (Hash, 10 min gültig, max. 5 Versuche).
- **Schutz vor Kostenmissbrauch** (SMS-Pumping): max. 3 Codes pro Person und Stunde, max. 30 pro Verwaltung und Tag, nur erlaubte Ländervorwahlen (Standard DE/AT/CH), SMS nur, wenn die Verwaltung sie freigeschaltet hat.
- Wie bei E-Mails wird der SMS-Text nach dem Versand aus dem Postausgang gelöscht.

### Fotos & Dateien
- Upload nur als Bild (max. 15 MB, max. 20 pro Ticket). Jedes Bild wird mit `sharp` **neu kodiert** (WebP). **EXIF-, GPS- und Kameradaten werden entfernt.**
- Dateinamen und Pfade erzeugt ausschließlich der Server (`org/<org>/tickets/<ticket>/<uuid>.webp`). Ausgeliefert wird nur nach einer Berechtigungsprüfung über dieselben RLS-Policies, nie als öffentliche URL.

### Web-Sicherheit
- Strikte **Content-Security-Policy** (`script-src 'self'`), `frame-ancestors 'self'`, HSTS (über Caddy), `nosniff` und `Referrer-Policy` (Helmet).
- Keine externen Skripte, Schriften oder Tracker. Der Service Worker cacht **nie** API-Antworten.
- Alle Eingaben werden serverseitig mit zod validiert. SQL läuft ausschließlich parametrisiert (postgres.js Tagged Templates).
- Globales Rate-Limit sowie strengere Limits für Login, Einladungen und Mitarbeiter-Anlage.
- Fehlermeldungen verraten keine Interna: Regeln der Datenbank erscheinen als verständliche Meldung, unbekannte Fälle neutral.
- **Keine Geheimnisse im Server-Protokoll**: Einmal-Links (Passwort, Einladungen, Terminantwort), Einladungscodes und Anmeldecodes des Firmen-Logins werden vor dem Schreiben unkenntlich gemacht (`[entfernt]`).
- **Abhängigkeiten**: Die CI bricht ab, sobald eine Laufzeit-Bibliothek eine bekannte schwere Lücke (high/critical) hat. Es entsteht dann kein neues Image.

### Nachvollziehbarkeit
- **Audit-Log** für sicherheitsrelevante Aktionen: Anmeldungen, Fehlversuche, Passwortänderungen, Einladungen, Auszüge, Rollenwechsel, Löschungen, Veröffentlichungen.
- **DSGVO**: Jede:r Nutzer:in kann die eigenen Daten als JSON exportieren (Art. 15/20).

## 3. Automatische Tests

`pnpm test` startet 107 Tests gegen eine echte PostgreSQL-Datenbank. Die CI führt sie bei jedem Push aus. Geprüft wird unter anderem:

- Mieter A sieht weder Tickets noch Fotos noch Kommentare von Mieter B, auch nicht bei direktem Zugriff per ID.
- Ein öffentliches Ticket zeigt Nachbarn **nicht**, wer es gemeldet hat, nur den öffentlichen Text.
- Interne Kommentare und Kommentare an den Melder sind für Nachbarn unsichtbar.
- Hochgeladene Fotos enthalten keine EXIF-Daten mehr.
- Verwaltung A sieht nichts von Verwaltung B, auch nicht mit geratenen IDs.
- Auch mit direktem Datenbankzugriff als Mieterrolle sind die Ticket-Tabellen gesperrt.
- CSRF-Schutz, Einmal-Einladungen, identische Login-Fehlermeldungen, Auszug, Sperrung und einmalige Ersteinrichtung.
- Betreiber:innen sehen nur Kennzahlen, können nicht in fremde Verwaltungen wechseln, und Nicht-Betreiber erhalten 403.
- Eine gesperrte Verwaltung beendet Sitzungen und blockiert Login und SSO.
- Einladungslinks gelten nur einmal, nur für die eingeladene E-Mail und lassen sich zurückziehen.
- Passwort-Reset: gleiche Antwort für unbekannte E-Mails, einmalig, alle Sitzungen enden.
- Der Mail-Worker kann keine Fachdaten lesen; Inhalte werden nach dem Versand gelöscht.
- Abgelaufene Testphasen sperren die Verwaltung automatisch; nur nach richtigem Passwort nennt der Login den Grund.
- Einmal-Links und Codes erscheinen nicht im Server-Protokoll; Datenbank-Interna erscheinen in keiner Fehlermeldung.
- Termine: Mieter:innen sehen nur eigene Termine und keine anderen Teilnehmenden; ein Antwortlink gilt nur für seinen Termin und seine Person; GET auf den Link ändert nichts; Datenbankrolle `hl_tenant` kann die Termin-Tabellen nicht direkt lesen.
- SMS: nur mit Freischaltung der Verwaltung und bestätigter Nummer, Ratenlimits greifen, Verwaltung sieht keine Handynummern, Kanal „keine“ unterdrückt Nachrichten.
- **SSO-Ablauf gegen einen echten OIDC-Testserver**: Verknüpfung per bestätigter E-Mail, keine Anmeldung fremder Domains, unbestätigter E-Mails oder nicht eingeladener Personen; manipulierter `state` und fehlendes Cookie werden abgelehnt; das Secret wird nie zurückgegeben.

## 4. Betrieb – Checkliste vor dem Echtbetrieb

- [ ] Server in Deutschland/EU (z. B. Hetzner), Festplattenverschlüsselung, SSH nur mit Schlüssel
- [ ] Starke Passwörter und `APP_SECRET` in `.env` (`openssl rand -base64 32/48`); `.env` nie committen
- [ ] E-Mail-Versand über einen EU-Anbieter mit AVV; SPF, DKIM und DMARC gesetzt; **kein** Mailpit-Profil in Produktion
- [ ] Mindestens zwei Betreiber:innen (`cli.ts operator add`), aber nicht mehr als nötig
- [ ] Domain mit HTTPS (Caddy erledigt das automatisch)
- [ ] Backups: Volume `backups` regelmäßig **außerhalb** des Servers sichern und die Wiederherstellung testen
- [ ] Datenschutzerklärung, AVV mit dem Hoster, Verzeichnis der Verarbeitungstätigkeiten
- [ ] `OSM_USER_AGENT` mit Kontaktadresse setzen (Nutzungsrichtlinie von Nominatim/Overpass)
- [ ] Updates: `docker compose pull app && docker compose up -d app` mindestens monatlich (siehe [BETRIEB.md](BETRIEB.md#6-updates-und-rollback))

## 5. Sicherheitslücke gefunden?

Bitte nicht öffentlich melden, sondern direkt an die Betreiber:innen der Instanz.
