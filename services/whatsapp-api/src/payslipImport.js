import { createHash } from 'node:crypto';
import { ApiError, badRequest } from './errors.js';
import { isCompetence } from './dates.js';
import { formatMoney, parseAmount, roundCurrency } from './money.js';
import { normalizeKey } from './references.js';
import { shiftCompetence } from '../../../src/core/recordsHistoryWindow.js';
import { ResolveEffectiveSalary } from '../../../src/domain/workSession.js';
import { calcularDSRHoraExtra } from '../../../src/domain/dsr.js';

/**
 * Holerite (recibo de pagamento) lido pelo n8n e enviado em acoes/preparar com acao "importar_holerite".
 *
 * O Dashboard ja calcula salario (historico salarial), horas extras (Controle de Horas), DSR da hora
 * extra e a quinzena (adiantamento de 40%). Esses itens do holerite so sao CONFERIDOS, nunca lancados,
 * para nao contar em dobro. Entram no app so o que ele nao sabe sozinho:
 * - INSS e IRRF reais (um INSS/IRRF lancado substitui o calculo da tela);
 * - outros descontos (farmacia, plano, etc.) como "Dedução";
 * - 13º (liquido dos proventos menos INSS/IRRF do 13º) e outros proventos como entrada.
 *
 * O holerite de um mes (pago no fim do mes) vai para a competencia SEGUINTE, como as horas extras.
 */

export const PAYSLIP_LINE_TYPES = Object.freeze([
  'salario', 'hora_extra', 'dsr', 'decimo_terceiro', 'ferias', 'adicional', 'outro_provento',
  'adiantamento', 'inss', 'irrf', 'inss_13', 'irrf_13', 'desconto_13', 'desconto'
]);
const EARNING_TYPES = new Set(['salario', 'hora_extra', 'dsr', 'decimo_terceiro', 'ferias', 'adicional', 'outro_provento']);
export const MAX_PAYSLIP_LINES = 60;
/** Diferenca aceita entre holerite e app na conferencia (arredondamentos da folha). */
export const PAYSLIP_TOLERANCE = 5;
const MAX_TEXT = 60;
const DEDUCTION_MACRO = 'Dedução';
const INCOME_MACRO = 'Rendimento';
const MONTHS = {
  pt: ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'],
  es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
};

function isSpanish(locale) {
  return String(locale || '').toLowerCase().startsWith('es');
}

function sanitizeText(value, max = MAX_TEXT) {
  return String(value ?? '').replace(/[\r\n\t[\]{}<>*_~`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * O Dashboard classifica entradas por palavras no texto (SAL = salario, INSS/IRRF = imposto,
 * DESCONTO = desconto). Descricoes gravadas pelo holerite nao podem carregar essas palavras
 * por acaso, senao um provento vira salario ou um desconto vira o "INSS registrado".
 */
function neutralText(value) {
  return sanitizeText(value)
    .replace(/\b(i\.?\s*n\.?\s*s\.?\s*s\.?|i\.?\s*r\.?\s*r\.?\s*f\.?|irpf)\b/gi, 'Imposto')
    .replace(/descontos?/gi, 'Desc.')
    .replace(/sal(?=[aá.\s]|$)/gi, 'Remun.')
    .replace(/\s+/g, ' ')
    .trim();
}

function monthLabel(competence, es) {
  const [year, month] = String(competence).split('-');
  return `${MONTHS[es ? 'es' : 'pt'][Number(month) - 1]}/${year}`;
}

function money(value) {
  const amount = typeof value === 'number' ? value : parseAmount(value);
  return Number.isFinite(amount) ? roundCurrency(Math.abs(amount)) : 0;
}

/** Corrige o tipo quando a IA marca INSS/IRRF do 13º como imposto do mes. */
function lineType(tipo, descricao) {
  const type = PAYSLIP_LINE_TYPES.includes(tipo) ? tipo : '';
  const text = normalizeKey(descricao).replace(/\./g, '');
  const is13 = /\b13\b|13o|13º|decimo|terceiro/.test(text);
  if ((type === 'inss' || (!type && /\binss\b/.test(text))) && is13) return 'inss_13';
  if ((type === 'irrf' || (!type && /\b(irrf|irpf|ir)\b/.test(text))) && is13) return 'irrf_13';
  if (type) return type;
  if (/\binss\b/.test(text)) return 'inss';
  if (/\b(irrf|irpf)\b/.test(text)) return 'irrf';
  if (/adiant/.test(text)) return 'adiantamento';
  return '';
}

export function normalizePayslip(dados = {}) {
  const referencia = String(dados.referencia || '').trim();
  if (!isCompetence(referencia)) throw badRequest('INVALID_PAYSLIP_MONTH', 'Informe o mes do holerite em referencia (AAAA-MM).');
  const competencia = dados.competencia ? String(dados.competencia).trim() : shiftCompetence(referencia, 1);
  if (!isCompetence(competencia)) throw badRequest('INVALID_COMPETENCE', 'Competencia deve usar YYYY-MM.');
  const rawLines = Array.isArray(dados.linhas) ? dados.linhas : [];
  if (rawLines.length > MAX_PAYSLIP_LINES) throw badRequest('TOO_MANY_LINES', `No maximo ${MAX_PAYSLIP_LINES} linhas por holerite.`);
  const linhas = rawLines
    .map((line) => {
      const descricao = sanitizeText(line?.descricao);
      return { descricao, valor: money(line?.valor), tipo: lineType(String(line?.tipo || ''), descricao) };
    })
    .filter((line) => line.descricao && line.valor > 0 && line.tipo);
  if (!linhas.length) throw badRequest('PAYSLIP_EMPTY', 'Holerite sem linhas de proventos ou descontos.');
  return {
    referencia,
    competencia,
    empresa: sanitizeText(dados.empresa, 40),
    nome: sanitizeText(dados.nome, 80),
    pessoa: sanitizeText(dados.pessoa, 80),
    liquido: money(dados.liquido),
    total_proventos: money(dados.total_proventos),
    total_descontos: money(dados.total_descontos),
    linhas
  };
}

/** Diferenca aceita entre o liquido impresso e proventos - descontos lidos. */
export const PAYSLIP_TOTAL_TOLERANCE = 2;

/**
 * A IA pode pular uma coluna inteira (ex.: so leu os proventos). Se o liquido impresso nao fecha
 * com proventos - descontos lidos, nada e preparado: melhor pedir de novo do que lancar pela metade.
 */
export function assertPayslipComplete(payslip, locale = 'pt-BR') {
  const earnings = roundCurrency(payslip.linhas.filter((line) => EARNING_TYPES.has(line.tipo)).reduce((sum, line) => sum + line.valor, 0));
  const deductions = roundCurrency(payslip.linhas.filter((line) => !EARNING_TYPES.has(line.tipo)).reduce((sum, line) => sum + line.valor, 0));
  const off = (a, b) => Math.abs(a - b) > PAYSLIP_TOTAL_TOLERANCE;
  const broken = (payslip.liquido > 0 && off(roundCurrency(earnings - deductions), payslip.liquido)) ||
    (payslip.total_descontos > 0 && off(deductions, payslip.total_descontos)) ||
    (payslip.total_proventos > 0 && off(earnings, payslip.total_proventos));
  if (!broken) return { earnings, deductions };
  const es = isSpanish(locale);
  throw new ApiError(422, 'PAYSLIP_INCOMPLETE', es
    ? `No pude leer la nómina completa (proventos ${formatMoney(earnings)} − descuentos ${formatMoney(deductions)} no da el líquido ${formatMoney(payslip.liquido)}). No apunté nada. Envía el PDF otra vez o una foto nítida.`
    : `Não consegui ler o holerite inteiro (proventos ${formatMoney(earnings)} − descontos ${formatMoney(deductions)} não dá o líquido ${formatMoney(payslip.liquido)}). Não lancei nada. Mande o PDF de novo ou uma foto nítida.`, { proventos: earnings, descontos: deductions, liquido: payslip.liquido });
}

function sumOf(payslip, ...types) {
  return roundCurrency(payslip.linhas.filter((line) => types.includes(line.tipo)).reduce((sum, line) => sum + line.valor, 0));
}

function activePeople(payrollRecords = []) {
  const names = new Map();
  payrollRecords.forEach((record) => {
    if (record?.archived === true) return;
    if (record?.type !== 'pessoa' && record?.type !== 'salario_historico') return;
    const name = String(record.person || '').trim();
    if (name && !names.has(normalizeKey(name))) names.set(normalizeKey(name), name);
  });
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function personNotFound(people, locale) {
  const es = isSpanish(locale);
  const list = people.length ? people.join(', ') : '';
  return new ApiError(422, 'PAYSLIP_PERSON_REQUIRED', es
    ? (list ? `¿De quién es esta nómina? Personas en la app: ${list}. Responde con el nombre y envía el archivo otra vez.` : 'Primero registra a la persona y su salario en la app (Ajustes → Personas) y envía la nómina otra vez.')
    : (list ? `De quem é esse holerite? Pessoas no app: ${list}. Me diga o nome e mande o arquivo de novo.` : 'Primeiro cadastre a pessoa e o salário no app (Configurações → Pessoas) e mande o holerite de novo.'));
}

/** Pessoa do app dona do holerite: a citada pelo usuario, a que bate com o nome impresso ou a unica. */
export function resolvePayslipPerson(payslip, payrollRecords = [], locale = 'pt-BR') {
  const people = activePeople(payrollRecords);
  const tokens = (value) => normalizeKey(value).split(/[^a-z0-9]+/).filter((token) => token.length > 1);
  if (payslip.pessoa) {
    const wanted = tokens(payslip.pessoa);
    const found = people.filter((name) => {
      const own = tokens(name);
      return wanted.length && (wanted.every((token) => own.includes(token)) || own.every((token) => wanted.includes(token)));
    });
    // Legenda que nao e nome de pessoa ("holerite de dezembro"): segue pelo nome impresso.
    if (found.length === 1) return found[0];
  }
  const printed = tokens(payslip.nome);
  const matches = people.filter((name) => {
    const own = tokens(name);
    return own.length && printed.length && own.every((token) => printed.includes(token));
  });
  if (matches.length === 1) return matches[0];
  if (!matches.length && people.length === 1) return people[0];
  throw personNotFound(people, locale);
}

function hourExtraTotal(payrollRecords, person, competence) {
  return roundCurrency(payrollRecords
    .filter((record) => record?.type === 'controle_horas' && record.archived !== true && record.person === person && record.competence === competence &&
      (record.hour_entry_type === 'Hora Extra' || record.hour_control_type === 'Hora Extra'))
    .reduce((sum, record) => sum + (Number(record.financial_total || record.valorTotalCalculado || record.amount || 0) || 0), 0));
}

/** O que o Dashboard calcula para a pessoa na competencia (sem feriados cadastrados no Planner). */
export function appPayrollFigures(payrollRecords = [], person = '', competence = '') {
  const personRecord = payrollRecords.find((record) => record?.type === 'pessoa' && record.archived !== true && String(record.person || '').trim() === person) || null;
  const salaryHistory = payrollRecords.filter((record) => record?.type === 'salario_historico' && record.archived !== true);
  const salary = ResolveEffectiveSalary({ person, competence, salaryHistory, personRecord });
  const salario = salary.isValid ? roundCurrency(salary.salary) : 0;
  const horaExtra = hourExtraTotal(payrollRecords, person, competence);
  const dsr = calcularDSRHoraExtra({ competencia: shiftCompetence(competence, -1), totalHoraExtra: horaExtra }).dsr;
  const quinzenal = personRecord?.receiving_type === 'quinzenal';
  return { salario, horaExtra, dsr: roundCurrency(dsr), quinzenal, adiantamento: quinzenal ? roundCurrency(salario * 0.4) : 0 };
}

function isOwnRecord(record) {
  return /^holerite_[0-9a-f]+_\d+$/.test(String(record?.id || ''));
}

function existingTaxes(records = [], person, competence) {
  const result = { inss: null, irrf: null };
  records.forEach((record) => {
    if (record?.type !== 'entrada' || record.archived === true || record.person !== person || record.competence !== competence || isOwnRecord(record)) return;
    const text = normalizeKey([record.subcategory, record.earning_type, record.description].filter(Boolean).join(' ')).toUpperCase();
    if (!result.inss && text.includes('INSS')) result.inss = record;
    if (!result.irrf && (text.includes('IRRF') || text.includes('IRPF'))) result.irrf = record;
  });
  return result;
}

export function payslipKey(uid, payslip, person) {
  return createHash('sha256').update(JSON.stringify([uid, normalizeKey(person), payslip.referencia, payslip.competencia])).digest('hex').slice(0, 20);
}

export function payslipKeyGeneration(baseKey, generation) {
  return createHash('sha256').update(`${baseKey}:${generation}`).digest('hex').slice(0, 20);
}

/**
 * Monta a conferencia e os lancamentos (ainda sem id). Nada e gravado aqui.
 * @returns {{ person, checks, items, skipped, figures, net13 }}
 */
export function buildPayslipPlan(payslip, { person, payrollRecords = [], records = [], nowIso = '', base = {} } = {}) {
  const competence = payslip.competencia;
  const figures = appPayrollFigures(payrollRecords, person, competence);
  const checks = [
    { campo: 'salario', holerite: sumOf(payslip, 'salario'), app: figures.salario },
    { campo: 'hora_extra', holerite: sumOf(payslip, 'hora_extra'), app: figures.horaExtra },
    { campo: 'dsr', holerite: sumOf(payslip, 'dsr'), app: figures.dsr },
    { campo: 'adiantamento', holerite: sumOf(payslip, 'adiantamento'), app: figures.adiantamento }
  ]
    .filter((check) => check.holerite > 0 || check.app > 0)
    .map((check) => ({ ...check, diferenca: roundCurrency(check.holerite - check.app), confere: Math.abs(check.holerite - check.app) <= PAYSLIP_TOLERANCE }));

  const common = {
    type: 'entrada',
    person,
    competence,
    occurred_date: `${competence}-01`,
    status: 'Pago',
    archived: false,
    import_source: 'holerite',
    received_at: nowIso,
    ...base
  };
  const deduction = (description, label, amount, kind) => ({
    kind,
    record: { ...common, macro_category: DEDUCTION_MACRO, subcategory: label, earning_type: label, description, amount: roundCurrency(amount) }
  });
  const income = (description, amount, kind) => ({
    kind,
    record: { ...common, macro_category: INCOME_MACRO, subcategory: 'Outras receitas', earning_type: 'Outras receitas', description, amount: roundCurrency(amount), liquido: roundCurrency(amount), paid_at: `${competence}-01` }
  });

  const ref = monthLabel(payslip.referencia, false);
  const items = [];
  const skipped = [];
  const taxes = existingTaxes(records, person, competence);
  const inss = sumOf(payslip, 'inss');
  const irrf = sumOf(payslip, 'irrf');
  if (inss > 0) {
    if (taxes.inss) skipped.push({ kind: 'inss', valor: inss, existente: roundCurrency(Number(taxes.inss.amount) || 0) });
    else items.push(deduction(`INSS (holerite ${ref})`, 'INSS', inss, 'inss'));
  }
  if (irrf > 0) {
    if (taxes.irrf) skipped.push({ kind: 'irrf', valor: irrf, existente: roundCurrency(Number(taxes.irrf.amount) || 0) });
    else items.push(deduction(`IRRF (holerite ${ref})`, 'IRRF', irrf, 'irrf'));
  }
  payslip.linhas.filter((line) => line.tipo === 'desconto').forEach((line) => {
    items.push(deduction(neutralText(line.descricao) || 'Outro', 'Outros descontos', line.valor, 'desconto'));
  });
  const gross13 = sumOf(payslip, 'decimo_terceiro');
  // Descontos do 13º (INSS/IRRF do 13º e a 1ª parcela ja recebida) saem do 13º, nao do mes.
  const taxes13 = sumOf(payslip, 'inss_13', 'irrf_13', 'desconto_13');
  const net13 = roundCurrency(gross13 - taxes13);
  if (gross13 > 0 || taxes13 > 0) {
    if (net13 > 0) items.push(income(`13º (holerite ${ref})`, net13, 'decimo_terceiro'));
    else if (net13 < 0) items.push(deduction(`Encargos do 13º (holerite ${ref})`, 'Outros descontos', -net13, 'decimo_terceiro'));
  }
  payslip.linhas.filter((line) => ['ferias', 'adicional', 'outro_provento'].includes(line.tipo)).forEach((line) => {
    items.push(income(neutralText(line.descricao) || 'Provento', line.valor, line.tipo));
  });
  return { person, figures, checks, items, skipped, gross13, taxes13, net13 };
}

const CHECK_LABELS = {
  salario: ['Salário', 'Salario'],
  hora_extra: ['Horas extras', 'Horas extra'],
  dsr: ['DSR', 'DSR'],
  adiantamento: ['Adiantamento', 'Anticipo']
};

function checkLine(check, figures, es) {
  const [pt, esLabel] = CHECK_LABELS[check.campo];
  const label = es ? esLabel : pt;
  if (check.campo === 'adiantamento' && check.holerite > 0 && !figures.quinzenal) {
    return es
      ? `⚠️ ${label} ${formatMoney(check.holerite)}: la app no lo descuenta. Si cobras quincena, marca "quincenal" en la persona.`
      : `⚠️ ${label} ${formatMoney(check.holerite)}: o app não desconta. Se você recebe quinzena, marque "quinzenal" na pessoa.`;
  }
  if (check.app === 0 && check.campo !== 'dsr') {
    return es
      ? `⚠️ ${label} ${formatMoney(check.holerite)}: la app no tiene este valor (${check.campo === 'salario' ? 'falta el salario en el historial' : 'no hay horas extra registradas en el mes'}).`
      : `⚠️ ${label} ${formatMoney(check.holerite)}: o app não tem esse valor (${check.campo === 'salario' ? 'falta o salário no histórico' : 'nenhuma hora extra lançada no mês'}).`;
  }
  if (check.confere) return `✅ ${label} ${formatMoney(check.holerite)}`;
  const diff = `${check.diferenca > 0 ? '+' : '−'}${formatMoney(Math.abs(check.diferenca))}`;
  return es
    ? `⚠️ ${label} ${formatMoney(check.holerite)} · app ${formatMoney(check.app)} (${diff})`
    : `⚠️ ${label} ${formatMoney(check.holerite)} · app ${formatMoney(check.app)} (${diff})`;
}

function itemLine(item, plan, es) {
  const value = formatMoney(item.record.amount);
  if (item.kind === 'inss') return es ? `• INSS ${value} (sustituye el cálculo)` : `• INSS ${value} (substitui o cálculo)`;
  if (item.kind === 'irrf') return es ? `• IRRF ${value} (sustituye el cálculo)` : `• IRRF ${value} (substitui o cálculo)`;
  if (item.kind === 'decimo_terceiro') {
    const detail = `${formatMoney(plan.gross13)} − ${formatMoney(plan.taxes13)}`;
    return item.record.macro_category === DEDUCTION_MACRO
      ? (es ? `• Descuento neto de la paga extra (13º): −${value} (${detail})` : `• 13º líquido negativo: −${value} (${detail})`)
      : (es ? `• Paga extra (13º) neta: +${value} (${detail})` : `• 13º líquido: +${value} (${detail})`);
  }
  if (item.record.macro_category === DEDUCTION_MACRO) return `• ${item.record.description}: −${value}`;
  return `• ${item.record.description}: +${value}`;
}

export function payslipSummary(payslip, plan, locale = 'pt-BR') {
  const es = isSpanish(locale);
  const lines = [
    es
      ? `🧾 *Nómina ${monthLabel(payslip.referencia, true)}* · ${plan.person} → entra en *${monthLabel(payslip.competencia, true)}*`
      : `🧾 *Holerite ${monthLabel(payslip.referencia, false)}* · ${plan.person} → entra em *${monthLabel(payslip.competencia, false)}*`
  ];
  if (plan.checks.length) {
    lines.push('', es ? '*Revisión con la app* (no se apunta, la app ya lo calcula):' : '*Conferência com o app* (não lança, o app já calcula):');
    plan.checks.forEach((check) => lines.push(checkLine(check, plan.figures, es)));
  }
  if (plan.items.length) {
    lines.push('', es ? '*Voy a apuntar:*' : '*Vou lançar:*');
    plan.items.forEach((item) => lines.push(itemLine(item, plan, es)));
  }
  plan.skipped.forEach((item) => lines.push(es
    ? `🔁 ${item.kind.toUpperCase()} ya está en la app (${formatMoney(item.existente)}); no lo cambio.`
    : `🔁 ${item.kind.toUpperCase()} já está no app (${formatMoney(item.existente)}); não altero.`));
  if (payslip.liquido > 0) lines.push('', es ? `💰 Líquido de la nómina: ${formatMoney(payslip.liquido)}` : `💰 Líquido do holerite: ${formatMoney(payslip.liquido)}`);
  if (plan.items.length) lines.push('', es ? '¿Confirmas? (sí/no)' : 'Confirma? (sim/não)');
  else lines.push('', es ? 'No hay nada nuevo para apuntar.' : 'Não há nada novo para lançar.');
  return lines.join('\n');
}

export function payslipConfirmation(meta, locale = 'pt-BR') {
  const es = isSpanish(locale);
  const n = meta.quantidade;
  return es
    ? `✅ Listo: ${n} ${n === 1 ? 'movimiento apuntado' : 'movimientos apuntados'} de la nómina de ${monthLabel(meta.referencia, true)} para ${meta.pessoa}, en ${monthLabel(meta.competencia, true)}.\nPuedes verlo en Entradas.`
    : `✅ Pronto: ${n} ${n === 1 ? 'lançamento' : 'lançamentos'} do holerite de ${monthLabel(meta.referencia, false)} de ${meta.pessoa}, em ${monthLabel(meta.competencia, false)}.\nDá para ver em Entradas.`;
}

export function payslipAlreadyImported(locale = 'pt-BR') {
  return new ApiError(409, 'PAYSLIP_ALREADY_IMPORTED', isSpanish(locale)
    ? 'Esta nómina ya fue apuntada; no la duplico. Para cambiarla, di "deshacer la nómina" y envíala otra vez.'
    : 'Esse holerite já foi lançado; não vou duplicar. Para refazer, diga "desfazer o holerite" e mande de novo.');
}

/** Ultima importacao de holerite ainda ativa (ids holerite_<chave>_<n>). */
export function lastPayslipImport(records = []) {
  const groups = new Map();
  records.forEach((record) => {
    const match = /^holerite_([0-9a-f]+)_\d+$/.exec(String(record?.id || ''));
    if (!match || record.archived === true) return;
    const group = groups.get(match[1]) || { key: match[1], records: [], created_at: '' };
    group.records.push(record);
    const created = String(record.created_at || record.processed_at || '');
    if (created > group.created_at) group.created_at = created;
    groups.set(match[1], group);
  });
  const latest = [...groups.values()].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!latest) return null;
  const first = latest.records[0];
  return {
    tipo: 'holerite',
    key: latest.key,
    ids: latest.records.map((record) => record.id).sort(),
    quantidade: latest.records.length,
    pessoa: String(first.person || ''),
    competencia: String(first.competence || ''),
    created_at: latest.created_at
  };
}

export function undoPayslipSummary(meta, locale = 'pt-BR') {
  const es = isSpanish(locale);
  const n = meta.quantidade;
  return [
    es ? '↩️ *Deshacer la última nómina apuntada*' : '↩️ *Desfazer o último holerite lançado*',
    `• ${meta.pessoa} · ${monthLabel(meta.competencia, es)}`,
    es ? `• ${n} ${n === 1 ? 'movimiento' : 'movimientos'}` : `• ${n} ${n === 1 ? 'lançamento' : 'lançamentos'}`,
    '',
    es
      ? 'Se archivan y la app vuelve a calcular INSS/IRRF sola. ¿Confirmas? (sí/no)'
      : 'Eles serão arquivados e o app volta a calcular INSS/IRRF sozinho. Confirma? (sim/não)'
  ].join('\n');
}

export function undoPayslipConfirmation(meta, locale = 'pt-BR') {
  const es = isSpanish(locale);
  const n = meta.quantidade;
  return es
    ? `↩️ Hecho: ${n} ${n === 1 ? 'movimiento archivado' : 'movimientos archivados'} de la nómina de ${meta.pessoa}.`
    : `↩️ Feito: ${n} ${n === 1 ? 'lançamento arquivado' : 'lançamentos arquivados'} do holerite de ${meta.pessoa}.`;
}

export function nothingToUndoPayslip(locale = 'pt-BR') {
  return isSpanish(locale) ? 'No hay ninguna nómina apuntada para deshacer.' : 'Não há holerite lançado para desfazer.';
}

export { EARNING_TYPES };
