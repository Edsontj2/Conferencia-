import { Link } from 'react-router-dom';
import { addDays, fmtDate } from '../../shared/time';

/** Escala num único menu: abas de segunda a sexta e de sábado e domingo da mesma semana. */
export function EscalaTabs({ monday, active, onLeave }: { monday: string; active: 'semana' | 'fds'; onLeave?: () => boolean }) {
  const sat = addDays(monday, 5);
  const guard = (e: React.MouseEvent) => { if (onLeave && !onLeave()) e.preventDefault(); };
  return (
    <div className="esc-tabs no-print" role="tablist" aria-label="Parte da escala">
      <Link role="tab" aria-selected={active === 'semana'} className={active === 'semana' ? 'on' : ''} to={`/semana?semana=${monday}`} onClick={guard}>
        Segunda a sexta <small>{fmtDate(monday).slice(0, 5)}–{fmtDate(addDays(monday, 4)).slice(0, 5)}</small>
      </Link>
      <Link role="tab" aria-selected={active === 'fds'} className={active === 'fds' ? 'on' : ''} to={`/escala?sabado=${sat}`} onClick={guard}>
        Sábado e domingo <small>{fmtDate(sat).slice(0, 5)}–{fmtDate(addDays(sat, 1)).slice(0, 5)}</small>
      </Link>
    </div>
  );
}
