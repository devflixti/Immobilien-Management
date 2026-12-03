import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CATEGORIES,
  CATEGORY_ICON,
  CATEGORY_LABEL,
  COMMON_AREAS,
  COMMON_AREA_LABEL,
  EMERGENCY_HINTS,
  type BoardPostDTO,
  type Category,
  type CommonArea,
  type TicketDetailDTO,
  type TicketDTO,
} from '@hauslotse/shared';
import { api, fieldErrors, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ErrorBox, Field, PhotoPicker, StatusBadge, type PickedPhoto } from '../../ui';

const AREA_ICON: Partial<Record<CommonArea, string>> = {
  stairwell: '🪜', entrance: '📬', basement: '⬇️', attic: '⬆️', courtyard: '🏘️', garden: '🌳', parking: '🅿️',
  laundry: '🧺', bike_storage: '🚲', waste: '🗑️', elevator: '🛗', roof: '🏠', facade: '🧱', other_common: '📍',
};
const ROOMS = ['Bad', 'Küche', 'Wohnzimmer', 'Schlafzimmer', 'Kinderzimmer', 'Flur', 'Balkon', 'WC', 'Abstellraum'];

type Where = { kind: 'unit'; unitId: string; buildingId: string; label: string } | { kind: 'area'; area: CommonArea; buildingId: string };

export function ReportWizard() {
  const { me } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const postId = params.get('post');
  const post = useQuery({ queryKey: ['board-post', postId], queryFn: () => api.get<BoardPostDTO>(`/api/board/${postId}`), enabled: !!postId });

  const tenancies = me!.tenancies;
  const buildings = useMemo(() => [...new Map(tenancies.map((t) => [t.buildingId, t])).values()], [tenancies]);
  const [step, setStep] = useState(0);
  const [buildingId, setBuildingId] = useState(buildings[0]?.buildingId ?? '');
  const [where, setWhere] = useState<Where | null>(tenancies.length === 1 && postId ? { kind: 'unit', unitId: tenancies[0]!.unitId, buildingId: tenancies[0]!.buildingId, label: tenancies[0]!.unitLabel } : null);
  const [category, setCategory] = useState<Category | null>((params.get('category') as Category) || null);
  const [room, setRoom] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [priority, setPriority] = useState<'normal' | 'high' | 'emergency'>('normal');
  const [access, setAccess] = useState(false);
  const [availability, setAvailability] = useState('');
  const [done, setDone] = useState<TicketDetailDTO | null>(null);

  // Bekannte (öffentliche) Schäden im Haus – gegen Doppelmeldungen
  const known = useQuery({
    queryKey: ['tickets', 'public', where?.buildingId ?? buildingId, category],
    queryFn: () => api.get<TicketDTO[]>(`/api/tickets${qs({ scope: 'public', buildingId: where?.buildingId ?? buildingId, category: category ?? undefined, status: 'open' })}`),
    enabled: !!category && step >= 1,
  });
  const similar = (known.data ?? []).filter((t) => !t.isMine);

  const submit = useMutation({
    mutationFn: async () => {
      const t = await api.post<TicketDetailDTO>('/api/tickets', {
        buildingId: where!.buildingId,
        unitId: where!.kind === 'unit' ? where!.unitId : null,
        commonArea: where!.kind === 'area' ? where!.area : null,
        room: where!.kind === 'unit' ? room || null : null,
        category,
        title: title.trim() || `${CATEGORY_LABEL[category!]}${room ? ' – ' + room : ''}`,
        description,
        priority,
        accessPermission: access,
        availability: availability || null,
        boardPostId: postId,
      });
      if (photos.length) return api.upload<TicketDetailDTO>(`/api/tickets/${t.id}/attachments`, photos.map((p) => p.file));
      return t;
    },
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: ['tickets'] });
      void qc.invalidateQueries({ queryKey: ['board'] });
      setDone(t);
    },
  });
  const fe = fieldErrors(submit.error);

  if (!tenancies.length) {
    return <div className="page page--narrow"><div className="banner banner--warn"><span className="banner__icon">🏠</span><div>Ihrem Konto ist aktuell keine Wohnung zugeordnet. Bitte wenden Sie sich an Ihre Hausverwaltung.</div></div></div>;
  }

  if (done) {
    return (
      <div className="page page--narrow stack" style={{ ['--gap' as string]: '18px', textAlign: 'center', paddingTop: 60 }}>
        <div style={{ fontSize: 64 }}>✅</div>
        <h1>Danke, ist angekommen!</h1>
        <p className="muted">Ihre Meldung <b className="mono">#{done.number}</b> liegt bei der Hausverwaltung. Sie werden benachrichtigt, sobald sich etwas tut.</p>
        {priority === 'emergency' && me!.organization.emergencyPhone && (
          <div className="banner banner--danger" style={{ textAlign: 'left' }}><span className="banner__icon">📞</span><div><b>Notfall?</b> Rufen Sie zusätzlich den Notdienst an: <a href={`tel:${me!.organization.emergencyPhone}`}><b>{me!.organization.emergencyPhone}</b></a></div></div>
        )}
        <div className="row" style={{ justifyContent: 'center' }}>
          <Link to={`/tickets/${done.id}`} className="btn btn--primary">Meldung ansehen</Link>
          <Link to="/" className="btn">Zur Startseite</Link>
        </div>
      </div>
    );
  }

  const stepTitles = ['Wo ist das Problem?', 'Worum geht es?', 'Details & Fotos'];
  const hints = category ? EMERGENCY_HINTS[category] : undefined;

  return (
    <div className="page page--narrow stack" style={{ ['--gap' as string]: '18px' }}>
      <div className="row row--between">
        <button className="btn btn--ghost btn--sm" onClick={() => (step === 0 ? nav(-1) : setStep(step - 1))}>← {step === 0 ? 'Abbrechen' : 'Zurück'}</button>
        <span className="subtle">Schritt {step + 1} von 3</span>
      </div>
      <div className="progress" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        {stepTitles.map((s, i) => <div key={s} className={`progress__step ${i < step ? 'done' : i === step ? 'current' : ''}`}><div className="progress__bar" /></div>)}
      </div>
      {post.data && (
        <div className="bundle row"><span style={{ fontSize: 24 }}>🧰</span><div><b>Sammeltermin:</b> {post.data.title}<div className="subtle">Ihre Meldung wird diesem Termin zugeordnet.</div></div></div>
      )}
      <h1>{stepTitles[step]}</h1>

      {step === 0 && (
        <div className="stack" style={{ ['--gap' as string]: '18px' }}>
          {buildings.length > 1 && (
            <div className="tag-cloud">
              {buildings.map((b) => <button key={b.buildingId} className="chip" aria-pressed={buildingId === b.buildingId} onClick={() => setBuildingId(b.buildingId)}>{b.buildingName}</button>)}
            </div>
          )}
          <div>
            <div className="section-title" style={{ marginTop: 0 }}>In meiner Wohnung</div>
            <div className="choices">
              {tenancies.filter((t) => t.buildingId === buildingId).map((t) => (
                <button key={t.unitId} className="choice" aria-pressed={where?.kind === 'unit' && where.unitId === t.unitId}
                  onClick={() => { setWhere({ kind: 'unit', unitId: t.unitId, buildingId: t.buildingId, label: t.unitLabel }); setStep(1); }}>
                  <span className="choice__icon">🏠</span><span className="choice__label">{t.unitLabel}</span><span className="choice__hint">{t.buildingName}</span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="section-title">Im Haus / draußen</div>
            <div className="choices">
              {COMMON_AREAS.map((a) => (
                <button key={a} className="choice" style={{ minHeight: 76 }} aria-pressed={where?.kind === 'area' && where.area === a}
                  onClick={() => { setWhere({ kind: 'area', area: a, buildingId }); setStep(1); }}>
                  <span className="choice__icon">{AREA_ICON[a]}</span><span className="choice__label">{COMMON_AREA_LABEL[a]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="stack" style={{ ['--gap' as string]: '16px' }}>
          <div className="choices">
            {CATEGORIES.map((c) => (
              <button key={c} className="choice" aria-pressed={category === c} onClick={() => setCategory(c)}>
                <span className="choice__icon">{CATEGORY_ICON[c]}</span><span className="choice__label">{CATEGORY_LABEL[c]}</span>
              </button>
            ))}
          </div>
          {category && similar.length > 0 && (
            <div className="card card--warn stack">
              <h3>👀 Ist es vielleicht das hier?</h3>
              <p className="subtle">Diese Schäden sind der Verwaltung schon bekannt. Wenn es dasselbe ist, reicht ein Klick auf „Betrifft mich auch“.</p>
              {similar.map((t) => (
                <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                  <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                  <div className="grow"><div className="list__title">{t.title}</div><div className="list__meta"><StatusBadge status={t.status} tenant /><span>{t.affectedCount} weitere betroffen</span></div></div>
                  <span className="btn btn--sm">Ansehen</span>
                </Link>
              ))}
            </div>
          )}
          {hints && (
            <div className="banner banner--danger">
              <span className="banner__icon">🚨</span>
              <div className="stack" style={{ ['--gap' as string]: '4px' }}>
                <b>Bei akuter Gefahr sofort handeln:</b>
                {hints.map((h) => <div key={h}>• {h}</div>)}
                {me!.organization.emergencyPhone && <div>Notdienst der Verwaltung: <a href={`tel:${me!.organization.emergencyPhone}`}><b>{me!.organization.emergencyPhone}</b></a></div>}
              </div>
            </div>
          )}
          <button className="btn btn--primary btn--lg" disabled={!category} onClick={() => setStep(2)}>Weiter</button>
        </div>
      )}

      {step === 2 && where && category && (
        <form className="stack" style={{ ['--gap' as string]: '16px' }} onSubmit={(e) => { e.preventDefault(); submit.mutate(); }}>
          <div className="card card--flat row" style={{ background: 'var(--surface-2)' }}>
            <span style={{ fontSize: 26 }}>{CATEGORY_ICON[category]}</span>
            <div><b>{CATEGORY_LABEL[category]}</b><div className="subtle">{where.kind === 'unit' ? where.label : COMMON_AREA_LABEL[where.area]}</div></div>
          </div>
          <div className="field">
            <span className="field__label">Fotos – am besten 2: Nahaufnahme + Überblick</span>
            <PhotoPicker photos={photos} onChange={setPhotos} />
          </div>
          {where.kind === 'unit' && (
            <div className="field">
              <span className="field__label">Raum</span>
              <div className="tag-cloud">{ROOMS.map((r) => <button type="button" key={r} className="chip" aria-pressed={room === r} onClick={() => setRoom(room === r ? '' : r)}>{r}</button>)}</div>
            </div>
          )}
          <Field label="Kurz beschrieben" error={fe.title} hint="z. B. „Heizkörper wird nicht warm“">{(id) => <input id={id} className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder={CATEGORY_LABEL[category]} />}</Field>
          <Field label="Was genau ist passiert? (optional)">{(id) => <textarea id={id} className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Seit wann? Wird es schlimmer? Was haben Sie schon versucht?" />}</Field>
          <div className="field">
            <span className="field__label">Wie dringend?</span>
            <div className="choices" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
              {([['normal', '🙂', 'Normal', 'kann warten'], ['high', '⚠️', 'Dringend', 'stört stark'], ['emergency', '🚨', 'Notfall', 'Gefahr/Wasser']] as const).map(([v, i, l, h]) => (
                <button type="button" key={v} className="choice" style={{ minHeight: 80 }} aria-pressed={priority === v} onClick={() => setPriority(v)}>
                  <span className="choice__icon" style={{ fontSize: 22 }}>{i}</span><span className="choice__label">{l}</span><span className="choice__hint">{h}</span>
                </button>
              ))}
            </div>
          </div>
          {where.kind === 'unit' && (
            <div className="card card--flat stack" style={{ background: 'var(--surface-2)' }}>
              <label className="check">
                <input type="checkbox" checked={access} onChange={(e) => setAccess(e.target.checked)} />
                <span><b>Handwerker darf in meiner Abwesenheit rein</b><br /><span className="subtle">mit Schlüssel über die Hausverwaltung/den Hausmeister</span></span>
              </label>
              <Field label="Wann sind Sie gut erreichbar?">{(id) => <input id={id} className="input" value={availability} onChange={(e) => setAvailability(e.target.value)} placeholder="z. B. werktags ab 17 Uhr, Sa vormittags" />}</Field>
            </div>
          )}
          {!!submit.error && <ErrorBox error={submit.error} />}
          <button className="btn btn--accent btn--lg btn--block" disabled={submit.isPending}>{submit.isPending ? (photos.length ? 'Fotos werden hochgeladen …' : 'Wird gesendet …') : 'Meldung absenden'}</button>
          <p className="subtle" style={{ textAlign: 'center' }}>🔒 Ihre Meldung sieht nur die Hausverwaltung.</p>
        </form>
      )}
    </div>
  );
}
