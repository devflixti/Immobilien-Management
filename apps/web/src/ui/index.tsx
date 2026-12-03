import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  PRIORITY_LABEL,
  TICKET_STATUS_LABEL,
  TICKET_STATUS_TENANT,
  type Priority,
  type TicketStatus,
} from '@hauslotse/shared';
import { shrinkImage } from '../lib/format';

// ------------------------------------------------------------------ Toast
type Toast = { id: number; text: string; kind: 'ok' | 'error' };
const ToastCtx = createContext<(text: string, kind?: 'ok' | 'error') => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { id, text, kind }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'toast--error' : ''}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ------------------------------------------------------------------ Modal
export function Modal({ title, onClose, children, footer, wide, className = '' }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal--wide' : ''} ${className}`} role="dialog" aria-modal="true" ref={ref}>
        <div className="modal__head">
          <h2>{title}</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Schließen">✕</button>
        </div>
        {children}
        {footer && <div className="modal__foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay lightbox" onClick={onClose} role="dialog" aria-label="Foto">
      <img src={src} alt="Foto in voller Größe" />
    </div>
  );
}

// ------------------------------------------------------------------ Formular
export function Field({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <span className="field__error">{error}</span> : hint ? <span className="field__hint">{hint}</span> : null}
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Status
const STATUS_CLASS: Record<TicketStatus, string> = {
  new: 'badge--new', acknowledged: 'badge--open', scheduled: 'badge--open', in_progress: 'badge--open', waiting: 'badge--open',
  resolved: 'badge--done', closed: 'badge--done', rejected: '',
};
export function StatusBadge({ status, tenant }: { status: TicketStatus; tenant?: boolean }) {
  return (
    <span className={`badge ${STATUS_CLASS[status]}`}>
      <span className="dot" />
      {tenant ? TICKET_STATUS_TENANT[status] : TICKET_STATUS_LABEL[status]}
    </span>
  );
}
export function PriorityBadge({ priority }: { priority: Priority }) {
  if (priority === 'normal') return null;
  return <span className={`badge ${priority === 'emergency' ? 'badge--emergency' : priority === 'high' ? 'badge--accent' : ''}`}>{priority === 'emergency' ? '🚨 ' : ''}{PRIORITY_LABEL[priority]}</span>;
}

export function Spinner() {
  return <div className="spinner" role="progressbar" aria-label="Lädt" />;
}
export function Loading() {
  return <div className="center"><Spinner /></div>;
}
export function Empty({ icon = '📭', title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty__icon">{icon}</div>
      <h3>{title}</h3>
      {children && <div className="subtle" style={{ marginTop: 6 }}>{children}</div>}
    </div>
  );
}
export function ErrorBox({ error }: { error: unknown }) {
  return <div className="banner banner--danger"><span className="banner__icon">⚠️</span><div>{(error as Error)?.message ?? 'Fehler'}</div></div>;
}

// ------------------------------------------------------------------ Fotoauswahl mit Kamera
export interface PickedPhoto { file: Blob; url: string }
export function PhotoPicker({ photos, onChange, max = 8 }: { photos: PickedPhoto[]; onChange: (p: PickedPhoto[]) => void; max?: number }) {
  const cam = useRef<HTMLInputElement>(null);
  const lib = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function add(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    const next = [...photos];
    for (const f of Array.from(list).slice(0, max - photos.length)) {
      const small = await shrinkImage(f);
      next.push({ file: small, url: URL.createObjectURL(small) });
    }
    onChange(next);
    setBusy(false);
  }
  return (
    <div className="stack" style={{ ['--gap' as string]: '10px' }}>
      <div className="photos">
        {photos.map((p, i) => (
          <div key={p.url} className="photo">
            <img src={p.url} alt={`Foto ${i + 1}`} />
            <button type="button" className="photo__remove" aria-label="Foto entfernen" onClick={() => { URL.revokeObjectURL(p.url); onChange(photos.filter((x) => x !== p)); }}>✕</button>
          </div>
        ))}
        {photos.length < max && (
          <>
            <button type="button" className="photo photo--add" onClick={() => cam.current?.click()} disabled={busy}>
              <div><span>📷</span>Foto aufnehmen</div>
            </button>
            <button type="button" className="photo photo--add" onClick={() => lib.current?.click()} disabled={busy}>
              <div><span>🖼️</span>Aus Galerie</div>
            </button>
          </>
        )}
      </div>
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
      <input ref={lib} type="file" accept="image/*" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
      <span className="field__hint">🔒 Standort- und Kameradaten werden beim Hochladen automatisch aus den Fotos entfernt.</span>
    </div>
  );
}

export function useConfirm() {
  return (text: string) => window.confirm(text);
}
