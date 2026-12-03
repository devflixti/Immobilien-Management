import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../ui';

interface Row { name: string; street: string; houseNumber: string; postalCode: string; city: string; units: number | null; floors: number | null; error?: string }

const SAMPLE = `Name;Straße;Nr;PLZ;Ort;Wohnungen;Etagen
Haus Hauptstraße;Hauptstraße;12;21423;Winsen (Luhe);8;4
;Lindenallee;3a;21423;Winsen (Luhe);6;3
Bahnhofstraße 7, 21423 Winsen (Luhe)`;

const HEAD: Record<string, keyof Row> = {
  name: 'name', bezeichnung: 'name', objekt: 'name',
  strasse: 'street', straße: 'street', street: 'street', str: 'street',
  nr: 'houseNumber', hausnummer: 'houseNumber', hnr: 'houseNumber', 'haus-nr': 'houseNumber', number: 'houseNumber',
  plz: 'postalCode', postleitzahl: 'postalCode', zip: 'postalCode',
  ort: 'city', stadt: 'city', city: 'city',
  wohnungen: 'units', einheiten: 'units', we: 'units', units: 'units',
  etagen: 'floors', geschosse: 'floors', stockwerke: 'floors', floors: 'floors',
};

/** „Hauptstraße 12a, 21423 Winsen (Luhe)“ → Teile */
function parseFreeAddress(line: string): Partial<Row> | null {
  const m = line.match(/^\s*(.+?)\s+(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d+\s*[a-zA-Z]?)?)\s*,?\s*(\d{5})\s+(.+?)\s*$/);
  if (!m) return null;
  return { street: m[1]!.trim(), houseNumber: m[2]!.replace(/\s+/g, ''), postalCode: m[3]!, city: m[4]!.trim() };
}

function splitLine(line: string, sep: string) {
  // einfache CSV-Logik inkl. Anführungszeichen
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === sep && !q) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export function parseAddressList(text: string): Row[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const first = lines[0]!;
  const sep = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ',';
  const headCells = splitLine(first, sep).map((h) => h.toLowerCase().replace(/[.:]/g, '').trim());
  const mapped = headCells.map((h) => HEAD[h]);
  const hasHeader = mapped.filter(Boolean).length >= 2;
  const cols: Array<keyof Row | undefined> = hasHeader ? mapped : ['name', 'street', 'houseNumber', 'postalCode', 'city', 'units', 'floors'];
  const body = hasHeader ? lines.slice(1) : lines;
  return body.map((line) => {
    const r: Row = { name: '', street: '', houseNumber: '', postalCode: '', city: '', units: null, floors: null };
    const cells = splitLine(line, sep);
    const free = cells.filter(Boolean).length <= 2 ? parseFreeAddress(line.replace(/[;\t]/g, ' ')) : null;
    if (free) Object.assign(r, free);
    else {
      cells.forEach((v, i) => {
        const k = cols[i];
        if (!k || !v) return;
        if (k === 'units' || k === 'floors') r[k] = Number.parseInt(v, 10) || null;
        else (r[k] as string) = v;
      });
      // „Hauptstraße 12“ in einer Spalte?
      if (r.street && !r.houseNumber) {
        const m = r.street.match(/^(.+?)\s+(\d+\s*[a-zA-Z]?)$/);
        if (m) { r.street = m[1]!; r.houseNumber = m[2]!.replace(/\s+/g, ''); }
      }
    }
    if (!r.street || !r.houseNumber) r.error = 'Straße/Hausnummer fehlt';
    else if (!/^\d{4,5}$/.test(r.postalCode)) r.error = 'PLZ ungültig';
    else if (!r.city) r.error = 'Ort fehlt';
    return r;
  });
}

export function ImportPage() {
  const [text, setText] = useState('');
  const [geocode, setGeocode] = useState(true);
  const rows = useMemo(() => parseAddressList(text), [text]);
  const valid = rows.filter((r) => !r.error);
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const m = useMutation({
    mutationFn: () => api.post<{ created: number; skipped: Array<{ row: number; reason: string }> }>('/api/buildings/import', {
      geocode,
      rows: valid.map(({ name, street, houseNumber, postalCode, city, units, floors }) => ({ name: name || null, street, houseNumber, postalCode, city, units, floors })),
    }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['buildings'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(`${r.created} Häuser angelegt${r.skipped.length ? `, ${r.skipped.length} übersprungen (existieren bereits)` : ''}`);
      nav('/buildings');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const buf = await f.arrayBuffer();
    let t = new TextDecoder('utf-8').decode(buf);
    if (t.includes('�')) t = new TextDecoder('windows-1252').decode(buf); // Excel-CSV
    setText(t);
  };

  return (
    <div className="page">
      <div className="page__head">
        <div><Link to="/buildings" className="subtle">← Häuser</Link><h1 style={{ marginTop: 4 }}>Adressliste importieren</h1>
          <p className="muted">Aus Excel kopieren, CSV hochladen oder einfach Adressen untereinander einfügen. Koordinaten und 3D-Umgebung werden danach automatisch über OpenStreetMap ergänzt.</p></div>
      </div>
      <div className="grid grid--2">
        <div className="card stack">
          <div className="row row--between">
            <h3>1. Daten einfügen</h3>
            <div className="row">
              <label className="btn btn--sm">CSV wählen<input type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={(e) => onFile(e.target.files?.[0])} /></label>
              <button className="btn btn--sm btn--ghost" onClick={() => setText(SAMPLE)}>Beispiel</button>
            </div>
          </div>
          <textarea className="textarea mono" rows={14} value={text} onChange={(e) => setText(e.target.value)} placeholder={SAMPLE} aria-label="Adressliste" style={{ fontSize: 13 }} />
          <p className="subtle">Spalten (beliebige Reihenfolge, mit Kopfzeile): Name, Straße, Nr, PLZ, Ort, Wohnungen, Etagen. Trennzeichen ; , oder Tab. Ohne Kopfzeile genügt „Straße Nr, PLZ Ort“ pro Zeile.</p>
          <label className="check"><input type="checkbox" checked={geocode} onChange={(e) => setGeocode(e.target.checked)} /> Koordinaten & 3D-Umgebung automatisch laden (OpenStreetMap)</label>
        </div>
        <div className="card stack">
          <div className="row row--between">
            <h3>2. Vorschau</h3>
            <span className="subtle">{valid.length} gültig{rows.length - valid.length ? ` · ${rows.length - valid.length} fehlerhaft` : ''}</span>
          </div>
          {rows.length === 0 ? <p className="subtle">Noch nichts eingefügt.</p> : (
            <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
              <table className="table">
                <thead><tr><th>Adresse</th><th>Name</th><th>WE</th><th>Et.</th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} style={r.error ? { background: 'var(--danger-soft, #fde8e4)' } : undefined}>
                      <td>{r.street} {r.houseNumber}<div className="subtle">{r.postalCode} {r.city}</div>{r.error && <div className="field__error">{r.error}</div>}</td>
                      <td className="subtle">{r.name || `${r.street} ${r.houseNumber}`}</td>
                      <td>{r.units ?? '—'}</td>
                      <td>{r.floors ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button className="btn btn--primary btn--lg" disabled={!valid.length || valid.length > 500 || m.isPending} onClick={() => m.mutate()}>
            {m.isPending ? 'Importiere …' : `${valid.length} Häuser anlegen`}
          </button>
          <p className="subtle">Bereits vorhandene Adressen werden übersprungen. Mit „Wohnungen“ werden die Einheiten gleich mit angelegt (WE 01 …).</p>
        </div>
      </div>
    </div>
  );
}
