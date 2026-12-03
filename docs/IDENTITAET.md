# Anmeldung & Identität

Kurzfassung: Hauslotse hat **eigene Konten** für alle Nutzer:innen. Zusätzlich kann jede Verwaltung ihr Team per **OpenID Connect (OIDC)** anmelden lassen. Damit funktioniert jeder gängige Anbieter: Microsoft Entra ID, Google Workspace, Keycloak, Zitadel, Authentik, Okta, Auth0, JumpCloud und andere. Es gibt keine Festlegung auf Microsoft.

## Wer meldet sich wie an?

| Personengruppe | Anmeldung | Warum so |
|---|---|---|
| **Mieter:innen** | E-Mail + Passwort (Einladung per Brief, QR-Code oder E-Mail) | Mieter:innen haben kein Firmenkonto. Der Einladungscode verknüpft sie fest mit genau einer Wohnung. |
| **Team einer Verwaltung** | E-Mail + Passwort **oder** Firmenkonto (SSO) | Was die Verwaltung schon nutzt. MFA- und Offboarding-Regeln des Firmenkontos gelten automatisch. |
| **Betreiber:innen** (Sie) | E-Mail + Passwort; Rechte nur per Server-Befehl | Die kleinste denkbare Angriffsfläche für das mächtigste Konto. |

## Warum kein Fremd-Dienst wie Auth0 oder Clerk für alles?

Geprüft wurden drei Wege:

| Weg | Vorteil | Nachteil |
|---|---|---|
| **A: SaaS-Identity** (Auth0, Clerk, Entra External ID) | MFA, Passkeys und Social Login fertig | Daten liegen bei US-Anbietern (DSGVO/Schrems II). Kosten pro aktiver Person, bei tausenden Mieter:innen teuer. Abhängigkeit vom Anbieter. |
| **B: Eigener Identity-Server** (Keycloak, Zitadel) | Alles möglich, selbst gehostet | Ein weiteres System, das gepflegt, aktualisiert und abgesichert werden muss. Für den Start überdimensioniert. |
| **C: Eigene Konten + OIDC-Anbindung pro Verwaltung** ✅ | Keine zusätzliche Infrastruktur. Mieter-Konten bleiben bei uns in Deutschland. Verwaltungen bringen ihren Anbieter mit. | MFA und Passkeys für eigene Konten bauen wir selbst (siehe Roadmap). |

Wir haben **C** umgesetzt, und zwar so, dass **B jederzeit dazukommen kann**. Will eine Kundin etwa SAML oder LDAP, setzt man Keycloak oder Zitadel als Vermittler davor. Hauslotse spricht dann weiter nur OIDC mit diesem Vermittler. Am Code ändert sich dafür nichts.

## Technik (für Prüfer:innen und Datenschutzbeauftragte)

- **Ablauf**: Authorization Code Flow mit **PKCE (S256)**, `state` und `nonce`.
  - Die Ablaufdaten liegen in einem signierten, `httpOnly`-Cookie, gültig 10 Minuten und nur für `/api/auth/sso`.
  - Bibliothek: [`openid-client`](https://github.com/panva/openid-client), zertifizierte OpenID-Implementierung.
- **Prüfungen**: Signatur, Issuer, Audience und Ablauf des ID-Tokens, dazu der `nonce`. Ein manipulierter `state` oder ein fehlendes Cookie führt zur Ablehnung; das ist automatisch getestet.
- **Zuordnung** eines Firmenkontos zu einem Hauslotse-Konto, in dieser Reihenfolge:
  1. Schon bekannte Identität: Kombination aus `issuer` und `sub`. Eine spätere Änderung der E-Mail-Adresse ist dann egal.
  2. Sonst muss die E-Mail **vom Anbieter bestätigt** sein **und** zu einer freigegebenen Domain gehören. Dann wird ein bestehendes Mitarbeiterkonto mit dieser E-Mail verknüpft.
  3. Sonst nur, wenn *Automatisch anlegen* aktiv ist: Es entsteht ein neues Konto mit der eingestellten Standardrolle (nie Admin).
  4. Mieter-Konten können sich nicht per SSO anmelden. Gesperrte Verwaltungen haben SSO automatisch aus.
- **Client-Secret**: wird mit AES-256-GCM verschlüsselt gespeichert (Schlüssel aus `APP_SECRET`). Es wird nie wieder angezeigt, und Mitarbeiter-Datenbankrollen können die Spalte nicht lesen.
- **Mandantentrennung**: Die SSO-Konfiguration gilt pro Verwaltung. Ein Login über die Verwaltung A erzeugt nie eine Sitzung in Verwaltung B; auch das ist getestet.

## Einrichtung pro Anbieter

In Hauslotse: **Einstellungen → Firmenanmeldung (SSO)**. Dort steht die **Umleitungs-URI**, die beim Anbieter eingetragen werden muss:
`https://portal.ihre-domain.de/api/auth/sso/callback`

### Microsoft Entra ID (Microsoft 365)
1. Azure-Portal → *Microsoft Entra ID → App-Registrierungen → Neue Registrierung*.
2. Kontotypen: *Nur Konten in diesem Organisationsverzeichnis*. Umleitungs-URI: Plattform **Web**, die URI von oben.
3. *Zertifikate & Geheimnisse → Neuer geheimer Clientschlüssel* anlegen und den **Wert** kopieren.
4. In Hauslotse eintragen:
   - **Issuer**: `https://login.microsoftonline.com/<Verzeichnis-ID>/v2.0`
   - **Client-ID**: die *Anwendungs-ID*
   - **Secret**: der kopierte Wert
5. Unter *Token-Konfiguration → Optionalen Anspruch hinzufügen* den Anspruch `email` (ID-Token) aktivieren. Sonst gilt `preferred_username` als E-Mail.

> Hinweis: Entra liefert `email_verified` nicht immer. Hauslotse wertet einen fehlenden Wert als bestätigt, weil Entra-Konten vom Firmen-Admin verwaltet werden. Ein ausdrückliches `false` führt immer zur Ablehnung.

### Google Workspace
1. Google Cloud Console → *APIs & Dienste → OAuth-Zustimmungsbildschirm*: Nutzertyp **Intern**.
2. *Anmeldedaten → OAuth-Client-ID → Webanwendung*, autorisierte Weiterleitungs-URI eintragen.
3. Issuer `https://accounts.google.com`, dazu Client-ID und Secret. Erlaubte Domain ist Ihre Workspace-Domain.

### Keycloak / Zitadel / Authentik / Okta
Neue **OIDC-Webanwendung** anlegen (vertraulicher Client, Code-Flow, PKCE erlaubt) und die Umleitungs-URI eintragen. Die Issuer-URL zeigt der Anbieter an; Hauslotse liest den Rest über `/.well-known/openid-configuration`.

Mit **Verbindung testen** prüfen Sie, ob der Anbieter erreichbar ist.

## Konten-Lebenszyklus

| Ereignis | Was passiert |
|---|---|
| Neue Verwaltung | Betreiber:in lädt per Link ein. Die Ansprechperson wird Admin, Status *Testphase*. |
| Neue Kolleg:in | Admin lädt per E-Mail ein (Link 7 Tage, einmalig, nur für diese E-Mail). Alternativ SSO mit automatischer Anlage. |
| Neue Mieter:in | Einladungscode pro Wohnung (Brief, QR-Code oder E-Mail) |
| Passwort vergessen | Link per E-Mail, 60 Minuten gültig und einmalig. Danach werden alle Sitzungen beendet. Die Antwort verrät nie, ob ein Konto existiert. |
| Austritt | Admin sperrt das Konto, alle Sitzungen enden sofort. Bei SSO wirkt zusätzlich die Sperre beim Firmenkonto. |
| Letzte:r Admin | Kann weder entfernt noch herabgestuft werden; das erzwingt ein Datenbank-Trigger. |
| Verwaltung gesperrt | Alle Sitzungen enden; Login und SSO sind blockiert; die Daten bleiben erhalten. |

## Was noch kommt (Roadmap)

- **Zwei-Faktor-Anmeldung (TOTP)** für eigene Mitarbeiter-Konten, mit Pflicht-Option pro Verwaltung
- **Passkeys (WebAuthn)**: passwortlos für alle, auch für Mieter:innen
- **SCIM**: automatisches Anlegen und Sperren von Mitarbeiter:innen aus Entra oder Google
- **Login-Benachrichtigung** bei neuem Gerät
