# Architektur

## Überblick

```mermaid
flowchart LR
  subgraph Browser
    T[Mieter-PWA<br/>Handy]
    V[Verwaltungs-Cockpit<br/>Desktop]
  end
  subgraph Server["Server (Docker)"]
    C[Caddy<br/>HTTPS, HSTS]
    A[Hauslotse<br/>Fastify-API + Web-App]
    S[(Dateiablage<br/>Fotos WebP)]
    P[(PostgreSQL 16<br/>Row-Level-Security)]
    B[Backup<br/>täglich]
  end
  O[(OpenStreetMap<br/>Nominatim · Overpass)]
  T & V -- HTTPS --> C --> A
  A -- "SET LOCAL ROLE + Kontext" --> P
  A --> S
  A -. "Geokodierung &<br/>Umgebung (Hintergrund)" .-> O
  B --> P
```

## Repository

```
apps/
  api/            Fastify 5 + TypeScript (tsx), postgres.js, zod, argon2, sharp
    migrations/   001_schema · 002_security (Rollen, RLS, Views, auth.*) · 003_notify · 004_platform (Betreiber, Onboarding, Outbox, SSO)
    src/routes/   auth · onboarding (Reset, Team-/Org-Einladung) · sso (OIDC) · platform (Betreiber-Konsole)
                  buildings (inkl. Wohnungen, Einladungen, Import) · tickets · board · members · misc
    src/services/ images (EXIF-Entfernung) · storage · osm (Nominatim/Overpass → Umgebung) · synergy · mail (Postausgang + Worker)
    src/cli.ts    Betreiber-Werkzeug (operator add/remove/list/reset-link)
    test/         Sicherheits-, Plattform-/SSO- und Unit-Tests (vitest, echte Postgres-DB, OIDC-Testserver)
  web/            React 19, Vite, React Router, TanStack Query – PWA
    src/pages/tenant   Start, Melde-Assistent, Meldungen
    src/pages/staff    Cockpit, Ticket-Eingang, Häuser, Nutzer, Import, Einstellungen
    src/pages/common   Ticket-Detail, Pinnwand, Zwilling, Login (+SSO), Einladung, Profil, Reset/Onboarding
    src/pages/platform Betreiber-Konsole
packages/
  shared/         Domänen-Konstanten, zod-Schemas, DTO-Typen (Server + Client)
  twin/           Digitaler Zwilling (three.js): Umgebung, Sonnenstand, Schatten, Ticket-Pins
deploy/           Caddyfile · cloud-init.yaml (Hetzner-Host)
.github/workflows CI: Tests gegen Postgres → Image nach GHCR
docker-compose.yml, Dockerfile
```

## Anfrage-Lebenszyklus

1. `onRequest`: Das Session-Cookie wird gehasht und über `auth.session_get` geprüft. Bei ändernden Methoden wird zusätzlich das CSRF-Token verglichen.
2. Die Route ruft `req.db(fn)` auf. Das öffnet eine Transaktion, führt `SET LOCAL ROLE` aus und setzt `app.user_id`, `app.org_id` und `app.role`.
3. Alle SQL-Abfragen laufen in diesem Kontext. Die RLS-Policies entscheiden, welche Zeilen existieren.
4. Antworten werden rollenabhängig auf DTOs abgebildet (`packages/shared/src/dto.ts`). Mieter-DTOs enthalten keine Verwaltungsfelder.

## Datenmodell (vereinfacht)

```mermaid
erDiagram
  organizations ||--o{ memberships : hat
  users ||--o{ memberships : ist
  organizations ||--o{ buildings : verwaltet
  buildings ||--o| building_context : "OSM-Umgebung"
  buildings ||--o{ units : enthält
  units ||--o{ tenancies : "vermietet an"
  users ||--o{ tenancies : wohnt
  units ||--o{ invites : "Einladungscode"
  buildings ||--o{ tickets : betrifft
  units |o--o{ tickets : "in Wohnung"
  tickets ||--o{ ticket_comments : ""
  tickets ||--o{ ticket_attachments : Fotos
  tickets ||--o{ ticket_affected : "betrifft mich auch"
  tickets ||--o{ ticket_events : Verlauf
  board_posts ||--o{ board_post_buildings : "für Häuser"
  board_posts |o--o{ tickets : Sammeltermin
```

Ein Ticket gehört **entweder** zu einer Wohnung (`unit_id`) **oder** zu einer Gemeinschaftsfläche (`common_area`: Treppenhaus, Hof, Keller …). Öffentliche Tickets haben zusätzlich `public_title`/`public_description`, die die Verwaltung formuliert.

## Digitaler Zwilling

- Beim Anlegen oder Importieren eines Hauses startet ein Hintergrundjob: Nominatim (Adresse → Koordinate), dann Overpass (Gebäude, Straßen, Flächen und Bäume im Radius von 250 m). Die öffentlichen Dienste werden auf 1 Anfrage pro Sekunde gedrosselt.
- Das Ergebnis wird im Format des ursprünglichen Zwillings-Artefakts gespeichert (`building_context.data`). Das eigene Gebäude wird über `target` markiert, nämlich den Umriss, der die Adresskoordinate enthält.
- Alternativ lässt sich eine Umgebung als JSON hochladen (`PUT /api/buildings/:id/context`).
- `packages/twin` rendert nur bei Bedarf (kein Dauer-Loop) und lädt erst auf der Zwilling-Seite nach (Code-Splitting).

## Synergie-Radar

`services/synergy.ts` gruppiert offene Tickets nach Gewerk und verbindet Häuser, deren Abstand (Haversine) unter dem gewählten Radius liegt (Single-Linkage). Ein Cluster gilt ab 2 Tickets als Bündelungschance. Das Cockpit bietet daraus den Button „Sammeltermin anlegen“: Der Beitrag wird mit Häusern, Gewerk und den Tickets vorausgefüllt.

## Entwicklung

```bash
pnpm install
pnpm db:migrate        # Postgres auf localhost:5432 (siehe apps/api/src/config.ts)
pnpm db:seed           # Demo-Daten
pnpm dev               # API :3000, Web :5173 (Proxy /api → :3000)
pnpm test              # benötigt Postgres-Superuser (TEST_PG_ADMIN_URL)
```

## Skalierung

Ein kleiner Server (2 vCPU, 4 GB) reicht für mehrere hundert Häuser. Engpässe kommen zuerst bei Foto-Speicher (→ S3, Roadmap 2.10) und OSM-Abrufen (→ eigene Instanz, Roadmap 2.11). Die API ist zustandslos, Sitzungen liegen in Postgres, daher kann sie horizontal skaliert werden. Einzige Ausnahme ist der In-Prozess-Hintergrundjob für die OSM-Anreicherung, der dann in eine Queue wandern sollte.
