export type Role = 'motorista' | 'cobrador';
export type AssignRole = 'driver' | 'conductor';
export type ScheduleStatus = 'rascunho' | 'confirmada' | 'cancelada';
export type Weekday = 0 | 6; // 0 = domingo, 6 = sábado (escala de fim de semana)
/** Dia do serviço-modelo: 0 domingo … 6 sábado; 8 = todos os dias úteis (segunda a sexta). */
export type ServiceDay = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8;
export const WEEKDAYS_ALL = 8;
export type Regime = '6x1' | '5x2';

export interface Person {
  id: number;
  name: string;
  role: Role;
  shiftName: string;
  availStart: string; // HH:MM
  availEnd: string; // HH:MM (pode ser menor que o início: atravessa a meia-noite)
  whatsapp: string | null;
  active: boolean;
  /** Cargo/função descritivo (ex.: Motorista, Cobrador, Folguista). */
  cargo?: string;
  /** Folgas fixas: dias da semana (0 domingo … 6 sábado). */
  daysOff?: number[];
  /** Quinzena: trabalha de segunda a sexta em jornada dupla (manhã + tarde) nos serviços preferenciais. */
  quinzena?: boolean;
  /** Último dia da quinzena (AAAA-MM-DD); vazio = sem data final. */
  quinzenaUntil?: string | null;
  /** Folguista: sem serviço fixo; cobre as vagas que sobram na escala. */
  folguista?: boolean;
  /** Férias: primeiro e último dia (AAAA-MM-DD); não é escalada nesse período. */
  feriasDe?: string | null;
  feriasAte?: string | null;
  /** Outros nomes da mesma pessoa (cadastros ligados); usados para reconhecer o nome em escalas importadas. */
  aliases?: string[];
  prefAmServiceId?: number | null;
  prefPmServiceId?: number | null;
}

export interface ShiftDef { name: string; start: string; end: string }

export interface Line {
  id: number;
  code: string;
  description: string | null;
  active: boolean;
}

export interface Bus {
  id: number;
  fleetNumber: string;
  plate: string;
  active: boolean;
}

export interface Service {
  id: number;
  weekday: ServiceDay;
  /** Número do serviço/tabela (ex.: 10). */
  code?: string;
  lineId: number;
  busId: number | null; // null = carro a definir
  startTime: string;
  endTime: string;
  shiftName: string;
  active: boolean;
}

export interface Recipient {
  id: number;
  name: string;
  phone: string;
}

export interface Settings {
  companyName: string;
  maxServicesPerDay: number;
  /** Permite a mesma pessoa no sábado e no domingo do mesmo fim de semana (padrão: não — um dia por fim de semana). */
  allowBothDays?: boolean;
  /** Completa as vagas com pessoas fora do próprio turno (dobra) quando faltar gente; vira aviso, não bloqueio. */
  allowOutsideShift?: boolean;
  /** Regime de trabalho: 6x1 (6 dias, 1 folga) ou 5x2 (5 dias, 2 folgas). */
  regime?: Regime;
  /** Jornada diária de referência em horas (acima disso conta hora extra). */
  dailyHours?: number;
  /** Turnos configuráveis (nome e janela de horário). */
  shifts?: ShiftDef[];
  /** Modelo da OpenAI usado pelo assistente. */
  aiModel?: string;
  /** Instruções permanentes do assistente (usadas também na escala automática de segunda-feira). */
  aiRules?: string;
  /** Gera automaticamente a escala da semana toda segunda-feira. */
  autoWeekly?: boolean;
  /**
   * Alternância no fim de semana: quem trabalhou num sábado não trabalha no sábado seguinte (idem domingo).
   * Desligada = a escala repete a anterior quando nada muda.
   */
  weekendAlternation?: boolean;
}

/** Ocorrência de uma pessoa: ausência (falta, atestado, férias) ou sobra (não trabalha num dia e dobra em outro). */
export type OccurrenceKind = 'ausencia' | 'sobra';
export interface Occurrence {
  id: number;
  personId: number;
  personName: string;
  kind: OccurrenceKind;
  /** Primeiro e último dia sem trabalhar (na sobra, o dia da folga). */
  dateFrom: string;
  dateTo: string;
  /** Sobra: dia em que a pessoa dobra (faz dois serviços). */
  doubleDate: string | null;
  note: string;
}
/** Ocorrências indexadas: quem não trabalha em que dia e quem dobra em que dia. */
export interface OccurrenceIndex { off: Map<number, Set<string>>; double: Map<number, Set<string>> }

/**
 * Um registro da escala (uma vaga = um serviço com motorista e cobrador).
 * Os campos *Name/*Code/*Fleet/*Plate são cópias (snapshot) dos cadastros no momento
 * em que a escala foi salva, para preservar o histórico mesmo após alterações.
 */
export interface Entry {
  id: string;
  date: string; // YYYY-MM-DD (data de INÍCIO do serviço)
  serviceId: number | null;
  lineId: number | null;
  lineCode: string;
  lineDescription: string | null;
  busId: number | null;
  busFleet: string;
  busPlate: string;
  startTime: string;
  endTime: string;
  shiftName: string;
  driverId: number | null;
  driverName: string;
  conductorId: number | null;
  conductorName: string;
}

export interface Schedule {
  id: number;
  saturday: string;
  status: ScheduleStatus;
  version: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  entries: Entry[];
}

/** Participação em outra escala CONFIRMADA (usada na regra de alternância semanal). */
export interface ConfirmedWork {
  personId: number;
  date: string;
  scheduleId: number;
}

export interface HistoryMissing {
  saturday: boolean;
  sunday: boolean;
}

export type IssueSeverity = 'error' | 'incomplete' | 'warning';

export interface Issue {
  code: string;
  severity: IssueSeverity; // error: bloqueia salvar; incomplete: bloqueia confirmar; warning: informativo
  message: string;
  entryId?: string;
  role?: AssignRole;
}

export const ROLE_LABEL: Record<Role, string> = { motorista: 'Motorista', cobrador: 'Cobrador' };
export const STATUS_LABEL: Record<ScheduleStatus, string> = {
  rascunho: 'Rascunho',
  confirmada: 'Confirmada',
  cancelada: 'Cancelada',
};
export const roleOf = (r: AssignRole): Role => (r === 'driver' ? 'motorista' : 'cobrador');

/* ---------- Escala semanal (segunda a sexta) ---------- */
export interface WeekEntry {
  id: string;
  date: string;
  serviceId: number | null;
  seq: string;
  lineCode: string;
  busFleet: string;
  startTime: string;
  endTime: string;
  shiftName: string;
  driverId: number | null;
  driverName: string;
  conductorId: number | null;
  conductorName: string;
  /** Fixado pelo usuário/assistente: o gerador não muda e regras de turno viram só aviso. */
  pinned?: boolean;
  note?: string;
}

export interface WeekSchedule {
  id: number;
  monday: string;
  status: ScheduleStatus;
  version: number;
  source: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  confirmedAt: string | null;
  entries: WeekEntry[];
}

/** Pedido de fixação (do usuário ou do assistente): pessoa X no serviço/linha/horário Y nos dias Z. */
export interface WeekPin {
  personId: number;
  role?: AssignRole;
  dates: string[];
  serviceId?: number | null;
  lineCode?: string;
  startTime?: string;
  endTime?: string;
}

export const SERVICE_DAY_LABEL: Record<number, string> = {
  0: 'Domingo', 1: 'Segunda', 2: 'Terça', 3: 'Quarta', 4: 'Quinta', 5: 'Sexta', 6: 'Sábado', 8: 'Dias úteis (seg–sex)',
};
/** O serviço-modelo vale para este dia da semana? */
export const serviceRunsOn = (weekday: number, wd: number) => weekday === wd || (weekday === 8 && wd >= 1 && wd <= 5);
