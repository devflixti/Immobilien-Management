import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CATEGORY_ICON, COMMON_AREA_LABEL, type TicketDTO } from '@hauslotse/shared';
import { api, qs } from '../../lib/api';
import { relTime } from '../../lib/format';
import { Empty, ErrorBox, Loading, Seg, StatusBadge } from '../../ui';

export function TenantTickets() {
  const [scope, setScope] = useState<'mine' | 'public'>('mine');
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const q = useQuery({ queryKey: ['tickets', scope, status], queryFn: () => api.get<TicketDTO[]>(`/api/tickets${qs({ scope, status })}`) });
  return (
    <div className="page page--narrow">
      <div className="page__head">
        <div><h1>Meldungen</h1><p className="muted">Ihre Meldungen und bekannte Schäden im Haus.</p></div>
        <Link to="/report" className="btn btn--accent">+ Melden</Link>
      </div>
      <div className="filters">
        <Seg value={scope} onChange={setScope} options={[{ value: 'mine', label: 'Meine' }, { value: 'public', label: 'Im Haus bekannt' }]} />
        <Seg value={status} onChange={setStatus} options={[{ value: 'open', label: 'Offen' }, { value: 'all', label: 'Alle' }]} />
      </div>
      <div className="card">
        {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.length === 0 ? (
          <Empty icon={scope === 'mine' ? '📭' : '🏡'} title={scope === 'mine' ? 'Keine Meldungen' : 'Keine bekannten Schäden'}>
            {scope === 'mine' ? 'Etwas kaputt? Tippen Sie auf „Melden“.' : 'Im Haus ist gerade nichts öffentlich gemeldet.'}
          </Empty>
        ) : (
          <div className="list">
            {q.data!.map((t) => (
              <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                <div className="grow">
                  <div className="list__title">{t.title}</div>
                  <div className="list__meta">
                    <StatusBadge status={t.status} tenant />
                    <span>#{t.number}</span>
                    <span>{t.unitLabel ?? (t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : '')}</span>
                    <span>{relTime(t.updatedAt)}</span>
                    {!t.isMine && t.affectedCount > 0 && <span>🙋 {t.affectedCount}</span>}
                  </div>
                </div>
                {t.attachmentCount > 0 && <span className="subtle">📷 {t.attachmentCount}</span>}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
