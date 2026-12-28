import { normalizeCompetenceKey } from '../core/dates.js';
import { roundCurrency } from '../core/money.js';
import { calcularDSRHoraExtra } from '../domain/dsr.js';

// Versao global (window.calcularDSRHoraExtra) usada pelo legado e pelo Dashboard.
// Diferente da funcao de dominio, recebe a competencia de PAGAMENTO e a pessoa:
// soma as horas extras lancadas na competencia e usa o calendario do mes anterior
// (mes trabalhado). Sem isso, o bridge sobrescrevia a versao legada e o DSR saia zerado.

export function getPreviousCompetenceKey(competencia = '') {
  const normalized = normalizeCompetenceKey(competencia);
  const [year, month] = normalized.split('-').map(Number);
  if (!year || !month) return normalized;
  const previous = new Date(year, month - 2, 1);
  return `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
}

function isHourExtraRecord(record = {}) {
  return record?.type === 'controle_horas' &&
    (record.hour_entry_type === 'Hora Extra' || record.hour_control_type === 'Hora Extra');
}

export function sumHourExtraForDsr(records = [], person = '', competencia = '', getTotal = null) {
  const normalized = normalizeCompetenceKey(competencia);
  if (!normalized) return 0;
  return roundCurrency((Array.isArray(records) ? records : [])
    .filter((record) =>
      isHourExtraRecord(record) &&
      (!person || record.person === person) &&
      normalizeCompetenceKey(record.competence) === normalized
    )
    .reduce((sum, record) => {
      const value = typeof getTotal === 'function'
        ? getTotal(record)
        : record.financial_total || record.valorTotalCalculado || record.amount || 0;
      return sum + (Number(value) || 0);
    }, 0));
}

export function calcularDSRHoraExtraCompat({
  person = '',
  competencia = '',
  totalHoraExtra = null,
  incluirLancamentoAtual = 0,
  records,
  holidayDates,
  target = globalThis
} = {}) {
  const paidCompetence = normalizeCompetenceKey(competencia || target?.thisMonth || '');
  const competenciaCalendario = getPreviousCompetenceKey(paidCompetence);
  const baseTotal = totalHoraExtra === null || totalHoraExtra === undefined
    ? sumHourExtraForDsr(
      records ?? target?.allRecords ?? [],
      person,
      paidCompetence,
      typeof target?.getHourControlRecordFinancialTotal === 'function' ? target.getHourControlRecordFinancialTotal : null
    )
    : Number(totalHoraExtra) || 0;
  const holidays = holidayDates ?? (
    typeof target?.getHolidayDatesForCompetence === 'function'
      ? target.getHolidayDatesForCompetence(competenciaCalendario)
      : []
  );
  const result = calcularDSRHoraExtra({
    competencia: competenciaCalendario,
    totalHoraExtra: baseTotal,
    incluirLancamentoAtual,
    holidayDates: Array.isArray(holidays) ? holidays : []
  });
  return { ...result, competenciaCalendario };
}
