import { normalizeCompetenceKey } from '../../core/dates.js';
import { roundCurrency } from '../../core/money.js';
import { calcularDSRHoraExtra } from '../../domain/dsr.js';
import { getHourEntryCompetence, getHourEntryType } from '../selectors/hourControlFilters.js';

// Grafico "Horas extras x valor recebido".
// Cada ponto e a competencia de PAGAMENTO do lancamento (campo competence). A hora extra
// foi trabalhada no mes anterior, que e tambem o calendario usado no DSR. Por isso cada
// linha traz as duas datas: paidCompetence e workedCompetence.

export const OVERTIME_CHART_DEFAULT_MONTHS = 12;

// Faixas de hora extra mostradas separadas no grafico. Percentual fora delas cai em "outros".
export const OVERTIME_PERCENT_BANDS = ['60', '110', '150'];
export const OVERTIME_OTHER_BAND = 'outros';

function emptyBands() {
  return Object.fromEntries([...OVERTIME_PERCENT_BANDS, OVERTIME_OTHER_BAND].map((band) => [band, { minutes: 0, amount: 0 }]));
}

export function getOvertimeBand(record = {}) {
  const raw = Number(record.overtime_percentage ?? record.overtimePercentage ?? record.percentualUsado ?? record.percentual);
  if (!Number.isFinite(raw) || raw <= 0) return OVERTIME_OTHER_BAND;
  const percent = Math.round((raw > 1 ? raw : raw * 100) * 100) / 100;
  const band = String(percent);
  return OVERTIME_PERCENT_BANDS.includes(band) ? band : OVERTIME_OTHER_BAND;
}

function number(value = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function shiftCompetence(competence = '', offset = 0) {
  const normalized = normalizeCompetenceKey(competence);
  const [year, month] = String(normalized || '').split('-').map(Number);
  if (!year || !month) return '';
  const date = new Date(year, month - 1 + offset, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function getWorkedCompetence(paidCompetence = '') {
  return shiftCompetence(paidCompetence, -1);
}

function overtimeMinutes(record = {}) {
  if (Number.isInteger(record.net_minutes)) return record.net_minutes;
  if (Number.isInteger(record.netMinutes)) return record.netMinutes;
  return Math.round(number(record.quantidadeHoras ?? record.hours_quantity ?? record.hoursQuantity) * 60);
}

function overtimeAmount(record = {}) {
  return number(record.valorTotalCalculado ?? record.financial_total ?? record.amount);
}

function isOvertime(record = {}) {
  return record?.type === 'controle_horas' && getHourEntryType(record) === 'Hora Extra' && record.archived !== true;
}

function defaultCalculateDsr({ paidCompetence = '', totalHoraExtra = 0 } = {}) {
  return calcularDSRHoraExtra({ competencia: getWorkedCompetence(paidCompetence), totalHoraExtra }).dsr;
}

export function listOvertimePeople(records = []) {
  const people = new Set();
  (Array.isArray(records) ? records : []).forEach((record) => {
    if (isOvertime(record) && record.person) people.add(record.person);
  });
  return [...people].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

/**
 * Monta as linhas do grafico mensal de horas extras.
 * @param {object} input
 * @param {Array} input.records registros do usuario (so controle_horas do tipo Hora Extra entram)
 * @param {string} input.endCompetence ultima competencia de pagamento exibida (AAAA-MM)
 * @param {string} [input.person] filtra uma pessoa; vazio soma todas
 * @param {number} [input.months] tamanho da janela (padrao 12)
 * @param {Function} [input.calculateDsr] ({ person, paidCompetence, totalHoraExtra }) => numero
 */
export function buildOvertimeMonthlyChart(input = {}) {
  const records = Array.isArray(input.records) ? input.records : [];
  const months = Math.max(1, Math.trunc(number(input.months) || OVERTIME_CHART_DEFAULT_MONTHS));
  const person = String(input.person || '');
  const calculateDsr = typeof input.calculateDsr === 'function' ? input.calculateDsr : defaultCalculateDsr;
  const overtimeRecords = records.filter((record) => isOvertime(record) && (!person || record.person === person));

  const latestCompetence = overtimeRecords.reduce((latest, record) => {
    const competence = getHourEntryCompetence(record);
    return competence > latest ? competence : latest;
  }, '');
  const endCompetence = normalizeCompetenceKey(input.endCompetence || '') || latestCompetence;
  if (!endCompetence) return { rows: [], totals: emptyTotals(), hasData: false, person, endCompetence: '' };

  const competenceWindow = [];
  for (let offset = months - 1; offset >= 0; offset -= 1) competenceWindow.push(shiftCompetence(endCompetence, -offset));
  const windowSet = new Set(competenceWindow);

  // soma por competencia e pessoa: o DSR e calculado por pessoa, como na entrada consolidada
  const buckets = new Map();
  overtimeRecords.forEach((record) => {
    const competence = getHourEntryCompetence(record);
    if (!windowSet.has(competence)) return;
    const key = `${competence}|${record.person || ''}`;
    if (!buckets.has(key)) buckets.set(key, { competence, person: record.person || '', minutes: 0, amount: 0, count: 0, bands: emptyBands() });
    const bucket = buckets.get(key);
    const minutes = overtimeMinutes(record);
    const amount = overtimeAmount(record);
    bucket.minutes += minutes;
    bucket.amount += amount;
    bucket.count += 1;
    // Sabado/feriado grava a divisao (110% ate 8h, 150% no excedente): cada parte vai para a sua faixa.
    const segments = Array.isArray(record.overtime_breakdown) ? record.overtime_breakdown.filter((segment) => number(segment?.minutes) > 0 || number(segment?.quantity) > 0) : [];
    if (segments.length) {
      segments.forEach((segment) => {
        const band = bucket.bands[getOvertimeBand({ overtime_percentage: segment.percentage })];
        band.minutes += Number.isInteger(segment.minutes) ? segment.minutes : Math.round(number(segment.quantity) * 60);
        band.amount += number(segment.total);
      });
    } else {
      const band = bucket.bands[getOvertimeBand(record)];
      band.minutes += minutes;
      band.amount += amount;
    }
  });

  const byCompetence = new Map(competenceWindow.map((competence) => [competence, {
    paidCompetence: competence,
    workedCompetence: getWorkedCompetence(competence),
    minutes: 0,
    hours: 0,
    overtimeAmount: 0,
    dsrAmount: 0,
    totalReceived: 0,
    entriesCount: 0,
    bands: emptyBands()
  }]));

  buckets.forEach((bucket) => {
    const row = byCompetence.get(bucket.competence);
    const amount = roundCurrency(bucket.amount);
    const dsr = amount > 0
      ? roundCurrency(number(calculateDsr({ person: bucket.person, paidCompetence: bucket.competence, totalHoraExtra: amount })))
      : 0;
    row.minutes += bucket.minutes;
    row.overtimeAmount = roundCurrency(row.overtimeAmount + amount);
    row.dsrAmount = roundCurrency(row.dsrAmount + dsr);
    row.entriesCount += bucket.count;
    Object.entries(bucket.bands).forEach(([key, value]) => {
      row.bands[key].minutes += value.minutes;
      row.bands[key].amount = roundCurrency(row.bands[key].amount + roundCurrency(value.amount));
    });
  });

  let rows = competenceWindow.map((competence) => {
    const row = byCompetence.get(competence);
    Object.values(row.bands).forEach((band) => { band.hours = roundCurrency(band.minutes / 60); });
    return {
      ...row,
      hours: roundCurrency(row.minutes / 60),
      totalReceived: roundCurrency(row.overtimeAmount + row.dsrAmount)
    };
  });

  // tira os meses vazios do inicio para o grafico comecar no primeiro mes com hora extra
  const firstWithData = rows.findIndex((row) => row.entriesCount > 0);
  rows = firstWithData < 0 ? [] : rows.slice(firstWithData);

  const totals = rows.reduce((acc, row) => ({
    minutes: acc.minutes + row.minutes,
    hours: roundCurrency((acc.minutes + row.minutes) / 60),
    overtimeAmount: roundCurrency(acc.overtimeAmount + row.overtimeAmount),
    dsrAmount: roundCurrency(acc.dsrAmount + row.dsrAmount),
    totalReceived: roundCurrency(acc.totalReceived + row.totalReceived),
    bands: Object.fromEntries(Object.entries(acc.bands).map(([key, value]) => {
      const minutes = value.minutes + row.bands[key].minutes;
      return [key, { minutes, hours: roundCurrency(minutes / 60), amount: roundCurrency(value.amount + row.bands[key].amount) }];
    }))
  }), emptyTotals());

  return {
    rows,
    totals: {
      ...totals,
      averagePerHour: totals.hours > 0 ? roundCurrency(totals.totalReceived / totals.hours) : 0
    },
    hasData: rows.length > 0,
    person,
    endCompetence
  };
}

function emptyTotals() {
  const bands = emptyBands();
  Object.values(bands).forEach((band) => { band.hours = 0; });
  return { minutes: 0, hours: 0, overtimeAmount: 0, dsrAmount: 0, totalReceived: 0, averagePerHour: 0, bands };
}
