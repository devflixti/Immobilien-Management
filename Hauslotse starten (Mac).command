#!/usr/bin/env bash
# Hauslotse lokal starten: Doppelklick im Finder genügt (läuft auch unter Linux im Terminal).
# Einzige Voraussetzung: Docker Desktop. Datenbank, Demo-Daten und Test-Postfach
# richtet das Skript selbst ein (docker-compose.lokal.yml).

cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin"
URL="http://localhost:8088"
compose() { docker compose -f docker-compose.lokal.yml "$@"; }
open_url() { if command -v open >/dev/null; then open "$1"; else xdg-open "$1" >/dev/null 2>&1 || true; fi; }
fail() { echo; echo "  $1"; echo; read -r -p "  Enter drücken zum Schließen …" _; exit 1; }

echo
echo "  =============================================="
echo "    Hauslotse wird gestartet"
echo "  =============================================="
echo

if ! command -v docker >/dev/null; then
  open_url "https://www.docker.com/products/docker-desktop/"
  fail "Docker Desktop ist nicht installiert.
  1. Docker Desktop herunterladen und installieren (Seite ist geöffnet)
  2. Docker Desktop einmal starten und die Einrichtung abschließen
  3. Diese Datei erneut doppelklicken"
fi

if ! docker info >/dev/null 2>&1; then
  echo "  Docker Desktop läuft noch nicht, wird gestartet …"
  [ "$(uname)" = "Darwin" ] && open -a Docker
  for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 3; done
  docker info >/dev/null 2>&1 || fail "Docker Desktop antwortet nicht. Bitte von Hand öffnen, warten bis
  „Engine running“ angezeigt wird, und diese Datei erneut starten."
fi

echo "  Docker läuft."
echo "  Hauslotse wird gebaut und gestartet. Beim allerersten Mal dauert das"
echo "  einige Minuten, danach geht es schnell."
echo
compose up -d --build || fail "Start fehlgeschlagen. Die Meldungen oben zeigen den Grund."

echo
echo "  Warte, bis das Portal antwortet …"
ok=""
for _ in $(seq 1 90); do
  if curl -sf "$URL/api/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
if [ -z "$ok" ]; then
  compose logs --tail 40 app
  fail "Das Portal antwortet nicht. Die letzten Meldungen stehen oben."
fi

open_url "$URL"
cat <<EOF

  ==============================================
    Hauslotse läuft:   $URL
    Test-Postfach:     http://localhost:8025

    Passwort für alle Demo-Konten: Demo-Passwort-2026
      verwaltung@demo.hauslotse.de   (Verwaltung)
      mieterin@demo.hauslotse.de     (Mieterin)
      admin@demo.hauslotse.de        (Admin und Betreiber)
  ==============================================

EOF
read -r -p "  Zum BEENDEN Enter drücken. (Fenster schließen: Hauslotse läuft weiter.) " _
echo
echo "  Hauslotse wird beendet. Ihre Daten bleiben erhalten."
compose stop
