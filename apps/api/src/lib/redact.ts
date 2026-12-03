/**
 * Geheimnisse aus URLs entfernen, bevor sie im Server-Protokoll landen.
 * Einmal-Links (Passwort zurücksetzen, Team- und Verwaltungs-Einladung, Terminantwort, Mieter-Einladungscode)
 * und der Anmeldecode beim Firmen-Login wären sonst für alle mit Zugriff auf die Logs nutzbar.
 */
const SECRET_PATH = /^(\/api\/appt-link|\/termin|\/reset|\/team|\/onboarding|\/join)\/[^/?#]+/;
const SECRET_PARAMS = new Set(['token', 'code', 'state', 'session_state', 'id_token', 'access_token']);

export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  const path = (q === -1 ? url : url.slice(0, q)).replace(SECRET_PATH, '$1/[entfernt]');
  if (q === -1) return path;
  const params = url
    .slice(q + 1)
    .split('&')
    .map((p) => {
      const eq = p.indexOf('=');
      const key = decodeURIComponentSafe(eq === -1 ? p : p.slice(0, eq));
      return SECRET_PARAMS.has(key) && eq !== -1 ? `${p.slice(0, eq)}=[entfernt]` : p;
    });
  return `${path}?${params.join('&')}`;
}

function decodeURIComponentSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
