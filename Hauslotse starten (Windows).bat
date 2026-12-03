@echo off
setlocal EnableDelayedExpansion
rem Hauslotse lokal starten: Doppelklick genuegt. Einzige Voraussetzung: Docker Desktop.
rem Datenbank, Demo-Daten und Test-Postfach richtet das Skript selbst ein (docker-compose.lokal.yml).
cd /d "%~dp0"
title Hauslotse
set "URL=http://localhost:8088"
set "COMPOSE=docker compose -f docker-compose.lokal.yml"

echo.
echo   ==============================================
echo     Hauslotse wird gestartet
echo   ==============================================
echo.

where docker >nul 2>nul
if errorlevel 1 goto no_docker

docker info >nul 2>nul
if not errorlevel 1 goto docker_ready

echo   Docker Desktop laeuft noch nicht, wird gestartet ...
if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
set /a tries=0
:wait_docker
timeout /t 3 /nobreak >nul
docker info >nul 2>nul
if not errorlevel 1 goto docker_ready
set /a tries+=1
if !tries! lss 60 goto wait_docker
echo.
echo   Docker Desktop antwortet nicht. Bitte Docker Desktop von Hand oeffnen,
echo   warten bis "Engine running" angezeigt wird, und diese Datei erneut starten.
goto end_pause

:docker_ready
echo   Docker laeuft.
echo   Hauslotse wird gebaut und gestartet. Beim allerersten Mal dauert das
echo   einige Minuten, danach geht es schnell.
echo.
%COMPOSE% up -d --build
if errorlevel 1 (
  echo.
  echo   Start fehlgeschlagen. Die Meldungen oben zeigen den Grund.
  goto end_pause
)

echo.
echo   Warte, bis das Portal antwortet ...
set /a tries=0
:wait_app
curl.exe -sf %URL%/api/health >nul 2>nul
if not errorlevel 1 goto app_ready
set /a tries+=1
if !tries! geq 90 (
  echo   Das Portal antwortet nicht. Letzte Meldungen:
  %COMPOSE% logs --tail 40 app
  goto end_pause
)
timeout /t 2 /nobreak >nul
goto wait_app

:app_ready
start "" "%URL%"
echo.
echo   ==============================================
echo     Hauslotse laeuft:   %URL%
echo     Test-Postfach:      http://localhost:8025
echo.
echo     Passwort fuer alle Demo-Konten: Demo-Passwort-2026
echo       verwaltung@demo.hauslotse.de   (Verwaltung)
echo       mieterin@demo.hauslotse.de     (Mieterin)
echo       admin@demo.hauslotse.de        (Admin und Betreiber)
echo   ==============================================
echo.
echo   Zum BEENDEN in diesem Fenster eine beliebige Taste druecken.
echo   (Fenster einfach schliessen: Hauslotse laeuft im Hintergrund weiter.)
pause >nul
echo.
echo   Hauslotse wird beendet. Ihre Daten bleiben erhalten.
%COMPOSE% stop
timeout /t 3 >nul
exit /b 0

:no_docker
echo   Docker Desktop ist nicht installiert.
echo.
echo   1. Docker Desktop herunterladen und installieren (Seite oeffnet sich gleich)
echo   2. Docker Desktop einmal starten und die Einrichtung abschliessen
echo   3. Diese Datei erneut doppelklicken
start "" "https://www.docker.com/products/docker-desktop/"

:end_pause
echo.
pause
exit /b 1
