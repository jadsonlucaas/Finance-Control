/**
 * Resumo mensal calculado pelo Dashboard (users/{uid}/monthly_snapshots/{AAAA-MM}).
 *
 * O Dashboard e o unico lugar que calcula a renda do mes (salario do historico,
 * quinzena, horas extras com DSR, INSS/IRRF) e as regras percentuais virtuais.
 * Nada disso vira lancamento no banco, entao a API do WhatsApp nao enxerga.
 * Este resumo grava os mesmos totais da tela para o assistente poder fazer
 * diagnostico e projecao sem repetir o calculo de impostos.
 *
 * Funcoes puras: recebem as entradas e saidas que o read model do Dashboard ja
 * montou para um mes e devolvem o documento a gravar.
 */
import { roundCurrency } from '../core/money.js';

export const MONTHLY_SNAPSHOTS_COLLECTION = 'monthly_snapshots';
export const MONTHLY_SNAPSHOT_SCHEMA_VERSION = 1;
/** Meses antes e depois do mes atual que o Dashboard mantem gravados. */
export const MONTHLY_SNAPSHOT_WINDOW = Object.freeze({ past: 3, future: 12 });
export const MONTHLY_SNAPSHOT_MAX_CATEGORIES = 40;

const COMPETENCE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? roundCurrency(number) : 0;
}

function amountOf(record) {
  return Math.abs(money(record?.amount));
}

export function isInstallmentExpense(record = {}) {
  return record.is_installment === true || Number(record.total_installments) > 1;
}

export function isPercentageRuleExpense(record = {}) {
  // Ocorrencia virtual montada direto da regra (sem buildPercentageExitRecord) traz o percentual.
  return record.generated_percentage_rule === true
    || (record.virtual === true && record.percentage !== undefined && record.percentage !== null);
}

export function isFixedExpense(record = {}) {
  const macro = String(record.macro_category || '').trim().toUpperCase();
  return macro === 'FIXO'
    || Boolean(record.recurrence_series_id)
    || (Boolean(record.recurrence) && String(record.recurrence).toLowerCase() !== 'nenhuma');
}

/** Tipo da saida para o planejamento: regra percentual > parcela > fixa > variavel. */
export function classifyExpense(record = {}) {
  if (isPercentageRuleExpense(record)) return 'regras_percentuais';
  if (isInstallmentExpense(record)) return 'parcelas';
  if (isFixedExpense(record)) return 'fixas';
  return 'variaveis';
}

function categoryOf(record = {}) {
  const name = String(record.category_name || record.subcategory || '').trim();
  return (name || 'Sem categoria').slice(0, 80);
}

function summarizeIncomes(incomes = []) {
  // O read model divide cada entrada consolidada em duas visoes (inicio do mes e
  // quinzena). O liquido soma as visoes, como o card "Entradas"; os valores brutos
  // vem uma vez por pessoa, da entrada consolidada.
  const seen = new Set();
  const result = {
    total: 0,
    salario_bruto: 0,
    horas_extras: 0,
    outros_proventos: 0,
    inss: 0,
    irrf: 0,
    outros_descontos: 0
  };
  incomes.forEach((entry) => {
    if (!entry) return;
    result.total += money(entry.cardLiquido ?? entry.liquido ?? entry.amount);
    if (entry.salaryBase === undefined && entry.hourExtra === undefined) {
      // Entrada simples (sem consolidacao): conta como outro provento.
      result.outros_proventos += Math.abs(money(entry.amount));
      return;
    }
    const key = `${entry.person || ''}|${entry.competence || entry.competencia || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.salario_bruto += money(entry.salaryBase);
    result.horas_extras += money(entry.hourExtra);
    result.outros_proventos += money(entry.outrosProventos);
    result.inss += money(entry.inss);
    result.irrf += money(entry.irrf);
    result.outros_descontos += money(entry.outrosDescontos);
  });
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, roundCurrency(value)]));
}

function summarizeExpenses(expenses = []) {
  const result = {
    total: 0,
    pagas: 0,
    em_aberto: 0,
    fixas: 0,
    variaveis: 0,
    parcelas: 0,
    regras_percentuais: 0
  };
  const byCategory = new Map();
  let count = 0;
  expenses.forEach((record) => {
    // Mesmo criterio do Dashboard: so entram pagas e em aberto.
    const paid = record?.status === 'Pago';
    const open = record?.status === 'Em aberto';
    if (!paid && !open) return;
    const value = amountOf(record);
    count += 1;
    result.total += value;
    if (paid) result.pagas += value;
    else result.em_aberto += value;
    const kind = classifyExpense(record);
    result[kind] += value;
    const name = categoryOf(record);
    const current = byCategory.get(name) || { nome: name, total: 0, fixas: 0 };
    current.total += value;
    if (kind !== 'variaveis') current.fixas += value;
    byCategory.set(name, current);
  });
  const categorias = [...byCategory.values()]
    .map((item) => ({ nome: item.nome, total: roundCurrency(item.total), compromissado: roundCurrency(item.fixas) }))
    .sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome))
    .slice(0, MONTHLY_SNAPSHOT_MAX_CATEGORIES);
  return {
    saidas: Object.fromEntries(Object.entries(result).map(([key, value]) => [key, roundCurrency(value)])),
    categorias,
    quantidade_saidas: count
  };
}

/**
 * @param {{ uid: string, competence: string, incomes?: object[], expenses?: object[], calculatedAt: string }} input
 * incomes/expenses = model.incomes / model.expenses do read model do Dashboard para o mes.
 */
export function buildMonthlySnapshot({ uid, competence, incomes = [], expenses = [], calculatedAt }) {
  if (!uid) throw new Error('AUTH_REQUIRED');
  if (!COMPETENCE_PATTERN.test(String(competence || ''))) throw new Error('INVALID_COMPETENCE');
  const entradas = summarizeIncomes(incomes);
  const { saidas, categorias, quantidade_saidas: quantidadeSaidas } = summarizeExpenses(expenses);
  return {
    owner_uid: uid,
    competence,
    schema_version: MONTHLY_SNAPSHOT_SCHEMA_VERSION,
    source: 'dashboard',
    entradas,
    saidas,
    saldo_previsto: roundCurrency(entradas.total - saidas.total),
    categorias,
    quantidade_saidas: quantidadeSaidas,
    calculated_at: String(calculatedAt || new Date().toISOString())
  };
}

/** Assinatura do conteudo (sem a data do calculo): so grava quando algo mudou. */
export function monthlySnapshotSignature(snapshot = {}) {
  const { calculated_at: _ignored, ...content } = snapshot;
  return JSON.stringify(content);
}

function shiftCompetence(competence, delta) {
  const [year, month] = competence.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Meses que o Dashboard mantem gravados: 3 para tras (medias) e 12 para frente (projecao). */
export function monthlySnapshotMonths(currentCompetence, range = MONTHLY_SNAPSHOT_WINDOW) {
  if (!COMPETENCE_PATTERN.test(String(currentCompetence || ''))) return [];
  const months = [];
  for (let delta = -range.past; delta <= range.future; delta += 1) months.push(shiftCompetence(currentCompetence, delta));
  return months;
}
