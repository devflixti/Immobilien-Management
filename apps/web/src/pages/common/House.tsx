import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CATEGORY_ICON, CATEGORY_LABEL, COMMON_AREA_LABEL, type BuildingDTO, type TicketDTO, type UnitDTO } from '@hauslotse/shared';
import { createTwin, formatClock, keyDates, compassLabel, type Twin, type TwinMarker } from '@hauslotse/twin';
import { api, ApiError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { floorLabel } from '../../lib/format';
import { ErrorBox, Loading, useToast } from '../../ui';

const today = () => new Date().toISOString().slice(0, 10);
const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

/** Digitaler Zwilling eines Hauses – für Verwaltung und Mieter. */
export default function HousePage() {
  const { id } = useParams();
  const { staff, canManage, me } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const building = useQuery({ queryKey: ['building', id], queryFn: () => api.get<BuildingDTO>(`/api/buildings/${id}`) });
  const context = useQuery({
    queryKey: ['context', id],
    queryFn: async () => {
      try {
        return await api.get<unknown>(`/api/buildings/${id}/context`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    staleTime: 10 * 60_000,
  });
  const tickets = useQuery({ queryKey: ['tickets', 'building', id], queryFn: () => api.get<TicketDTO[]>(`/api/tickets${qs({ buildingId: id, status: 'open' })}`) });
  const units = useQuery({ queryKey: ['units', id], queryFn: () => api.get<UnitDTO[]>(`/api/buildings/${id}/units`), enabled: staff });

  const markers = useMemo<TwinMarker[]>(() => {
    const floorOf = new Map<string, number | null>();
    units.data?.forEach((u) => floorOf.set(u.id, u.floor));
    me?.tenancies.forEach((t) => floorOf.set(t.unitId, t.unitFloor));
    // gleiche Orte zusammenfassen
    const groups = new Map<string, TwinMarker & { tickets: TicketDTO[] }>();
    for (const t of tickets.data ?? []) {
      const floor = t.unitId ? floorOf.get(t.unitId) ?? 0 : null;
      const key = t.unitId ? `u:${t.unitId}` : `a:${t.commonArea}`;
      const g = groups.get(key);
      const sev = t.priority === 'emergency' ? 'emergency' : t.priority === 'high' ? 'high' : 'normal';
      if (g) {
        g.tickets.push(t);
        g.count = g.tickets.length;
        if (sev === 'emergency' || (sev === 'high' && g.severity === 'normal')) g.severity = sev;
      } else {
        groups.set(key, {
          id: t.id,
          tickets: [t],
          label: t.unitLabel ?? (t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : CATEGORY_LABEL[t.category]),
          icon: CATEGORY_ICON[t.category],
          floor: t.unitId ? floor : null,
          area: t.commonArea,
          severity: sev,
          count: 1,
        });
      }
    }
    return [...groups.values()];
  }, [tickets.data, units.data, me]);

  const host = useRef<HTMLDivElement>(null);
  const twin = useRef<Twin | null>(null);
  const [date, setDate] = useState(today());
  const [minutes, setMinutes] = useState(nowMinutes());
  const [playing, setPlaying] = useState(false);
  const [sunPath, setSunPath] = useState(false);
  const [info, setInfo] = useState<ReturnType<Twin['info']> | null>(null);
  const [glError, setGlError] = useState<string | null>(null);

  const ready = building.data && !context.isLoading;
  useEffect(() => {
    if (!ready || !host.current) return;
    let t: Twin;
    try {
      t = createTwin(host.current, {
        context: context.data ?? null,
        building: { name: building.data!.name, lat: building.data!.lat, lon: building.data!.lon, floorsAboveGround: building.data!.floorsAboveGround },
        markers: [],
        onMarkerClick: (tid) => nav(`/tickets/${tid}`),
      });
    } catch (e) {
      setGlError((e as Error).message);
      return;
    }
    twin.current = t;
    const i = t.info(date);
    setInfo(i);
    // Nachts zeigt das Modell wenig – dann mit dem Sonnenhöchststand des Tages starten
    if (i.sunrise != null && i.sunset != null && (minutes < i.sunrise || minutes > i.sunset)) setMinutes(Math.round(i.noon));
    return () => { t.dispose(); twin.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, context.data, building.data?.id, building.data?.floorsAboveGround]);

  useEffect(() => { twin.current?.setMarkers(markers); }, [markers, ready, context.data]);
  useEffect(() => {
    if (!twin.current) return;
    twin.current.setTime(date, minutes);
    setInfo(twin.current.info(date));
  }, [date, minutes, ready, context.data]);
  useEffect(() => { twin.current?.setSunPath(sunPath); }, [sunPath]);
  useEffect(() => {
    if (!playing) return;
    const start = info?.sunrise ?? 300, end = info?.sunset ?? 1260;
    let m = minutes < start || minutes > end ? start : minutes;
    const h = setInterval(() => {
      m += 6;
      if (m > end) { m = start; }
      setMinutes(Math.round(m));
    }, 50);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  if (building.isLoading) return <Loading />;
  if (building.error) return <div className="page"><ErrorBox error={building.error} /></div>;
  const b = building.data!;
  const year = date.slice(0, 4);

  async function enrich() {
    await api.post(`/api/buildings/${id}/enrich`);
    toast('Umgebung wird aus OpenStreetMap geladen …');
    setTimeout(() => { void qc.invalidateQueries({ queryKey: ['context', id] }); void qc.invalidateQueries({ queryKey: ['building', id] }); }, 8000);
  }
  async function uploadContext(file: File) {
    try {
      await api.put(`/api/buildings/${id}/context`, JSON.parse(await file.text()));
      toast('Umgebung übernommen');
      void qc.invalidateQueries({ queryKey: ['context', id] });
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  return (
    <div className="page stack" style={{ ['--gap' as string]: '14px' }}>
      <div className="page__head" style={{ marginBottom: 0 }}>
        <div>
          <Link to={staff ? `/buildings/${b.id}` : '/'} className="subtle" style={{ textDecoration: 'none' }}>← {staff ? b.name : 'Start'}</Link>
          <h1 style={{ marginTop: 6 }}>Digitaler Zwilling</h1>
          <p className="muted">{b.name} · {b.address}</p>
        </div>
        <div className="row row--wrap">
          <span className="badge">{info?.levels ?? b.floorsAboveGround ?? '?'} Geschosse</span>
          {markers.length > 0 && <span className="badge badge--accent">{tickets.data?.length} offene Meldungen am Haus</span>}
        </div>
      </div>

      {!context.data && !context.isLoading && (
        <div className="banner banner--warn">
          <span className="banner__icon">🗺️</span>
          <div className="grow">
            <b>Noch keine Umgebung geladen.</b> Das Haus wird vereinfacht dargestellt.
            {canManage && (
              <div className="row row--wrap" style={{ marginTop: 8 }}>
                <button className="btn btn--sm" onClick={enrich}>Aus OpenStreetMap laden</button>
                <label className="btn btn--sm btn--ghost">JSON hochladen<input type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && uploadContext(e.target.files[0])} /></label>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="twin" ref={host}>
        {glError && <div className="center"><ErrorBox error={new Error(`3D nicht verfügbar: ${glError}`)} /></div>}
        <div className="twin__attr">Umgebung © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>-Mitwirkende</div>
        <div className="twin__tools">
          <button className="iconbtn" title="Ansicht zurücksetzen" aria-label="Ansicht zurücksetzen" onClick={() => twin.current?.resetView()}>⟲</button>
          <button className="iconbtn" title="Draufsicht" aria-label="Draufsicht" onClick={() => twin.current?.topView()}>⊙</button>
          <button className="iconbtn" title="Sonnenbahn" aria-label="Sonnenbahn ein/aus" aria-pressed={sunPath} style={sunPath ? { background: 'var(--accent)', color: '#fff' } : undefined} onClick={() => setSunPath((v) => !v)}>☀︎</button>
        </div>
        <div className="twin__hud">
          <div className="twin__panel stack" style={{ ['--gap' as string]: '8px' }}>
            <div className="row row--between row--wrap">
              <div className="row" style={{ gap: 8 }}>
                <button className="btn btn--sm" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Anhalten' : 'Tagesverlauf abspielen'}>{playing ? '❚❚' : '▶'}</button>
                <b className="mono" style={{ fontSize: 18 }}>{formatClock(minutes)}</b>
                <input type="date" className="input input--sm" style={{ width: 150 }} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
              </div>
              <div className="row row--wrap hide-mobile" style={{ gap: 4 }}>
                {keyDates(year).map((k) => <button key={k.id} className="chip" style={{ padding: '3px 9px', fontSize: 12 }} aria-pressed={date === k.date} title={k.hint} onClick={() => setDate(k.date)}>{k.short}</button>)}
                <button className="chip" style={{ padding: '3px 9px', fontSize: 12 }} onClick={() => { setDate(today()); setMinutes(nowMinutes()); }}>Jetzt</button>
              </div>
            </div>
            <input type="range" min={0} max={1439} step={1} value={minutes} onChange={(e) => { setPlaying(false); setMinutes(+e.target.value); }} aria-label="Uhrzeit" />
            {info && (
              <div className="row row--wrap subtle twin__info" style={{ gap: 14, fontSize: 12.5 }}>
                <span>🌅 {info.sunrise != null ? formatClock(info.sunrise) : '—'}</span>
                <span>🌇 {info.sunset != null ? formatClock(info.sunset) : '—'}</span>
                <span>☀︎ {Math.round(info.dayLength / 60 * 10) / 10} h Tageslicht</span>
                <span>Sonne: {info.altitude > 0 ? `${Math.round(info.altitude)}° hoch, aus ${compassLabel(info.azimuth)}` : 'unter dem Horizont'}</span>
                <span>Mittag {formatClock(info.noon)} · max. {Math.round(info.maxAltitude)}°</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {markers.length > 0 && (
        <div className="card">
          <h3>Meldungen am Haus</h3>
          <div className="list" style={{ marginTop: 6 }}>
            {tickets.data!.map((t) => (
              <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                <div className="grow">
                  <div className="list__title">{t.title}</div>
                  <div className="list__meta"><span>{t.unitLabel ? `${t.unitLabel}${units.data ? ' · ' + floorLabel(units.data.find((u) => u.id === t.unitId)?.floor) : ''}` : t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : ''}</span></div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}
      {!staff && (
        <p className="subtle">💡 Tipp: Wählen Sie ein Datum und spielen Sie den Tagesverlauf ab – so sehen Sie, wann Sonne auf Balkon, Hof oder Fassade fällt.</p>
      )}
    </div>
  );
}
