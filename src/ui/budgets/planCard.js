/**
 * Aba "Plano" da tela Orçamentos (#/orcamentos).
 *
 * Mostra a projecao mes a mes (o mesmo calculo do WhatsApp, src/domain/planning.js):
 * entradas, compromissos (fixas + parcelas + regras %), gastos variaveis estimados e
 * o saldo de cada mes em dois cenarios, "sem ajuste" e "com plano".
 *
 * Os resumos de cada mes saem do proprio Dashboard (getDashboardUnfilteredMonthModel
 * + buildMonthlySnapshot), os mesmos numeros que ele grava em monthly_snapshots.
 * Nada aqui grava, exceto "Salvar como orcamento total", que usa o servico de orcamentos.
 */
import { buildMonthlySnapshot, MONTHLY_SNAPSHOT_WINDOW, monthlySnapshotMonths } from '../../domain/monthlySnapshots.js';
import { computeProjection } from '../../domain/planning.js';
import { shiftCompetence } from '../../core/recordsHistoryWindow.js';
import { formatCurrency } from '../../core/formatters.js';
import { formatCompetenceLabel } from '../../core/i18n.js';

export const PLAN_MONTH_OPTIONS = Object.freeze([3, 6, 12]);
export const PLAN_DEFAULT_MONTHS = 6;
export const PLAN_MAX_CATEGORY_ROWS = 12;

const BUTTON = 'text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed';

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));
}

function money(value) {
  return escapeHtml(formatCurrency(value));
}

function signedMoney(value) {
  const amount = Number(value) || 0;
  const text = formatCurrency(Math.abs(amount));
  return escapeHtml(amount < 0 ? `−${text}` : `+${text}`);
}

function tone(value) {
  return (Number(value) || 0) < 0 ? 'text-danger' : 'text-success';
}

function monthLabel(competence) {
  try {
    return formatCompetenceLabel(competence) || competence;
  } catch {
    return competence;
  }
}

/**
 * Resumos dos meses que a projecao usa (3 fechados para a media + os do horizonte),
 * calculados na hora a partir dos lancamentos carregados.
 * @returns lista de resumos, ou null se o Dashboard ainda nao consegue calcular.
 */
export function buildPlanSnapshots({ getMonthModel, uid = '', currentCompetence }) {
  if (typeof getMonthModel !== 'function') return null;
  const snapshots = [];
  for (const month of monthlySnapshotMonths(currentCompetence, MONTHLY_SNAPSHOT_WINDOW)) {
    const model = getMonthModel(month);
    if (!model) return null;
    snapshots.push(buildMonthlySnapshot({ uid: uid || 'local', competence: month, incomes: model.incomes, expenses: model.expenses, calculatedAt: '-' }));
  }
  return snapshots;
}

/** "3.000", "3.000,50", "3000.5" -> numero (ou null). */
export function parsePlanAmount(raw) {
  const text = String(raw ?? '').trim().replace(/\s/g, '').replace(/[R$€]/g, '');
  if (!text) return null;
  // "1.500" (milhar sem centavos) = 1500; "1500.5" = 1500,5.
  const thousandsOnly = !text.includes(',') && /^\d{1,3}(\.\d{3})+$/.test(text);
  const normalized = text.includes(',') || thousandsOnly ? text.replace(/\./g, '').replace(',', '.') : text;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** Meses em que a simulacao pode comecar: do mes atual ate o ultimo do periodo. */
export function planStartOptions(currentCompetence, months = PLAN_DEFAULT_MONTHS) {
  const total = PLAN_MONTH_OPTIONS.includes(Number(months)) ? Number(months) : PLAN_DEFAULT_MONTHS;
  return Array.from({ length: total }, (_, index) => shiftCompetence(currentCompetence, index));
}

export function projectPlan({ snapshots, budgets, currentCompetence, months = PLAN_DEFAULT_MONTHS, ceiling = null, startMonth = '' }) {
  const meses = PLAN_MONTH_OPTIONS.includes(Number(months)) ? Number(months) : PLAN_DEFAULT_MONTHS;
  const options = planStartOptions(currentCompetence, meses);
  const tetoInicio = options.includes(startMonth) ? startMonth : currentCompetence;
  return computeProjection({
    snapshots: snapshots || [],
    budgets: budgets || [],
    currentCompetence,
    request: { inicio: currentCompetence, meses, teto_variaveis: ceiling, teto_inicio: tetoInicio, cortes: [] }
  });
}

/** Teto simulado acima da media em todos os meses em que vale: nao muda a projecao. */
export function ceilingAboveAverage(result) {
  if (!result?.simulacao || result.simulacao.teto_variaveis === null) return false;
  const simulated = result.meses.filter((month) => month.origem_teto === 'simulacao');
  return simulated.length > 0 && simulated.every((month) => month.teto_variaveis_plano >= month.variaveis_sem_ajuste);
}

function monthsSelect(selected) {
  const options = PLAN_MONTH_OPTIONS.map((value) => `<option value="${value}"${value === selected ? ' selected' : ''}>${value} meses</option>`).join('');
  return `
    <label class="text-xs text-textSecondary">Período
      <select id="plan-months" class="mt-1 block bg-surfaceLight border border-surfaceLight rounded-lg px-3 py-2 text-sm text-textPrimary">${options}</select>
    </label>`;
}

function planOriginText(result) {
  if (result.simulacao) return 'Com plano = simulação com o teto que você digitou.';
  if (result.tem_plano) return 'Com plano = seu orçamento total menos os compromissos do mês.';
  return 'Defina um orçamento total (aba Limites do mês) ou simule um teto abaixo para ver o cenário com plano.';
}

function averageText(media) {
  if (media.base === 'media') return `Gastos variáveis futuros = média dos últimos ${media.meses.length} meses fechados (${formatCurrency(media.valor)}/mês).`;
  if (media.base === 'mes_atual') return `Sem meses fechados para a média: os gastos variáveis futuros usam o mês atual (${formatCurrency(media.valor)}/mês).`;
  return 'Sem histórico de gastos variáveis: a projeção considera só o que já está lançado.';
}

function summaryCard(result) {
  const sem = result.totais.acumulado_sem_ajuste;
  const plano = result.totais.acumulado_plano;
  const diff = Math.round((plano - sem) * 100) / 100;
  const diffLine = result.tem_plano && diff > 0
    ? `<p class="text-xs mt-2 font-semibold text-success">${escapeHtml(`O plano guarda ${formatCurrency(diff)} a mais no período.`)}</p>`
    : '';
  return `
    <div class="bg-surface rounded-xl p-4 border border-surfaceLight" data-plan-summary>
      <h3 class="font-semibold text-sm">Saldo acumulado até ${escapeHtml(monthLabel(result.periodo.fim))}</h3>
      <div class="grid grid-cols-2 gap-3 mt-3">
        <div>
          <p class="text-xs text-textSecondary">Sem ajuste</p>
          <p class="text-lg font-bold ${tone(sem)}">${signedMoney(sem)}</p>
        </div>
        <div>
          <p class="text-xs text-textSecondary">Com plano</p>
          <p class="text-lg font-bold ${tone(plano)}">${signedMoney(plano)}</p>
        </div>
      </div>
      ${diffLine}
      <p class="text-[11px] text-textSecondary mt-3">${escapeHtml(averageText(result.media_variaveis))}</p>
      <p class="text-[11px] text-textSecondary mt-1">${escapeHtml(planOriginText(result))}</p>
    </div>`;
}

/** Barra horizontal do saldo do mes (proporcional ao maior saldo do periodo). */
function balanceBar(value, scale) {
  const width = scale > 0 ? Math.min(100, Math.round((Math.abs(value) / scale) * 100)) : 0;
  const color = value < 0 ? 'bg-danger' : 'bg-success';
  return `<div class="h-1.5 w-full rounded-full bg-surfaceLight overflow-hidden" aria-hidden="true"><div class="h-full rounded-full ${color}" style="width:${width}%"></div></div>`;
}

function monthRow(month, scale, showPlan) {
  const tag = month.realizado
    ? '<span class="text-[10px] font-semibold uppercase tracking-wide text-textSecondary">Realizado</span>'
    : (month.sem_resumo ? '<span class="text-[10px] font-semibold uppercase tracking-wide text-warn">Sem dados</span>' : '');
  const variaveis = showPlan && month.variaveis_plano !== month.variaveis_sem_ajuste
    ? `${money(month.variaveis_sem_ajuste)} <span class="text-textSecondary">→</span> ${money(month.variaveis_plano)}`
    : money(month.variaveis_sem_ajuste);
  const planBalance = showPlan
    ? `<div><p class="text-[11px] text-textSecondary">Com plano</p><p class="text-sm font-semibold ${tone(month.saldo_plano)}">${signedMoney(month.saldo_plano)}</p>${balanceBar(month.saldo_plano, scale)}</div>`
    : '';
  return `
    <li class="rounded-xl border border-surfaceLight bg-surfaceLight/30 p-3" data-plan-month="${escapeHtml(month.competencia)}">
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-semibold">${escapeHtml(monthLabel(month.competencia))}</p>
        ${tag}
      </div>
      <div class="grid grid-cols-3 gap-2 mt-2 text-xs">
        <div><p class="text-textSecondary">Entradas</p><p class="font-semibold">${money(month.entradas)}</p></div>
        <div><p class="text-textSecondary">Compromissos</p><p class="font-semibold">${money(month.compromissos)}</p></div>
        <div><p class="text-textSecondary">Variáveis</p><p class="font-semibold">${variaveis}</p></div>
      </div>
      <div class="grid ${showPlan ? 'grid-cols-2' : 'grid-cols-1'} gap-3 mt-3">
        <div><p class="text-[11px] text-textSecondary">Sem ajuste</p><p class="text-sm font-semibold ${tone(month.saldo_sem_ajuste)}">${signedMoney(month.saldo_sem_ajuste)}</p>${balanceBar(month.saldo_sem_ajuste, scale)}</div>
        ${planBalance}
      </div>
    </li>`;
}

/** Bloco "Atencao": meses que fecham negativos e limites do mes estourados ou no ritmo de estourar. */
function attentionCard(alerts) {
  if (!alerts) return '';
  const months = alerts.meses_negativos || [];
  const limits = alerts.limites || [];
  if (!months.length && !limits.length) {
    return `
    <div class="bg-surface rounded-xl p-4 border border-success/40" data-plan-attention="ok">
      <p class="text-sm font-semibold text-success">Tudo no azul</p>
      <p class="text-xs text-textSecondary mt-1">Nenhum mês do período fecha negativo e nenhum limite deste mês está no ritmo de estourar.</p>
    </div>`;
  }
  const monthItems = months.map((month) => `
        <li class="flex items-center justify-between gap-3 py-1.5">
          <span class="text-sm">${escapeHtml(monthLabel(month.competencia))}</span>
          <span class="text-sm font-semibold text-danger">${signedMoney(month.saldo)}</span>
        </li>`).join('');
  const limitItems = limits.map((line) => {
    const name = line.categoria
      ? `<span data-i18n-skip>${escapeHtml(line.categoria)}</span>`
      : '<span>Orçamento total</span>';
    const detail = line.tipo === 'estourado'
      ? `<span class="text-xs text-danger">${escapeHtml(`Já passou: ${formatCurrency(line.valor)} de ${formatCurrency(line.limite)}`)}</span>`
      : `<span class="text-xs text-warn">${escapeHtml(`No ritmo atual: ${formatCurrency(line.valor)} de ${formatCurrency(line.limite)}`)}</span>`;
    return `
        <li class="flex items-center justify-between gap-3 py-1.5 flex-wrap">
          <span class="text-sm">${name}</span>
          ${detail}
        </li>`;
  }).join('');
  const monthsBlock = months.length
    ? `<p class="text-xs text-textSecondary mt-2">Meses que fecham negativos:</p><ul class="divide-y divide-surfaceLight">${monthItems}</ul>`
    : '';
  const limitsBlock = limits.length
    ? `<p class="text-xs text-textSecondary mt-3">Limites deste mês:</p><ul class="divide-y divide-surfaceLight">${limitItems}</ul>`
    : '';
  return `
    <div class="bg-surface rounded-xl p-4 border border-warn/50" data-plan-attention="alert" role="status">
      <h3 class="font-semibold text-sm text-warn">Atenção</h3>
      ${monthsBlock}
      ${limitsBlock}
    </div>`;
}

/** Simulacao: quanto cortar por mes e onde esta o gasto variavel (com limites sugeridos). */
function cutsBreakdown(breakdown, startMonth, saving) {
  if (!breakdown || !breakdown.categorias.length) return '';
  const rows = breakdown.categorias.slice(0, PLAN_MAX_CATEGORY_ROWS).map((item) => {
    const limit = item.limite_atual !== null
      ? `<span class="text-[11px] ${item.media_passa_limite ? 'text-danger' : 'text-textSecondary'}">${escapeHtml(`limite atual ${formatCurrency(item.limite_atual)}`)}${item.media_passa_limite ? ` · ${escapeHtml('média passa do limite')}` : ''}</span>`
      : '';
    return `
        <li class="flex items-start justify-between gap-3 py-1.5" data-plan-category>
          <div class="min-w-0">
            <p class="text-sm truncate" data-i18n-skip>${escapeHtml(item.nome)}</p>
            ${limit}
          </div>
          <p class="text-xs shrink-0 text-right"><span class="text-textSecondary">${money(item.media)}</span> <span class="text-textSecondary">→</span> <span class="font-semibold">${money(item.sugerido)}</span></p>
        </li>`;
  }).join('');
  const cut = breakdown.corte_mensal > 0
    ? `<p class="text-xs mt-1">${escapeHtml(`Para caber no teto, corte ${formatCurrency(breakdown.corte_mensal)} por mês nos gastos variáveis.`)}</p>`
    : '';
  const canSave = breakdown.corte_mensal > 0 && breakdown.categorias.some((item) => item.pode_salvar);
  const save = canSave
    ? `<button type="button" data-plan-save-categories class="${BUTTON} mt-2 bg-surfaceLight text-textPrimary hover:bg-surfaceLight/70"${saving ? ' disabled' : ''}>${saving ? 'Salvando...' : 'Salvar limites sugeridos por categoria'}</button>
       <p class="text-[11px] text-textSecondary mt-1">${escapeHtml(`Grava o valor sugerido como limite de cada categoria a partir de ${monthLabel(startMonth)}.`)}</p>`
    : '';
  return `
      <div class="mt-3 rounded-lg border border-surfaceLight p-3" data-plan-breakdown>
        <p class="text-xs font-semibold">Onde está o gasto variável (média → sugerido)</p>
        ${cut}
        <ul class="divide-y divide-surfaceLight mt-2">${rows}</ul>
        ${save}
      </div>`;
}

function startSelect(options, selected) {
  const items = options.map((month) => `<option value="${escapeHtml(month)}"${month === selected ? ' selected' : ''}>${escapeHtml(monthLabel(month))}</option>`).join('');
  return `
        <label class="text-xs text-textSecondary">A partir de
          <select id="plan-start" name="start" class="mt-1 w-full bg-surfaceLight border border-surfaceLight rounded-lg px-3 py-2 text-sm text-textPrimary">${items}</select>
        </label>`;
}

function simulationForm(plan, result, saving, breakdown) {
  const suggestion = result.orcamento_total_sugerido;
  const options = planStartOptions(result.periodo.inicio, result.periodo.meses);
  const start = options.includes(plan.startMonth) ? plan.startMonth : options[0];
  const warning = ceilingAboveAverage(result)
    ? `<p class="text-xs mt-2 text-warn" role="status">${escapeHtml(`Esse teto está acima do que você costuma gastar (${formatCurrency(result.media_variaveis.valor)}/mês), então a projeção não muda. Para economizar, use um valor menor.`)}</p>`
    : '';
  const message = plan.message
    ? `<p class="text-xs mt-2 ${plan.message.type === 'error' ? 'text-danger' : 'text-success'}" role="status">${escapeHtml(plan.message.text)}</p>`
    : '';
  const clear = plan.ceiling !== null
    ? `<button type="button" data-plan-clear class="${BUTTON} py-2 bg-surfaceLight text-textSecondary hover:text-textPrimary">Limpar</button>`
    : '';
  const save = suggestion
    ? `
      <div class="mt-3 rounded-lg bg-surfaceLight/50 p-3 text-xs">
        <p>${escapeHtml(`Para seguir essa simulação, o orçamento total fica em ${formatCurrency(suggestion.valor)} por mês (teto + compromissos), a partir de ${monthLabel(suggestion.competencia)}.`)}</p>
        <button type="button" data-plan-save class="${BUTTON} mt-2 bg-accent hover:bg-accentDark text-bg"${saving ? ' disabled' : ''}>${saving ? 'Salvando...' : 'Salvar como orçamento total'}</button>
      </div>`
    : '';
  return `
    <form class="bg-surface rounded-xl p-4 border border-surfaceLight" data-plan-form novalidate>
      <h3 class="font-semibold text-sm">Simular um teto</h3>
      <p class="text-xs text-textSecondary mt-1">Quanto você quer gastar por mês com variáveis (mercado, lazer, compras)? O teto só reduz a projeção, nunca aumenta.</p>
      <div class="grid grid-cols-1 sm:grid-cols-[1fr_9rem_auto_auto] gap-2 mt-3 items-end">
        <label class="text-xs text-textSecondary">Teto de gastos variáveis por mês
          <input id="plan-ceiling" name="ceiling" type="text" inputmode="decimal" autocomplete="off" value="${escapeHtml(plan.ceilingInput || '')}" placeholder="0,00" class="mt-1 w-full bg-surfaceLight border border-surfaceLight rounded-lg px-3 py-2 text-sm text-textPrimary">
        </label>
        ${startSelect(options, start)}
        <button type="submit" class="${BUTTON} py-2 bg-accent hover:bg-accentDark text-bg">Simular</button>
        ${clear}
      </div>
      ${warning}
      ${message}
      ${result.simulacao ? cutsBreakdown(breakdown, result.simulacao.teto_inicio || start, saving) : ''}
      ${save}
    </form>`;
}

/**
 * HTML da aba Plano. Funcao pura (testavel).
 * @param state { plan: { months, ceiling, ceilingInput, message }, result, saving, unavailable, alerts, breakdown }
 */
export function renderPlanView(state = {}) {
  const plan = state.plan || {};
  const months = PLAN_MONTH_OPTIONS.includes(Number(plan.months)) ? Number(plan.months) : PLAN_DEFAULT_MONTHS;
  const intro = `
    <div class="flex items-end justify-between gap-3 flex-wrap">
      <p class="text-sm text-textSecondary max-w-md">Quanto sobra (ou falta) em cada mês, com o que você já lançou e a estimativa dos gastos do dia a dia.</p>
      ${monthsSelect(months)}
    </div>`;

  if (state.unavailable || !state.result) {
    return `
      <div class="space-y-4" data-plan-view>
        ${intro}
        <div class="space-y-3" aria-busy="true">
          <div class="h-28 rounded-xl bg-surfaceLight/60 animate-pulse motion-reduce:animate-none"></div>
          <div class="h-20 rounded-xl bg-surfaceLight/60 animate-pulse motion-reduce:animate-none"></div>
        </div>
      </div>`;
  }
  const result = state.result;
  if (result.status !== 'ok') {
    return `
      <div class="space-y-4" data-plan-view>
        ${intro}
        <div class="bg-surface rounded-xl p-4 border border-surfaceLight text-sm">
          <p class="font-semibold">Ainda não há dados para projetar.</p>
          <p class="text-xs text-textSecondary mt-1">Lance suas entradas e saídas para ver quanto sobra em cada mês.</p>
        </div>
      </div>`;
  }

  const showPlan = result.tem_plano;
  const scale = Math.max(1, ...result.meses.flatMap((month) => [Math.abs(month.saldo_sem_ajuste), Math.abs(month.saldo_plano)]));
  const rows = result.meses.map((month) => monthRow(month, scale, showPlan)).join('');
  return `
    <div class="space-y-4" data-plan-view>
      ${intro}
      ${attentionCard(state.alerts)}
      ${summaryCard(result)}
      ${simulationForm({ ...plan, ceiling: plan.ceiling ?? null }, result, state.saving, state.breakdown)}
      <div class="bg-surface rounded-xl p-4 border border-surfaceLight">
        <h3 class="font-semibold text-sm mb-3">Mês a mês</h3>
        <ul class="space-y-2">${rows}</ul>
      </div>
    </div>`;
}
