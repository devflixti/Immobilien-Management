import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BuildingDTO } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Empty, ErrorBox, Field, Loading, Modal, useToast } from '../../ui';

export function BuildingsPage() {
  const { canManage } = useAuth();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('');
  const q = useQuery({ queryKey: ['buildings'], queryFn: () => api.get<BuildingDTO[]>('/api/buildings'), refetchInterval: (qq) => (qq.state.data?.some((b) => b.lat == null || !b.hasContext) ? 8000 : false) });
  const list = (q.data ?? []).filter((b) => !filter || `${b.name} ${b.address}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="page">
      <div className="page__head">
        <div><h1>Häuser</h1><p className="muted">{q.data ? `${q.data.length} Objekte` : ' '}</p></div>
        {canManage && (
          <div className="row row--wrap">
            <Link to="/import" className="btn">⇪ Adressliste importieren</Link>
            <button className="btn btn--primary" onClick={() => setCreating(true)}>+ Haus anlegen</button>
          </div>
        )}
      </div>
      {(q.data?.length ?? 0) > 6 && (
        <div className="filters"><input className="input input--sm" style={{ maxWidth: 320 }} placeholder="Haus oder Adresse suchen" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Häuser filtern" /></div>
      )}
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.length === 0 ? (
        <div className="card"><Empty icon="🏢" title="Noch keine Häuser">Importieren Sie Ihre Adressliste oder legen Sie das erste Haus an.</Empty></div>
      ) : (
        <div className="grid grid--3">
          {list.map((b) => (
            <Link key={b.id} to={`/buildings/${b.id}`} className="card card--link stack" style={{ ['--gap' as string]: '10px' }}>
              <div className="row row--between row--top">
                <div><h3>{b.name}</h3><div className="subtle">{b.address}</div></div>
                {b.stats && b.stats.emergencies > 0 && <span className="badge badge--emergency">🚨 {b.stats.emergencies}</span>}
              </div>
              {b.stats && (
                <div className="row row--wrap" style={{ gap: 6 }}>
                  <span className="badge">🚪 {b.stats.units} Einheiten</span>
                  <span className="badge">👥 {b.stats.tenants} im Portal</span>
                  <span className={`badge ${b.stats.openTickets ? 'badge--open' : 'badge--done'}`}>{b.stats.openTickets} offen</span>
                </div>
              )}
              <div className="subtle" style={{ fontSize: 12.5 }}>
                {b.lat == null ? '📍 Koordinaten werden ermittelt …' : b.hasContext ? '🧊 3D-Zwilling bereit' : '🧊 Umgebung wird geladen …'}
              </div>
            </Link>
          ))}
        </div>
      )}
      {creating && <BuildingForm onClose={() => setCreating(false)} />}
    </div>
  );
}

const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));

/** Anlegen und Bearbeiten in einem Formular */
export function BuildingForm({ onClose, building }: { onClose: () => void; building?: BuildingDTO }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [f, setF] = useState({
    name: building?.name ?? '',
    street: building?.street ?? '',
    houseNumber: building?.houseNumber ?? '',
    postalCode: building?.postalCode ?? '',
    city: building?.city ?? '',
    floorsAboveGround: building?.floorsAboveGround?.toString() ?? '',
    yearBuilt: building?.yearBuilt?.toString() ?? '',
    lat: building?.lat?.toString() ?? '',
    lon: building?.lon?.toString() ?? '',
    emergencyPhone: building?.emergencyPhone ?? '',
    notes: building?.notes ?? '',
  });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim() || `${f.street.trim()} ${f.houseNumber.trim()}`,
        street: f.street,
        houseNumber: f.houseNumber,
        postalCode: f.postalCode,
        city: f.city,
        floorsAboveGround: num(f.floorsAboveGround),
        yearBuilt: num(f.yearBuilt),
        lat: num(f.lat),
        lon: num(f.lon),
        emergencyPhone: f.emergencyPhone.trim() || null,
        notes: f.notes.trim() || null,
      };
      return building ? api.patch<BuildingDTO>(`/api/buildings/${building.id}`, body) : api.post<BuildingDTO>('/api/buildings', body);
    },
    onSuccess: (b) => {
      qc.invalidateQueries({ queryKey: ['buildings'] });
      qc.invalidateQueries({ queryKey: ['building', b.id] });
      toast(building ? 'Gespeichert' : 'Haus angelegt – Koordinaten & 3D-Umgebung werden im Hintergrund geladen');
      onClose();
      if (!building) nav(`/buildings/${b.id}`);
    },
    onError: (e) => {
      setErrs(fieldErrors(e));
      toast((e as Error).message, 'error');
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  return (
    <Modal
      title={building ? 'Haus bearbeiten' : 'Haus anlegen'}
      onClose={onClose}
      footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" form="building-form" disabled={m.isPending}>{m.isPending ? 'Speichern …' : 'Speichern'}</button></>}
    >
      <form id="building-form" onSubmit={submit} className="stack">
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Straße" error={errs.street}>{(id) => <input id={id} className="input" value={f.street} onChange={set('street')} required autoComplete="off" />}</Field></div>
          <div style={{ width: 110 }}><Field label="Nr." error={errs.houseNumber}>{(id) => <input id={id} className="input" value={f.houseNumber} onChange={set('houseNumber')} required />}</Field></div>
        </div>
        <div className="row row--top" style={{ gap: 10 }}>
          <div style={{ width: 130 }}><Field label="PLZ" error={errs.postalCode}>{(id) => <input id={id} className="input" value={f.postalCode} onChange={set('postalCode')} inputMode="numeric" required pattern="\d{4,5}" />}</Field></div>
          <div className="grow"><Field label="Ort" error={errs.city}>{(id) => <input id={id} className="input" value={f.city} onChange={set('city')} required />}</Field></div>
        </div>
        <Field label="Anzeigename" hint="Leer lassen = Straße + Hausnummer" error={errs.name}>{(id) => <input id={id} className="input" value={f.name} onChange={set('name')} placeholder={`${f.street} ${f.houseNumber}`.trim() || 'z. B. Haus Hauptstraße'} />}</Field>
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Vollgeschosse">{(id) => <input id={id} className="input" value={f.floorsAboveGround} onChange={set('floorsAboveGround')} inputMode="numeric" placeholder="aus OSM" />}</Field></div>
          <div className="grow"><Field label="Baujahr">{(id) => <input id={id} className="input" value={f.yearBuilt} onChange={set('yearBuilt')} inputMode="numeric" />}</Field></div>
        </div>
        <Field label="Notdienst-Telefon für dieses Haus" hint="Sonst gilt die Nummer der Verwaltung">{(id) => <input id={id} className="input" value={f.emergencyPhone} onChange={set('emergencyPhone')} type="tel" />}</Field>
        <details>
          <summary className="subtle" style={{ cursor: 'pointer' }}>Koordinaten manuell setzen (sonst automatisch per OpenStreetMap)</summary>
          <div className="row row--top" style={{ gap: 10, marginTop: 10 }}>
            <div className="grow"><Field label="Breite (lat)">{(id) => <input id={id} className="input" value={f.lat} onChange={set('lat')} inputMode="decimal" placeholder="53.4919" />}</Field></div>
            <div className="grow"><Field label="Länge (lon)">{(id) => <input id={id} className="input" value={f.lon} onChange={set('lon')} inputMode="decimal" placeholder="10.2528" />}</Field></div>
          </div>
        </details>
        <Field label="Interne Notizen" hint="Nur für die Verwaltung sichtbar (Schlüssel, Zähler, Besonderheiten)">{(id) => <textarea id={id} className="textarea" rows={3} value={f.notes} onChange={set('notes')} />}</Field>
      </form>
    </Modal>
  );
}
