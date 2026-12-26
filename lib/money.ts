import type {
  EventMemberSummary,
  EventTimeStatus,
  ExpenseWithSplits,
  GroupEvent,
  MemberBalance,
  Settlement,
  SplitInput,
  SuggestedTransfer,
} from './types';

function combineToCents(wholeStr: string, fracStr: string): number | null {
  if (!/^\d+$/.test(wholeStr) || !/^\d{0,2}$/.test(fracStr)) {
    return null;
  }

  const whole = Number(wholeStr);
  const frac = fracStr.length === 0 ? 0 : Number(fracStr.padEnd(2, '0'));

  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) {
    return null;
  }

  const total = whole * 100 + frac;
  if (!Number.isSafeInteger(total) || total < 0) {
    return null;
  }

  return total;
}

/**
 * Convierte un monto ingresado por el usuario a centavos enteros (>= 0).
 * Soporta formato argentino e internacional sin usar punto flotante:
 * - "15.000"     -> 1500000
 * - "15.000,50"  -> 1500050
 * - "15000.50"   -> 1500050
 * - "15000,50"   -> 1500050
 * - "1.250.000"  -> 125000000
 * Devuelve null si el texto es inválido o ambiguo.
 */
export function parseMoneyToCents(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/^\$\s*/, '')
    .replace(/\s+/g, '');

  if (!cleaned || !/^[0-9.,]+$/.test(cleaned)) {
    return null;
  }

  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');

  // Solo dígitos enteros: ej. "15000"
  if (!hasDot && !hasComma) {
    return combineToCents(cleaned, '');
  }

  // Contiene punto y coma: el último separador es el decimal
  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf('.');
    const lastComma = cleaned.lastIndexOf(',');

    if (lastComma > lastDot) {
      // Formato argentino: "15.000,50" o "1.250.000,5"
      const parts = cleaned.split(',');
      if (parts.length !== 2) return null;
      const [intPart, fracPart] = parts;
      if (!/^\d{1,3}(\.\d{3})+$/.test(intPart) || !/^\d{1,2}$/.test(fracPart)) {
        return null;
      }
      return combineToCents(intPart.replace(/\./g, ''), fracPart);
    }

    // Formato internacional: "15,000.50"
    const parts = cleaned.split('.');
    if (parts.length !== 2) return null;
    const [intPart, fracPart] = parts;
    if (!/^\d{1,3}(,\d{3})+$/.test(intPart) || !/^\d{1,2}$/.test(fracPart)) {
      return null;
    }
    return combineToCents(intPart.replace(/,/g, ''), fracPart);
  }

  // Solo comas
  if (hasComma) {
    const parts = cleaned.split(',');
    if (parts.length === 2) {
      const [intPart, fracPart] = parts;
      // Coma decimal argentina: "15000,50" o "15000,5"
      if (/^\d+$/.test(intPart) && /^\d{1,2}$/.test(fracPart)) {
        return combineToCents(intPart, fracPart);
      }
      return null;
    }

    // Múltiples comas como miles: "1,250,000"
    if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      return combineToCents(cleaned.replace(/,/g, ''), '');
    }
    return null;
  }

  // Solo puntos
  const dotParts = cleaned.split('.');
  if (dotParts.length === 2) {
    const [intPart, afterDot] = dotParts;
    // 1 o 2 dígitos después del punto: decimal ("15000.50", "15000.5", "0.50")
    if (/^\d+$/.test(intPart) && /^\d{1,2}$/.test(afterDot)) {
      return combineToCents(intPart, afterDot);
    }
    // 3 dígitos después del punto y parte entera 1..999: miles argentinos ("15.000", "1.500")
    if (/^[1-9]\d{0,2}$/.test(intPart) && /^\d{3}$/.test(afterDot)) {
      return combineToCents(intPart + afterDot, '');
    }
    return null;
  }

  // Múltiples puntos como miles argentinos: "1.250.000"
  if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    return combineToCents(cleaned.replace(/\./g, ''), '');
  }

  return null;
}

/**
 * Formatea centavos enteros como moneda legible en español argentino.
 */
export function formatMoney(cents: number, currency = 'ARS'): string {
  const safeCents = Math.trunc(cents);
  const code = currency || 'ARS';
  const showDecimals = safeCents % 100 !== 0;

  try {
    return new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: showDecimals ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(safeCents / 100);
  } catch {
    return `${code} ${(safeCents / 100).toFixed(showDecimals ? 2 : 0)}`;
  }
}

/**
 * Convierte centavos enteros a texto editable para inputs (ej. "15000" o "15000,50").
 */
export function centsToInputValue(cents: number): string {
  const safeCents = Math.max(0, Math.trunc(cents));
  const whole = Math.floor(safeCents / 100);
  const frac = safeCents % 100;
  if (frac === 0) return String(whole);
  return `${whole},${String(frac).padStart(2, '0')}`;
}

/**
 * Devuelve la fecha de hoy en formato YYYY-MM-DD usando la hora local del dispositivo
 * (sin toISOString, para evitar saltar al día siguiente después de las 21:00 en UTC-3).
 */
export function getTodayLocalISO(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formatea una fecha YYYY-MM-DD a DD/MM sin pasar por Date UTC.
 */
export function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

function parseIsoDateParts(
  isoDate: string
): { year: number; yy: string; month: string; day: string } | null {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return null;
  const [y, m, d] = parts;
  if (!/^\d{4}$/.test(y) || !/^\d{2}$/.test(m) || !/^\d{2}$/.test(d)) {
    return null;
  }
  return {
    year: Number(y),
    yy: y.slice(-2),
    month: m,
    day: d,
  };
}

/**
 * Formatea una fecha o rango YYYY-MM-DD de evento sin pasar por Date UTC.
 * - Sin fecha -> null
 * - Solo inicio (o fin igual al inicio) -> "31/12" (o "31/12/27" si difiere del año actual)
 * - Con rango -> "10/01 – 15/01" (agregando /AA a cada extremo cuyo año difiera del actual)
 */
export function formatEventDateRange(
  eventDate: string | null | undefined,
  endDate?: string | null,
  referenceYear?: number
): string | null {
  if (!eventDate) return null;

  const currentYear = referenceYear ?? new Date().getFullYear();

  const formatSingle = (iso: string): string => {
    const parsed = parseIsoDateParts(iso);
    if (!parsed) return iso;
    return parsed.year === currentYear
      ? `${parsed.day}/${parsed.month}`
      : `${parsed.day}/${parsed.month}/${parsed.yy}`;
  };

  if (!endDate || endDate === eventDate) {
    return formatSingle(eventDate);
  }

  return `${formatSingle(eventDate)} – ${formatSingle(endDate)}`;
}

/**
 * Clasifica un evento comparando strings YYYY-MM-DD contra la fecha local del dispositivo.
 */
export function getEventTimeStatus(
  eventDate: string | null | undefined,
  endDate?: string | null,
  todayStr: string = getTodayLocalISO()
): EventTimeStatus {
  if (!eventDate) return 'undated';
  const effectiveEnd =
    endDate && endDate >= eventDate ? endDate : eventDate;
  if (eventDate <= todayStr && effectiveEnd >= todayStr) {
    return 'ongoing';
  }
  if (eventDate > todayStr) {
    return 'upcoming';
  }
  return 'past';
}

export function isEventActiveStatus(status: EventTimeStatus): boolean {
  return status === 'ongoing' || status === 'upcoming';
}

const EVENT_STATUS_RANK: Record<EventTimeStatus, number> = {
  ongoing: 0,
  upcoming: 1,
  past: 2,
  undated: 3,
};

/**
 * Ordena eventos por prioridad temporal:
 * 1) ongoing (inicio más temprano / fin más temprano primero)
 * 2) upcoming (event_date asc — más próximo primero)
 * 3) past (coalesce(end_date, event_date) desc — más reciente primero)
 * 4) undated (created_at desc)
 */
export function sortEventsByPriority(
  events: GroupEvent[],
  todayStr: string = getTodayLocalISO()
): GroupEvent[] {
  return [...events].sort((a, b) => {
    const statusA = getEventTimeStatus(a.event_date, a.end_date, todayStr);
    const statusB = getEventTimeStatus(b.event_date, b.end_date, todayStr);

    const rankDiff = EVENT_STATUS_RANK[statusA] - EVENT_STATUS_RANK[statusB];
    if (rankDiff !== 0) return rankDiff;

    if (statusA === 'ongoing') {
      const startDiff = (a.event_date ?? '').localeCompare(b.event_date ?? '');
      if (startDiff !== 0) return startDiff;
      const endA = a.end_date ?? a.event_date ?? '';
      const endB = b.end_date ?? b.event_date ?? '';
      const endDiff = endA.localeCompare(endB);
      if (endDiff !== 0) return endDiff;
      return b.created_at.localeCompare(a.created_at);
    }

    if (statusA === 'upcoming') {
      const startDiff = (a.event_date ?? '').localeCompare(b.event_date ?? '');
      if (startDiff !== 0) return startDiff;
      const endA = a.end_date ?? a.event_date ?? '';
      const endB = b.end_date ?? b.event_date ?? '';
      const endDiff = endA.localeCompare(endB);
      if (endDiff !== 0) return endDiff;
      return b.created_at.localeCompare(a.created_at);
    }

    if (statusA === 'past') {
      const endA = a.end_date ?? a.event_date ?? '';
      const endB = b.end_date ?? b.event_date ?? '';
      const endDiff = endB.localeCompare(endA);
      if (endDiff !== 0) return endDiff;
      const startDiff = (b.event_date ?? '').localeCompare(a.event_date ?? '');
      if (startDiff !== 0) return startDiff;
      return b.created_at.localeCompare(a.created_at);
    }

    return b.created_at.localeCompare(a.created_at);
  });
}

/**
 * Formatea un timestamp ISO (ej. settled_at) en formato corto local DD/MM.
 */
export function formatTimestampDate(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return isoTimestamp;
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}`;
}

/**
 * Formatea un timestamp ISO en fecha y hora local DD/MM · HH:mm.
 */
export function formatTimestampDateTime(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return isoTimestamp;
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const hours = String(parsed.getHours()).padStart(2, '0');
  const minutes = String(parsed.getMinutes()).padStart(2, '0');
  return `${day}/${month} · ${hours}:${minutes}`;
}

/**
 * Divide un monto entero en centavos en partes iguales entre los integrantes elegidos.
 * Reparte los centavos sobrantes (+1 centavo a los primeros N) para que la suma sea exacta
 * y la diferencia máxima entre integrantes sea como mucho 1 centavo.
 */
export function splitEqually(
  amountCents: number,
  memberIds: string[]
): SplitInput[] {
  const uniqueIds = Array.from(new Set(memberIds));
  if (uniqueIds.length === 0) return [];

  const total = Math.max(0, Math.trunc(amountCents));
  const base = Math.floor(total / uniqueIds.length);
  const remainder = total - base * uniqueIds.length;

  return uniqueIds.map((member_id, index) => ({
    member_id,
    owed_cents: base + (index < remainder ? 1 : 0),
  }));
}

/**
 * Calcula en centavos enteros cuánto pagó y cuál fue su parte para cada integrante
 * que participó en al menos un gasto del subconjunto indicado (pagó > 0 o split > 0).
 */
export function calculateEventMemberSummaries(
  expenses: ExpenseWithSplits[]
): EventMemberSummary[] {
  const map = new Map<string, EventMemberSummary>();

  function getOrCreate(memberId: string): EventMemberSummary {
    let entry = map.get(memberId);
    if (!entry) {
      entry = {
        member_id: memberId,
        paid_cents: 0,
        owed_cents: 0,
      };
      map.set(memberId, entry);
    }
    return entry;
  }

  for (const expense of expenses) {
    const amount = Math.trunc(expense.amount_cents);
    if (amount > 0) {
      getOrCreate(expense.paid_by_member_id).paid_cents += amount;
    }

    for (const split of expense.splits) {
      const owed = Math.trunc(split.owed_cents);
      if (owed > 0) {
        getOrCreate(split.member_id).owed_cents += owed;
      }
    }
  }

  return Array.from(map.values()).filter(
    (entry) => entry.paid_cents > 0 || entry.owed_cents > 0
  );
}

/**
 * Calcula el balance neto de cada integrante en centavos enteros.
 * - net_cents > 0: está a favor (le deben plata)
 * - net_cents < 0: debe plata
 * - net_cents === 0: está al día
 */
export function calculateBalances(
  memberIds: string[],
  expenses: ExpenseWithSplits[],
  settlements: Settlement[]
): MemberBalance[] {
  const map = new Map<string, MemberBalance>();

  function getOrCreate(memberId: string): MemberBalance {
    let entry = map.get(memberId);
    if (!entry) {
      entry = {
        member_id: memberId,
        paid_cents: 0,
        owed_cents: 0,
        sent_cents: 0,
        received_cents: 0,
        net_cents: 0,
      };
      map.set(memberId, entry);
    }
    return entry;
  }

  for (const id of memberIds) {
    getOrCreate(id);
  }

  for (const expense of expenses) {
    const payer = getOrCreate(expense.paid_by_member_id);
    payer.paid_cents += Math.trunc(expense.amount_cents);

    for (const split of expense.splits) {
      const participant = getOrCreate(split.member_id);
      participant.owed_cents += Math.trunc(split.owed_cents);
    }
  }

  for (const settlement of settlements) {
    const amount = Math.trunc(settlement.amount_cents);
    const sender = getOrCreate(settlement.from_member_id);
    const receiver = getOrCreate(settlement.to_member_id);
    sender.sent_cents += amount;
    receiver.received_cents += amount;
  }

  const results: MemberBalance[] = [];
  for (const entry of map.values()) {
    entry.net_cents =
      entry.paid_cents - entry.owed_cents + (entry.sent_cents - entry.received_cents);
    results.push(entry);
  }

  return results;
}

/**
 * Calcula una lista reducida de transferencias sugeridas para dejar todos los saldos en 0.
 * Primero empareja montos exactos y luego resuelve por mayor deudor con mayor acreedor.
 */
export function calculateMinimumTransfers(
  balances: MemberBalance[]
): SuggestedTransfer[] {
  const debtors = balances
    .filter((b) => b.net_cents < 0)
    .map((b) => ({ member_id: b.member_id, remaining: -Math.trunc(b.net_cents) }));

  const creditors = balances
    .filter((b) => b.net_cents > 0)
    .map((b) => ({ member_id: b.member_id, remaining: Math.trunc(b.net_cents) }));

  const transfers: SuggestedTransfer[] = [];

  const sortDesc = (
    a: { member_id: string; remaining: number },
    b: { member_id: string; remaining: number }
  ) => b.remaining - a.remaining || a.member_id.localeCompare(b.member_id);

  debtors.sort(sortDesc);
  creditors.sort(sortDesc);

  // 1) Emparejar deudas y créditos exactamente iguales (reduce transferencias innecesarias)
  for (const debtor of debtors) {
    if (debtor.remaining <= 0) continue;
    const exactCreditor = creditors.find(
      (c) => c.remaining === debtor.remaining
    );
    if (exactCreditor) {
      transfers.push({
        from_member_id: debtor.member_id,
        to_member_id: exactCreditor.member_id,
        amount_cents: debtor.remaining,
      });
      debtor.remaining = 0;
      exactCreditor.remaining = 0;
    }
  }

  // 2) Greedy: el mayor deudor le paga al mayor acreedor hasta saldar todo
  while (true) {
    debtors.sort(sortDesc);
    creditors.sort(sortDesc);

    const debtor = debtors[0];
    const creditor = creditors[0];

    if (!debtor || !creditor || debtor.remaining <= 0 || creditor.remaining <= 0) {
      break;
    }

    const amount = Math.min(debtor.remaining, creditor.remaining);
    transfers.push({
      from_member_id: debtor.member_id,
      to_member_id: creditor.member_id,
      amount_cents: amount,
    });

    debtor.remaining -= amount;
    creditor.remaining -= amount;
  }

  return transfers;
}
