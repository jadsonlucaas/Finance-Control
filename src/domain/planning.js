/**
 * Planejamento: projecao mes a mes a partir dos resumos mensais (monthly_snapshots).
 *
 * Calculo puro, usado pelo WhatsApp (services/whatsapp-api/src/planning.js) e pela
 * tela Plano do Dashboard (src/ui/budgets/planCard.js), para os dois mostrarem os
 * mesmos numeros.
 *
 * - Mes passado: realizado (o que foi lancado).
 * - Mes atual e futuros, cenario "sem ajuste": o maior entre o lancado e a media de
 *   gastos variaveis dos ultimos 3 meses fechados.
 * - Cenario "com plano": variaveis limitados ao teto (orcamento total menos
 *   compromissos, ou um teto simulado), menos cortes. O teto so corta: nunca aumenta
 *   a estimativa.
 */
import { BUDGET_SCOPES, buildBudgetStatus, limitForCompetence, normalizeBudget, normalizeBudgetName, TOTAL_BUDGET_ID } from './budgets.js';
import { shiftCompetence } from '../core/recordsHistoryWindow.js';
import { roundCurrency } from '../core/money.js';

export const PLANNING_AVERAGE_MONTHS = 3;

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Numeros de um resumo mensal; compromissos = fixas + parcelas + regras percentuais. */
export function snapshotFigures(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const entradas = snapshot.entradas || {};
  const saidas = snapshot.saidas || {};
  const compromissos = roundCurrency(num(saidas.fixas) + num(saidas.parcelas) + num(saidas.regras_percentuais));
  return {
    competencia: snapshot.competence,
    entradas: roundCurrency(num(entradas.total)),
    salario_bruto: roundCurrency(num(entradas.salario_bruto)),
    horas_extras: roundCurrency(num(entradas.horas_extras)),
    saidas: roundCurrency(num(saidas.total)),
    pagas: roundCurrency(num(saidas.pagas)),
    em_aberto: roundCurrency(num(saidas.em_aberto)),
    fixas: roundCurrency(num(saidas.fixas)),
    parcelas: roundCurrency(num(saidas.parcelas)),
    regras_percentuais: roundCurrency(num(saidas.regras_percentuais)),
    variaveis: roundCurrency(num(saidas.variaveis)),
    compromissos,
    categorias: Array.isArray(snapshot.categorias) ? snapshot.categorias : [],
    calculado_em: typeof snapshot.calculated_at === 'string' ? snapshot.calculated_at : ''
  };
}

/** Media dos gastos variaveis dos ultimos meses fechados (antes do mes atual) que tem resumo. */
export function variableAverage(byMonth, currentCompetence, months = PLANNING_AVERAGE_MONTHS) {
  const used = [];
  for (let back = 1; back <= months; back += 1) {
    const figures = byMonth.get(shiftCompetence(currentCompetence, -back));
    if (figures) used.push(figures);
  }
  if (!used.length) {
    const current = byMonth.get(currentCompetence);
    return { valor: current ? current.variaveis : 0, meses: [], base: current ? 'mes_atual' : 'sem_dados' };
  }
  return {
    valor: roundCurrency(used.reduce((sum, item) => sum + item.variaveis, 0) / used.length),
    meses: used.map((item) => item.competencia).sort(),
    base: 'media'
  };
}

/** Limite do orcamento total no mes (ou null sem orcamento total). */
export function totalBudgetLimit(budgets, competence) {
  const raw = (budgets || []).find((budget) => budget?.id === TOTAL_BUDGET_ID || budget?.scope === 'total');
  const budget = raw ? normalizeBudget(raw, raw.id) : null;
  if (!budget) return null;
  const limit = limitForCompetence(budget, competence);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

/**
 * Projecao mes a mes.
 * @param request { inicio: 'AAAA-MM', meses: n, teto_variaveis: number|null, cortes: [{categoria, valor}],
 *   teto_inicio?: 'AAAA-MM' (mes a partir do qual o teto simulado vale; antes dele, o orcamento salvo) }
 * @returns resultado sem texto (status 'sem_resumo' quando nao ha nenhum resumo).
 */
export function computeProjection({ snapshots = [], budgets = [], currentCompetence, request }) {
  const byMonth = new Map(snapshots.map(snapshotFigures).filter(Boolean).map((item) => [item.competencia, item]));
  if (!byMonth.size) return { status: 'sem_resumo' };

  const tetoSimulado = request.teto_variaveis ?? null;
  const tetoInicio = request.teto_inicio || request.inicio;
  const media = variableAverage(byMonth, currentCompetence);
  const cortes = request.cortes || [];
  const totalCortes = roundCurrency(cortes.reduce((sum, item) => sum + item.valor, 0));
  const simulated = tetoSimulado !== null || cortes.length > 0;

  const meses = [];
  let acumuladoSem = 0;
  let acumuladoPlano = 0;
  let temPlano = false;
  const faltando = [];
  for (let index = 0; index < request.meses; index += 1) {
    const competencia = shiftCompetence(request.inicio, index);
    const figures = byMonth.get(competencia);
    if (!figures) faltando.push(competencia);
    const base = figures || snapshotFigures({ competence: competencia });
    const passado = competencia < currentCompetence;
    const variaveisSem = passado ? base.variaveis : Math.max(base.variaveis, media.valor);

    let teto = null;
    let origem = '';
    if (!passado) {
      if (tetoSimulado !== null && competencia >= tetoInicio) {
        teto = tetoSimulado;
        origem = 'simulacao';
      } else {
        const limit = totalBudgetLimit(budgets, competencia);
        if (limit !== null) {
          teto = Math.max(limit - base.compromissos, 0);
          origem = 'orcamento_total';
        } else if (cortes.length) {
          teto = media.valor;
          origem = 'media';
        }
      }
      if (teto !== null) teto = roundCurrency(Math.max(teto - totalCortes, 0));
    }
    // Teto so corta: se a estimativa ja e menor que o teto, o plano nao aumenta o gasto.
    const variaveisPlano = teto === null ? variaveisSem : Math.max(base.variaveis, Math.min(variaveisSem, teto));
    if (teto !== null) temPlano = true;

    const saldoSem = roundCurrency(base.entradas - base.compromissos - variaveisSem);
    const saldoPlano = roundCurrency(base.entradas - base.compromissos - variaveisPlano);
    acumuladoSem = roundCurrency(acumuladoSem + saldoSem);
    acumuladoPlano = roundCurrency(acumuladoPlano + saldoPlano);
    meses.push({
      competencia,
      realizado: passado,
      sem_resumo: !figures,
      entradas: base.entradas,
      compromissos: base.compromissos,
      variaveis_lancadas: base.variaveis,
      variaveis_sem_ajuste: roundCurrency(variaveisSem),
      teto_variaveis_plano: teto,
      origem_teto: origem,
      variaveis_plano: roundCurrency(variaveisPlano),
      saldo_sem_ajuste: saldoSem,
      saldo_plano: saldoPlano,
      acumulado_sem_ajuste: acumuladoSem,
      acumulado_plano: acumuladoPlano
    });
  }

  const result = {
    status: 'ok',
    periodo: { inicio: request.inicio, fim: meses.at(-1).competencia, meses: meses.length },
    simulacao: simulated ? { teto_variaveis: tetoSimulado, teto_inicio: tetoInicio, cortes } : null,
    media_variaveis: media,
    tem_plano: temPlano,
    meses,
    totais: { acumulado_sem_ajuste: acumuladoSem, acumulado_plano: acumuladoPlano },
    meses_sem_resumo: faltando,
    orcamento_total_sugerido: null
  };
  // Simulacao: orcamento total que leva ao plano no primeiro mes aberto (teto + compromissos).
  const firstOpen = meses.find((month) => !month.realizado && month.teto_variaveis_plano !== null
    && (tetoSimulado === null || month.origem_teto === 'simulacao'));
  if (simulated && firstOpen) {
    result.orcamento_total_sugerido = { competencia: firstOpen.competencia, valor: roundCurrency(firstOpen.teto_variaveis_plano + firstOpen.compromissos) };
  }
  return result;
}

/**
 * Gasto variavel medio por categoria nos ultimos meses fechados (o que nao e fixo,
 * parcela nem regra %). Base para dizer onde cortar quando o teto e menor que a media.
 */
export function variableCategoryAverages(snapshots = [], currentCompetence, months = PLANNING_AVERAGE_MONTHS) {
  const byMonth = new Map(snapshots.map(snapshotFigures).filter(Boolean).map((item) => [item.competencia, item]));
  const used = [];
  for (let back = 1; back <= months; back += 1) {
    const figures = byMonth.get(shiftCompetence(currentCompetence, -back));
    if (figures) used.push(figures);
  }
  if (!used.length) return [];
  const totals = new Map();
  used.forEach((figures) => {
    figures.categorias.forEach((item) => {
      const nome = String(item?.nome || '').trim();
      const variavel = num(item?.total) - num(item?.compromissado);
      if (!nome || variavel <= 0) return;
      totals.set(nome, (totals.get(nome) || 0) + variavel);
    });
  });
  return [...totals.entries()]
    .map(([nome, total]) => ({ nome, media: roundCurrency(total / used.length) }))
    .filter((item) => item.media > 0)
    .sort((a, b) => b.media - a.media || a.nome.localeCompare(b.nome));
}

function categoryLimit(budgets, name, competence) {
  const key = normalizeBudgetName(name);
  const raw = (budgets || []).find((budget) => budget?.scope === BUDGET_SCOPES.CATEGORY && normalizeBudgetName(budget.category_name) === key);
  const budget = raw ? normalizeBudget(raw, raw.id) : null;
  if (!budget) return null;
  const limit = limitForCompetence(budget, competence);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

export const UNCATEGORIZED_NAME = 'Sem categoria';

/**
 * Onde cortar para caber no teto: cada categoria recebe a mesma proporcao do teto
 * (teto / media total), arredondada para valor inteiro. Mostra tambem o limite atual
 * de cada categoria e se a media ja passa dele.
 */
export function suggestCategoryLimits({ averages = [], ceiling, budgets = [], competence }) {
  const mediaTotal = roundCurrency(averages.reduce((sum, item) => sum + item.media, 0));
  const teto = Number(ceiling);
  const factor = mediaTotal > 0 && Number.isFinite(teto) && teto >= 0 ? Math.min(1, teto / mediaTotal) : 1;
  const categorias = averages.map((item) => {
    const limite = categoryLimit(budgets, item.nome, competence);
    return {
      nome: item.nome,
      media: item.media,
      sugerido: Math.round(item.media * factor),
      limite_atual: limite,
      media_passa_limite: limite !== null && item.media > limite,
      pode_salvar: item.nome !== UNCATEGORIZED_NAME
    };
  });
  return {
    media_total: mediaTotal,
    corte_mensal: roundCurrency(Math.max(mediaTotal - (Number.isFinite(teto) ? teto : mediaTotal), 0)),
    categorias
  };
}

function daysInMonth(competence) {
  const [year, month] = competence.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Alertas do plano:
 * - meses abertos que fecham negativos (cenario com plano quando ha plano);
 * - limites do mes atual ja estourados ou que, no ritmo do que ja foi pago, passam
 *   do limite ate o fim do mes (pago / dias passados * dias do mes + a pagar).
 */
export function buildPlanAlerts({ projection, records = [], budgets = [], currentCompetence, today }) {
  const negativeMonths = projection?.status === 'ok'
    ? projection.meses
      .filter((month) => !month.realizado)
      .map((month) => ({ competencia: month.competencia, saldo: projection.tem_plano ? month.saldo_plano : month.saldo_sem_ajuste }))
      .filter((month) => month.saldo < 0)
    : [];

  const limits = [];
  const day = Number(String(today || '').slice(8, 10));
  if (String(today || '').slice(0, 7) === currentCompetence && day > 0) {
    const status = buildBudgetStatus(records, budgets, currentCompetence);
    const total = daysInMonth(currentCompetence);
    const lines = [...(status.total ? [{ ...status.total, categoria: '' }] : []), ...status.categorias];
    lines.forEach((line) => {
      const ritmo = roundCurrency((line.realizado / Math.min(day, total)) * total + line.comprometido);
      if (line.usado > line.limite) {
        limits.push({ id: line.id, categoria: line.categoria, limite: line.limite, valor: line.usado, tipo: 'estourado' });
      } else if (ritmo > line.limite) {
        limits.push({ id: line.id, categoria: line.categoria, limite: line.limite, valor: ritmo, tipo: 'ritmo' });
      }
    });
  }
  return { meses_negativos: negativeMonths, limites: limits };
}

/**
 * Acompanhamento do plano num mes (o plano salvo = orcamento total):
 * - teto de variaveis = orcamento total - compromissos do mes;
 * - meta de sobra = entradas - orcamento total;
 * - mes aberto: quanto ja foi de variaveis, quanto resta e quanto por dia ate o fim;
 * - estado: 'estourado' (variaveis acima do teto), 'alerta' (no ritmo de passar), 'ok'.
 * @param today 'AAAA-MM-DD' (para o ritmo e os dias restantes do mes atual)
 */
export function buildPlanStatus({ snapshot, budgets = [], competence, today }) {
  const limite = totalBudgetLimit(budgets, competence);
  if (limite === null) return { status: 'sem_plano', competencia: competence };
  const figures = snapshotFigures(snapshot);
  if (!figures || figures.competencia !== competence) return { status: 'sem_resumo', competencia: competence, limite_total: limite };

  const todayMonth = String(today || '').slice(0, 7);
  const fechado = Boolean(todayMonth) && competence < todayMonth;
  const total = daysInMonth(competence);
  const day = competence === todayMonth ? Math.min(Math.max(Number(String(today).slice(8, 10)) || 1, 1), total) : total;
  const teto = roundCurrency(Math.max(limite - figures.compromissos, 0));
  const disponivel = roundCurrency(teto - figures.variaveis);
  const diasRestantes = fechado ? 0 : total - day + 1;
  const ritmo = fechado || competence !== todayMonth ? figures.variaveis : roundCurrency((figures.variaveis / day) * total);
  let estado = 'ok';
  if (figures.variaveis > teto) estado = 'estourado';
  else if (!fechado && ritmo > teto) estado = 'alerta';

  return {
    status: 'ok',
    competencia: competence,
    fechado,
    limite_total: limite,
    entradas: figures.entradas,
    compromissos: figures.compromissos,
    teto_variaveis: teto,
    variaveis: figures.variaveis,
    disponivel,
    dias_restantes: diasRestantes,
    por_dia: diasRestantes > 0 && disponivel > 0 ? roundCurrency(disponivel / diasRestantes) : 0,
    ritmo_variaveis: ritmo,
    meta_sobra: roundCurrency(figures.entradas - limite),
    sobra_real: roundCurrency(figures.entradas - figures.saidas),
    sobra_se_seguir: roundCurrency(figures.entradas - figures.compromissos - Math.max(figures.variaveis, teto)),
    estado
  };
}
