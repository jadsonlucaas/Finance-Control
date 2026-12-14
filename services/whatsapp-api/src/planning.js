/**
 * Planejamento pelo WhatsApp: diagnostico do mes e projecao (com simulacao de ajustes).
 *
 * Le os resumos mensais que o Dashboard grava em users/{uid}/monthly_snapshots
 * (src/domain/monthlySnapshots.js). So o Dashboard sabe calcular a renda real
 * (salario, quinzena, horas extras, INSS/IRRF) e as regras percentuais; aqui so
 * se somam os numeros ja prontos e se monta uma frase no idioma do usuario.
 *
 * Gastos variaveis futuros ainda nao estao lancados: a projecao usa a media dos
 * ultimos meses fechados (cenario "sem ajuste") e o teto do plano (orcamento total
 * menos compromissos, ou o teto/cortes simulados) no cenario "com plano".
 */
import { limitForCompetence, normalizeBudget, TOTAL_BUDGET_ID } from '../../../src/domain/budgets.js';
import { shiftCompetence } from '../../../src/core/recordsHistoryWindow.js';
import { ApiError } from './errors.js';
import { formatMoney, parseAmount, roundCurrency } from './money.js';
import { isCompetence } from './dates.js';

export const PLANNING_DEFAULT_MONTHS = 6;
export const PLANNING_MAX_MONTHS = 12;
export const PLANNING_AVERAGE_MONTHS = 3;
export const PLANNING_MAX_CUTS = 10;
const MAX_FUTURE_MONTHS = 12;

const MONTHS = {
  pt: ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'],
  es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
};

function isSpanish(locale) {
  return String(locale || '').toLowerCase().startsWith('es');
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function monthShort(competence, es) {
  const [year, month] = String(competence).split('-');
  return `${MONTHS[es ? 'es' : 'pt'][Number(month) - 1]}/${year.slice(2)}`;
}

function signedMoney(value) {
  const rounded = roundCurrency(value);
  if (rounded < 0) return `−${formatMoney(-rounded)}`;
  return `+${formatMoney(rounded)}`;
}

function percent(part, whole) {
  if (!whole) return '0%';
  return `${Math.round((part / whole) * 100)}%`;
}

/** Numeros de um resumo mensal, com zero no que faltar. */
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

function totalBudgetLimit(budgets, competence) {
  const raw = (budgets || []).find((budget) => budget?.id === TOTAL_BUDGET_ID || budget?.scope === 'total');
  const budget = raw ? normalizeBudget(raw, raw.id) : null;
  if (!budget) return null;
  const limit = limitForCompetence(budget, competence);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

/** Cortes simulados: [{categoria, valor}] (ou o mesmo em texto JSON vindo da IA). */
export function parseCuts(value) {
  let list = value;
  if (typeof list === 'string') {
    if (!list.trim()) return [];
    try {
      list = JSON.parse(list);
    } catch {
      throw new ApiError(400, 'INVALID_CUTS', 'cortes deve ser uma lista de {categoria, valor}.');
    }
  }
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) list = [list];
  if (list.length > PLANNING_MAX_CUTS) throw new ApiError(400, 'INVALID_CUTS', `No maximo ${PLANNING_MAX_CUTS} cortes.`);
  return list.map((item) => {
    const valor = parseAmount(item?.valor);
    if (!Number.isFinite(valor) || valor <= 0) throw new ApiError(400, 'INVALID_CUTS', 'Cada corte precisa de um valor positivo.');
    return { categoria: String(item?.categoria || '').trim().slice(0, 80), valor: roundCurrency(valor) };
  });
}

function optionalAmount(value, code) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = parseAmount(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new ApiError(400, code, 'Valor invalido.');
  return roundCurrency(parsed);
}

/** Meses que a rota precisa ler: media (3 meses antes do atual) ate o fim do horizonte. */
export function planningReadRange({ currentCompetence, inicio, meses }) {
  const from = [shiftCompetence(currentCompetence, -PLANNING_AVERAGE_MONTHS), inicio].sort()[0];
  const to = shiftCompetence(inicio, meses - 1);
  return { from, to };
}

const MONTH_WORDS = [
  ['jan', 'janeiro', 'enero', 'ene'],
  ['fev', 'fevereiro', 'febrero', 'feb'],
  ['mar', 'marco', 'marzo'],
  ['abr', 'abril'],
  ['mai', 'maio', 'mayo', 'may'],
  ['jun', 'junho', 'junio'],
  ['jul', 'julho', 'julio'],
  ['ago', 'agosto'],
  ['set', 'setembro', 'septiembre', 'sep', 'setiembre'],
  ['out', 'outubro', 'octubre', 'oct'],
  ['nov', 'novembro', 'noviembre'],
  ['dez', 'dezembro', 'diciembre', 'dic']
];

/**
 * "junho", "hasta junio", "dezembro de 2027", "jun/27", "2027-06" -> 'AAAA-MM' (a proxima
 * ocorrencia a partir de `inicio`). A IA so copia a palavra; a conta do mes fica aqui.
 */
export function parseMonthText(text, inicio) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (isCompetence(raw)) return raw;
  const clean = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = clean.split(/[^a-z0-9]+/).filter(Boolean);
  const monthIndex = MONTH_WORDS.findIndex((names) => words.some((word) => names.includes(word)));
  if (monthIndex < 0) throw new ApiError(400, 'INVALID_MONTH_TEXT', 'Mes final nao reconhecido.');
  const yearWord = words.find((word) => /^(\d{4}|\d{2})$/.test(word));
  const month = String(monthIndex + 1).padStart(2, '0');
  if (yearWord) return `${yearWord.length === 2 ? `20${yearWord}` : yearWord}-${month}`;
  const [startYear] = inicio.split('-').map(Number);
  const sameYear = `${startYear}-${month}`;
  return sameYear >= inicio ? sameYear : `${startYear + 1}-${month}`;
}

/** "ate junho", "até o fim de junho", "hasta junio", "hasta el mes de junio de 2027" na mensagem do usuario. */
export function monthFromUserText(text, inicio) {
  const clean = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().slice(0, 300);
  const match = clean.match(/\b(?:ate|hasta)\s+(?:(?:o|a|el|la)\s+)?(?:(?:fim|final|fin)\s+(?:de|del)\s+)?(?:(?:mes)\s+(?:de\s+)?)?([a-z]+(?:\s*(?:de\s+|\/)?\d{2,4})?)/);
  if (!match) return '';
  try {
    return parseMonthText(match[1], inicio);
  } catch {
    return '';
  }
}

export function resolveProjectionRequest(body = {}, currentCompetence) {
  const inicio = body.competencia_inicio || body.competencia || currentCompetence;
  if (!isCompetence(inicio)) throw new ApiError(400, 'INVALID_COMPETENCE', 'Use competencia_inicio no formato AAAA-MM.');
  const lastAllowed = shiftCompetence(currentCompetence, MAX_FUTURE_MONTHS);
  const earliest = shiftCompetence(currentCompetence, -PLANNING_AVERAGE_MONTHS);
  if (inicio > lastAllowed || inicio < earliest) throw new ApiError(400, 'INVALID_COMPETENCE', 'competencia_inicio fora do periodo do planejamento.');
  // "ate junho": a IA manda o mes final (competencia_fim) em vez de contar meses.
  // A mensagem do proprio usuario vale mais que a contagem da IA (que repete chamadas antigas).
  const fim = body.competencia_fim
    || (body.ate ? parseMonthText(body.ate, inicio) : '')
    || monthFromUserText(body.texto_usuario, inicio);
  if (fim !== undefined && fim !== null && fim !== '' && !isCompetence(fim)) throw new ApiError(400, 'INVALID_COMPETENCE', 'Use competencia_fim no formato AAAA-MM.');
  if (fim && fim < inicio) throw new ApiError(400, 'INVALID_COMPETENCE', 'competencia_fim antes de competencia_inicio.');
  let fromEnd = null;
  if (fim) {
    fromEnd = 1;
    while (shiftCompetence(inicio, fromEnd - 1) < fim && fromEnd < PLANNING_MAX_MONTHS) fromEnd += 1;
  }
  const requested = fromEnd ?? (body.meses === undefined || body.meses === null || body.meses === '' ? PLANNING_DEFAULT_MONTHS : Number(body.meses));
  if (!Number.isInteger(requested) || requested < 1) throw new ApiError(400, 'INVALID_MONTHS', 'meses deve ser um numero inteiro de 1 a 12.');
  // O Dashboard so calcula ate 12 meses a frente.
  const lastMonth = [shiftCompetence(inicio, Math.min(requested, PLANNING_MAX_MONTHS) - 1), lastAllowed].sort()[0];
  let meses = 1;
  while (shiftCompetence(inicio, meses - 1) < lastMonth) meses += 1;
  return {
    inicio,
    meses,
    teto_variaveis: optionalAmount(body.teto_variaveis, 'INVALID_CEILING'),
    cortes: parseCuts(body.cortes)
  };
}

function noSnapshotsResult(locale) {
  const es = isSpanish(locale);
  return {
    status: 'sem_resumo',
    resposta_usuario: es
      ? 'Todavía no tengo el resumen de tus meses. Abre la app una vez (la pantalla principal calcula el resumen) y vuelve a preguntarme en un minuto.'
      : 'Ainda não tenho o resumo dos seus meses. Abra o app uma vez (a tela principal calcula o resumo) e me pergunte de novo em um minuto.'
  };
}

/**
 * Projecao mes a mes. Mes passado = realizado; mes atual e futuros = o maior entre o que
 * ja foi lancado e a estimativa de variaveis de cada cenario.
 */
export function buildProjection({ snapshots = [], budgets = [], currentCompetence, request, locale = 'pt-BR' }) {
  const es = isSpanish(locale);
  const byMonth = new Map(snapshots.map(snapshotFigures).filter(Boolean).map((item) => [item.competencia, item]));
  if (!byMonth.size) return noSnapshotsResult(locale);

  const media = variableAverage(byMonth, currentCompetence);
  const cortes = request.cortes || [];
  const totalCortes = roundCurrency(cortes.reduce((sum, item) => sum + item.valor, 0));
  const simulated = request.teto_variaveis !== null || cortes.length > 0;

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
      if (request.teto_variaveis !== null) {
        teto = request.teto_variaveis;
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
    simulacao: simulated ? { teto_variaveis: request.teto_variaveis, cortes } : null,
    media_variaveis: media,
    tem_plano: temPlano,
    meses,
    totais: { acumulado_sem_ajuste: acumuladoSem, acumulado_plano: acumuladoPlano },
    meses_sem_resumo: faltando,
    orcamento_total_sugerido: null
  };
  // Simulacao: orcamento total que leva ao plano no primeiro mes aberto (teto + compromissos).
  const firstOpen = meses.find((month) => !month.realizado && month.teto_variaveis_plano !== null);
  if (simulated && firstOpen) {
    result.orcamento_total_sugerido = { competencia: firstOpen.competencia, valor: roundCurrency(firstOpen.teto_variaveis_plano + firstOpen.compromissos) };
  }
  result.resposta_usuario = projectionText(result, es);
  return result;
}

function projectionText(result, es) {
  const { periodo, meses, media_variaveis: media, tem_plano: temPlano, simulacao, totais } = result;
  const range = `${monthShort(periodo.inicio, es)} a ${monthShort(periodo.fim, es)}`;
  const lines = [];
  lines.push(es ? `📈 *Proyección ${range}*` : `📈 *Projeção ${range}*`);
  if (simulacao) {
    const parts = [];
    if (simulacao.teto_variaveis !== null) parts.push(es ? `tope de gastos variables ${formatMoney(simulacao.teto_variaveis)}` : `teto de gastos variáveis ${formatMoney(simulacao.teto_variaveis)}`);
    simulacao.cortes.forEach((cut) => parts.push(es ? `recortar ${formatMoney(cut.valor)}${cut.categoria ? ` en ${cut.categoria}` : ''}` : `cortar ${formatMoney(cut.valor)}${cut.categoria ? ` em ${cut.categoria}` : ''}`));
    lines.push(es ? `Simulación: ${parts.join(', ')}.` : `Simulação: ${parts.join(', ')}.`);
  }
  lines.push('');
  meses.forEach((month) => {
    const label = monthShort(month.competencia, es);
    const flag = month.sem_resumo ? (es ? ' (sin resumen)' : ' (sem resumo)') : '';
    if (temPlano && !month.realizado) {
      lines.push(`• ${label}: ${es ? 'sin ajuste' : 'sem ajuste'} ${signedMoney(month.saldo_sem_ajuste)} | ${es ? 'con plan' : 'com plano'} ${signedMoney(month.saldo_plano)}${flag}`);
    } else {
      lines.push(`• ${label}: ${signedMoney(month.saldo_sem_ajuste)}${month.realizado ? (es ? ' (cerrado)' : ' (fechado)') : ''}${flag}`);
    }
  });
  lines.push('');
  if (temPlano) {
    lines.push(es
      ? `*Acumulado:* sin ajuste ${signedMoney(totais.acumulado_sem_ajuste)} | con plan ${signedMoney(totais.acumulado_plano)}`
      : `*Acumulado:* sem ajuste ${signedMoney(totais.acumulado_sem_ajuste)} | com plano ${signedMoney(totais.acumulado_plano)}`);
  } else {
    lines.push(`*Acumulado:* ${signedMoney(totais.acumulado_sem_ajuste)}`);
  }
  if (media.base === 'media') {
    lines.push(es
      ? `Gastos variables futuros = promedio de ${media.meses.length} ${media.meses.length === 1 ? 'mes' : 'meses'} (${formatMoney(media.valor)}/mes).`
      : `Gastos variáveis futuros = média de ${media.meses.length} ${media.meses.length === 1 ? 'mês' : 'meses'} (${formatMoney(media.valor)}/mês).`);
  } else {
    lines.push(es ? 'Sin meses anteriores para la media: uso solo lo que ya está apuntado.' : 'Sem meses anteriores para a média: uso só o que já está lançado.');
  }
  const planMonth = meses.find((month) => month.teto_variaveis_plano !== null);
  if (planMonth && !simulacao && planMonth.origem_teto === 'orcamento_total') {
    lines.push(es
      ? `Plan = tu presupuesto total (${formatMoney(planMonth.teto_variaveis_plano)}/mes para variables en ${monthShort(planMonth.competencia, es)}).`
      : `Plano = seu orçamento total (${formatMoney(planMonth.teto_variaveis_plano)}/mês para variáveis em ${monthShort(planMonth.competencia, es)}).`);
  }
  const openPlan = meses.filter((month) => !month.realizado && month.teto_variaveis_plano !== null);
  if (openPlan.length && media.base === 'media' && openPlan.every((month) => month.teto_variaveis_plano >= media.valor)) {
    lines.push(es
      ? 'El tope está por encima de tu promedio: no reduce la proyección. Para ahorrar más, prueba un tope menor.'
      : 'O teto está acima da sua média: ele não reduz a projeção. Para sobrar mais, teste um teto menor.');
  }
  if (result.orcamento_total_sugerido) {
    const sug = result.orcamento_total_sugerido;
    lines.push(es
      ? `Para seguir este plan, di "guarda el plan" (presupuesto total de ${formatMoney(sug.valor)}/mes desde ${monthShort(sug.competencia, es)}).`
      : `Para seguir esse plano, diga "salva o plano" (orçamento total de ${formatMoney(sug.valor)}/mês a partir de ${monthShort(sug.competencia, es)}).`);
  }
  if (!temPlano) {
    lines.push(es
      ? 'Para ver con plan, dime un tope ("¿y si gasto como máximo 3000?") o define un presupuesto total.'
      : 'Para ver com plano, me diga um teto ("e se eu gastar no máximo 3000?") ou defina um orçamento total.');
  }
  if (result.meses_sem_resumo.length) {
    lines.push(es
      ? 'Algunos meses no tienen resumen: abre la app para actualizarlo.'
      : 'Alguns meses estão sem resumo: abra o app para atualizar.');
  }
  return lines.join('\n');
}

/** Diagnostico de um mes: renda, compromissos, variaveis, saldo e o que precisa ajustar. */
export function buildDiagnosis({ snapshots = [], budgets = [], currentCompetence, competencia, locale = 'pt-BR' }) {
  const es = isSpanish(locale);
  const byMonth = new Map(snapshots.map(snapshotFigures).filter(Boolean).map((item) => [item.competencia, item]));
  if (!byMonth.size) return noSnapshotsResult(locale);
  const figures = byMonth.get(competencia);
  if (!figures) {
    return {
      status: 'sem_resumo',
      competencia,
      resposta_usuario: es
        ? `No tengo el resumen de ${monthShort(competencia, es)}. Abre la app para actualizarlo y vuelve a preguntarme.`
        : `Não tenho o resumo de ${monthShort(competencia, es)}. Abra o app para atualizar e me pergunte de novo.`
    };
  }
  const media = variableAverage(byMonth, currentCompetence);
  const passado = competencia < currentCompetence;
  const variaveisPrevistas = passado ? figures.variaveis : Math.max(figures.variaveis, media.valor);
  const saldoLancado = roundCurrency(figures.entradas - figures.saidas);
  const saldoPrevisto = roundCurrency(figures.entradas - figures.compromissos - variaveisPrevistas);
  const tetoParaZerar = roundCurrency(Math.max(figures.entradas - figures.compromissos, 0));
  const limit = totalBudgetLimit(budgets, competencia);
  const categorias = [...figures.categorias]
    .filter((item) => num(item?.total) > 0)
    .sort((a, b) => num(b.total) - num(a.total))
    .slice(0, 5)
    .map((item) => ({ nome: String(item.nome || ''), total: roundCurrency(num(item.total)), compromissado: Boolean(item.compromissado) }));

  const result = {
    status: 'ok',
    competencia,
    realizado: passado,
    entradas: figures.entradas,
    salario_bruto: figures.salario_bruto,
    horas_extras: figures.horas_extras,
    saidas: { total: figures.saidas, pagas: figures.pagas, em_aberto: figures.em_aberto, fixas: figures.fixas, parcelas: figures.parcelas, regras_percentuais: figures.regras_percentuais, variaveis: figures.variaveis },
    compromissos: figures.compromissos,
    saldo_lancado: saldoLancado,
    media_variaveis: media,
    variaveis_previstas: roundCurrency(variaveisPrevistas),
    saldo_previsto: saldoPrevisto,
    teto_variaveis_para_zerar: tetoParaZerar,
    orcamento_total: limit,
    maiores_categorias: categorias,
    calculado_em: figures.calculado_em
  };
  result.resposta_usuario = diagnosisText(result, es);
  return result;
}

function diagnosisText(result, es) {
  const month = monthShort(result.competencia, es);
  const lines = [];
  lines.push(`🩺 *Diagnóstico de ${month}*`);
  lines.push('');
  lines.push(es ? `💰 Ingresos netos: ${formatMoney(result.entradas)}` : `💰 Entradas líquidas: ${formatMoney(result.entradas)}`);
  if (result.horas_extras > 0) lines.push(es ? `   (horas extra brutas: ${formatMoney(result.horas_extras)})` : `   (horas extras brutas: ${formatMoney(result.horas_extras)})`);
  lines.push(es ? `📌 Compromisos: ${formatMoney(result.compromissos)}` : `📌 Compromissos: ${formatMoney(result.compromissos)}`);
  const parts = [];
  if (result.saidas.fixas) parts.push(`${es ? 'fijos' : 'fixas'} ${formatMoney(result.saidas.fixas)}`);
  if (result.saidas.parcelas) parts.push(`${es ? 'cuotas' : 'parcelas'} ${formatMoney(result.saidas.parcelas)}`);
  if (result.saidas.regras_percentuais) parts.push(`${es ? 'reglas %' : 'regras %'} ${formatMoney(result.saidas.regras_percentuais)}`);
  if (parts.length) lines.push(`   (${parts.join(', ')})`);
  lines.push(es ? `🛒 Variables apuntados: ${formatMoney(result.saidas.variaveis)}` : `🛒 Variáveis lançados: ${formatMoney(result.saidas.variaveis)}`);
  if (result.maiores_categorias.length) {
    const top = result.maiores_categorias.slice(0, 3).map((item) => `${item.nome} ${formatMoney(item.total)} (${percent(item.total, result.saidas.total)})`);
    lines.push(es ? `   Mayores: ${top.join(', ')}` : `   Maiores: ${top.join(', ')}`);
  }
  lines.push('');
  if (result.realizado) {
    lines.push(es ? `*Resultado del mes:* ${signedMoney(result.saldo_lancado)}` : `*Resultado do mês:* ${signedMoney(result.saldo_lancado)}`);
  } else {
    lines.push(es ? `*Con lo apuntado hasta ahora:* ${signedMoney(result.saldo_lancado)}` : `*Com o que já está lançado:* ${signedMoney(result.saldo_lancado)}`);
    if (result.media_variaveis.base === 'media' && result.variaveis_previstas > result.saidas.variaveis) {
      lines.push(es
        ? `*Si los variables siguen el promedio* (${formatMoney(result.media_variaveis.valor)}): ${signedMoney(result.saldo_previsto)}`
        : `*Se os variáveis seguirem a média* (${formatMoney(result.media_variaveis.valor)}): ${signedMoney(result.saldo_previsto)}`);
    }
    lines.push(es
      ? `Para cerrar sin números rojos, los variables del mes deben quedar en hasta ${formatMoney(result.teto_variaveis_para_zerar)}.`
      : `Para não fechar no vermelho, os variáveis do mês precisam ficar em até ${formatMoney(result.teto_variaveis_para_zerar)}.`);
  }
  if (result.orcamento_total !== null) {
    lines.push(es ? `Presupuesto total del mes: ${formatMoney(result.orcamento_total)}.` : `Orçamento total do mês: ${formatMoney(result.orcamento_total)}.`);
  }
  return lines.join('\n');
}
