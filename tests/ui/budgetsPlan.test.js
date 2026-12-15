import { describe, expect, it, vi } from 'vitest';
import { installBudgetsUi, renderBudgetsView } from '../../src/ui/budgets/budgetsUi.js';
import { buildPlanSnapshots, ceilingAboveAverage, parsePlanAmount, projectPlan, renderPlanView } from '../../src/ui/budgets/planCard.js';
import { buildPlanAlerts, computeProjection, suggestCategoryLimits, variableCategoryAverages } from '../../src/domain/planning.js';
import { buildProjection } from '../../services/whatsapp-api/src/planning.js';
import { ES_ES } from '../../src/i18n/es-ES.js';

function translateText(text) {
  if (ES_ES.messages[text]) return ES_ES.messages[text];
  const found = ES_ES.patterns.find(([regex]) => regex.test(text));
  return found ? text.replace(found[0], found[1]) : text;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const CURRENT = '2026-12';

// Mes ficticio: renda 5000, fixa 1000, variavel conforme o mes (sem dados reais).
const VARIABLE = { '2026-09': 1800, '2026-10': 2000, '2026-11': 2200, '2026-12': 500 };
function monthModel(month) {
  return {
    incomes: [{ amount: 5000 }],
    expenses: [
      { status: 'Em aberto', amount: 1000, macro_category: 'FIXO', category_name: 'Aluguel' },
      ...(VARIABLE[month] ? [{ status: 'Pago', amount: VARIABLE[month], category_name: 'Mercado' }] : [])
    ]
  };
}

describe('plano: calculo compartilhado', () => {
  const snapshots = buildPlanSnapshots({ getMonthModel: monthModel, uid: 'alice', currentCompetence: CURRENT });

  it('monta os resumos da janela do planejamento a partir do Dashboard', () => {
    expect(snapshots).toHaveLength(16);
    expect(snapshots[0].competence).toBe('2026-09');
    expect(buildPlanSnapshots({ getMonthModel: () => null, currentCompetence: CURRENT })).toBeNull();
    // Sem usuario ainda (antes do login) nao quebra.
    expect(buildPlanSnapshots({ getMonthModel: monthModel, uid: '', currentCompetence: CURRENT })).toHaveLength(16);
  });

  it('a tela e o WhatsApp dao os mesmos numeros', () => {
    const request = { inicio: CURRENT, meses: 6, teto_variaveis: 1500, cortes: [] };
    const screen = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, months: 6, ceiling: 1500 });
    const whatsapp = buildProjection({ snapshots, budgets: [], currentCompetence: CURRENT, request });
    expect(screen.meses).toEqual(whatsapp.meses);
    expect(screen.totais).toEqual(whatsapp.totais);
    expect(screen).toEqual(computeProjection({ snapshots, budgets: [], currentCompetence: CURRENT, request }));
  });

  it('sem ajuste usa a media; teto so corta; orcamento total sugerido = teto + compromissos', () => {
    const result = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, months: 6, ceiling: 1500 });
    expect(result.media_variaveis.valor).toBe(2000);
    expect(result.meses[0].saldo_sem_ajuste).toBe(2000);
    expect(result.meses[0].saldo_plano).toBe(2500);
    expect(result.orcamento_total_sugerido).toEqual({ competencia: CURRENT, valor: 2500 });
    const high = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, months: 6, ceiling: 9000 });
    expect(high.totais.acumulado_plano).toBe(high.totais.acumulado_sem_ajuste);
  });

  it('teto pode comecar num mes escolhido; antes dele vale o cenario sem ajuste', () => {
    const result = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, months: 6, ceiling: 1500, startMonth: '2027-03' });
    expect(result.meses.map((m) => m.origem_teto)).toEqual(['', '', '', 'simulacao', 'simulacao', 'simulacao']);
    expect(result.meses[1].saldo_plano).toBe(result.meses[1].saldo_sem_ajuste);
    expect(result.meses[3].saldo_plano).toBe(2500);
    expect(result.orcamento_total_sugerido).toEqual({ competencia: '2027-03', valor: 2500 });
    // Mes fora do periodo volta para o mes atual.
    expect(projectPlan({ snapshots, currentCompetence: CURRENT, ceiling: 1500, startMonth: '2030-01' }).simulacao.teto_inicio).toBe(CURRENT);
  });

  it('teto acima da media avisa que nao muda a projecao', () => {
    const high = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, ceiling: 3000 });
    expect(ceilingAboveAverage(high)).toBe(true);
    expect(renderPlanView({ plan: { months: 6, ceiling: 3000 }, result: high })).toContain('acima do que você costuma gastar');
    const low = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, ceiling: 1500 });
    expect(ceilingAboveAverage(low)).toBe(false);
  });

  it('periodo aceito: 3, 6 ou 12 meses (outro valor volta para 6)', () => {
    expect(projectPlan({ snapshots, currentCompetence: CURRENT, months: 12 }).meses).toHaveLength(12);
    expect(projectPlan({ snapshots, currentCompetence: CURRENT, months: 99 }).meses).toHaveLength(6);
  });

  it('valor do teto: aceita 1.234,56 e 1234.5; recusa texto', () => {
    expect(parsePlanAmount('1.234,56')).toBe(1234.56);
    expect(parsePlanAmount('1234.5')).toBe(1234.5);
    expect(parsePlanAmount('1.500')).toBe(1500);
    expect(parsePlanAmount('€ 3.000')).toBe(3000);
    expect(parsePlanAmount('')).toBeNull();
    expect(Number.isNaN(parsePlanAmount('abc'))).toBe(true);
  });
});

describe('plano: onde cortar e alertas', () => {
  // Categorias ficticias: Mercado 1200 e Lazer 800 de variaveis; Aluguel fixo.
  function model(month) {
    const closed = month < CURRENT;
    return {
      incomes: [{ amount: 5000 }],
      expenses: [
        { status: 'Em aberto', amount: 1000, macro_category: 'FIXO', category_name: 'Aluguel' },
        ...(closed ? [
          { status: 'Pago', amount: 1200, category_name: 'Mercado' },
          { status: 'Pago', amount: 800, category_name: 'Lazer' },
          { status: 'Pago', amount: 50 }
        ] : [])
      ]
    };
  }
  const snapshots = buildPlanSnapshots({ getMonthModel: model, uid: 'alice', currentCompetence: CURRENT });

  it('media de variaveis por categoria, sem fixas', () => {
    expect(variableCategoryAverages(snapshots, CURRENT)).toEqual([
      { nome: 'Mercado', media: 1200 },
      { nome: 'Lazer', media: 800 },
      { nome: 'Sem categoria', media: 50 }
    ]);
  });

  it('sugere limites proporcionais ao teto e marca media acima do limite atual', () => {
    const budgets = [{ id: 'cat_lazer', scope: 'category', category_name: 'Lazer', limits: { '2026-12': 500 } }];
    const result = suggestCategoryLimits({ averages: variableCategoryAverages(snapshots, CURRENT), ceiling: 1025, budgets, competence: '2027-01' });
    expect(result.media_total).toBe(2050);
    expect(result.corte_mensal).toBe(1025);
    expect(result.categorias.map((item) => item.sugerido)).toEqual([600, 400, 25]);
    expect(result.categorias[1]).toMatchObject({ nome: 'Lazer', limite_atual: 500, media_passa_limite: true });
    expect(result.categorias[2].pode_salvar).toBe(false);
    // Teto acima da media: nada a cortar, sugerido = media.
    expect(suggestCategoryLimits({ averages: [{ nome: 'Mercado', media: 100 }], ceiling: 500 }).corte_mensal).toBe(0);
  });

  it('alertas: meses negativos e limites estourados ou no ritmo de estourar', () => {
    const projection = { status: 'ok', tem_plano: false, meses: [
      { competencia: '2026-11', realizado: true, saldo_sem_ajuste: -50 },
      { competencia: '2026-12', realizado: false, saldo_sem_ajuste: -10 },
      { competencia: '2027-01', realizado: false, saldo_sem_ajuste: 300 }
    ] };
    const records = [
      { type: 'saida', status: 'Pago', amount: 300, category_name: 'Lazer', competence: '2026-12' },
      { type: 'saida', status: 'Pago', amount: 700, category_name: 'Mercado', competence: '2026-12' }
    ];
    const budgets = [
      { id: 'cat_lazer', scope: 'category', category_name: 'Lazer', limits: { '2026-12': 500 } },
      { id: 'cat_mercado', scope: 'category', category_name: 'Mercado', limits: { '2026-12': 600 } }
    ];
    const alerts = buildPlanAlerts({ projection, records, budgets, currentCompetence: CURRENT, today: '2026-12-15' });
    expect(alerts.meses_negativos).toEqual([{ competencia: '2026-12', saldo: -10 }]);
    expect(alerts.limites).toEqual([
      { id: 'cat_mercado', categoria: 'Mercado', limite: 600, valor: 700, tipo: 'estourado' },
      { id: 'cat_lazer', categoria: 'Lazer', limite: 500, valor: 620, tipo: 'ritmo' }
    ]);
    // Sem dia valido (ou outro mes), so os meses.
    expect(buildPlanAlerts({ projection, records, budgets, currentCompetence: CURRENT, today: '2027-01-02' }).limites).toEqual([]);
  });

  it('render: bloco Atencao e o quadro de onde cortar', () => {
    const result = projectPlan({ snapshots, currentCompetence: CURRENT, ceiling: 1025 });
    const breakdown = suggestCategoryLimits({ averages: variableCategoryAverages(snapshots, CURRENT), ceiling: 1025, competence: CURRENT });
    const alerts = { meses_negativos: [{ competencia: '2027-02', saldo: -20 }], limites: [{ id: 'total', categoria: '', limite: 900, valor: 950, tipo: 'ritmo' }] };
    const html = renderPlanView({ plan: { months: 6, ceiling: 1025 }, result, alerts, breakdown });
    expect(html).toContain('data-plan-attention="alert"');
    expect(html).toContain('Meses que fecham negativos');
    expect(html).toContain('Orçamento total');
    expect(html).toContain('No ritmo atual');
    expect(html).toContain('data-plan-breakdown');
    expect(html.match(/data-plan-category/g)).toHaveLength(3);
    expect(html).toContain('Para caber no teto, corte');
    expect(html).toContain('data-plan-save-categories');
    const ok = renderPlanView({ plan: { months: 6 }, result: projectPlan({ snapshots, currentCompetence: CURRENT }), alerts: { meses_negativos: [], limites: [] } });
    expect(ok).toContain('Tudo no azul');
    expect(ok).not.toContain('data-plan-breakdown');
  });

  it('salvar limites sugeridos grava cada categoria a partir do mes escolhido', async () => {
    const fake = fakeWindow();
    let listener;
    const service = { subscribeBudgets: (uid, cb) => { listener = cb; return vi.fn(); }, saveBudgetLimit: vi.fn(async () => ({})), deleteBudget: vi.fn() };
    installBudgetsUi(fake.target, { getService: () => service, getUid: () => 'alice', getMonthModel: model, getCurrentCompetence: () => CURRENT, getToday: () => '2026-12-15' });
    fake.target.renderOrcamentos();
    listener([]);
    fake.click({ 'data-budget-view': 'plano' });
    fake.inputs['plan-ceiling'].value = '1025';
    fake.inputs['plan-start'].value = '2027-01';
    fake.submitPlan();
    fake.click({ 'data-plan-save-categories': '' });
    await flush();
    expect(service.saveBudgetLimit.mock.calls).toEqual([
      ['alice', { scope: 'category', category_name: 'Mercado', competence: '2027-01', amount: 600 }],
      ['alice', { scope: 'category', category_name: 'Lazer', competence: '2027-01', amount: 400 }]
    ]);
    expect(fake.view.innerHTML).toContain('Limites salvos para 2 categorias.');
  });

  it('textos em espanhol', () => {
    expect(translateText('No ritmo atual: 950,00 € de 900,00 €')).toBe('Al ritmo actual: 950,00 € de 900,00 €');
    expect(translateText('limite atual 500,00 € · média passa do limite')).toBe('límite actual 500,00 € · el promedio supera el límite');
    expect(translateText('Para caber no teto, corte 1.025,00 € por mês nos gastos variáveis.')).toBe('Para caber en el tope, recorta 1.025,00 € al mes en gastos variables.');
    ['Tudo no azul', 'Meses que fecham negativos:', 'Salvar limites sugeridos por categoria', 'Orçamento total'].forEach((text) => expect(ES_ES.messages[text]).toBeTruthy());
  });
});

describe('plano: render', () => {
  const snapshots = buildPlanSnapshots({ getMonthModel: monthModel, uid: 'alice', currentCompetence: CURRENT });

  it('troca entre Limites do mes e Plano', () => {
    const limits = renderBudgetsView({ competence: CURRENT, records: [], budgets: [], form: {} });
    expect(limits).toContain('data-budget-view="plano"');
    expect(limits).toContain('aria-selected="true" data-budget-view="limites"');
    expect(limits).toContain('id="budget-month"');
    const result = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT });
    const plan = renderBudgetsView({ competence: CURRENT, view: 'plano', plan: { months: 6 }, planResult: result });
    expect(plan).toContain('aria-selected="true" data-budget-view="plano"');
    expect(plan).not.toContain('id="budget-month"');
    expect(plan).toContain('data-plan-view');
  });

  it('sem orcamento total mostra so o cenario sem ajuste e convida a simular', () => {
    const result = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT });
    const html = renderPlanView({ plan: { months: 6 }, result });
    expect(html.match(/data-plan-month=/g)).toHaveLength(6);
    expect(html).toContain('Defina um orçamento total');
    expect(html).not.toContain('data-plan-save');
  });

  it('com simulacao mostra os dois cenarios e o botao de salvar', () => {
    const result = projectPlan({ snapshots, budgets: [], currentCompetence: CURRENT, ceiling: 1500 });
    const html = renderPlanView({ plan: { months: 6, ceiling: 1500, ceilingInput: '1500' }, result });
    expect(html).toContain('Com plano = simulação');
    expect(html).toContain('data-plan-save');
    expect(html).toContain('data-plan-clear');
    expect(html).toContain('O plano guarda');
  });

  it('estados: carregando e sem dados', () => {
    expect(renderPlanView({ plan: {}, unavailable: true })).toContain('aria-busy="true"');
    expect(renderPlanView({ plan: {}, result: { status: 'sem_resumo' } })).toContain('Ainda não há dados para projetar.');
  });

  it('tem traducao para espanhol', () => {
    expect(translateText('Esse teto está acima do que você costuma gastar (2.000,00 €/mês), então a projeção não muda. Para economizar, use um valor menor.'))
      .toBe('Ese tope está por encima de lo que sueles gastar (2.000,00 €/mes), así que la proyección no cambia. Para ahorrar, usa un valor menor.');
    ['Plano', 'A partir de', 'Limites do mês', 'Sem ajuste', 'Com plano', 'Simular um teto', 'Salvar como orçamento total', 'Mês a mês']
      .forEach((text) => expect(ES_ES.messages[text]).toBeTruthy());
    expect(translateText('Saldo acumulado até jun/2027')).toBe('Saldo acumulado hasta jun/2027');
    expect(translateText('O plano guarda 1.000,00 € a mais no período.')).toBe('El plan ahorra 1.000,00 € más en el periodo.');
    expect(translateText('Para seguir essa simulação, o orçamento total fica em 2.500,00 € por mês (teto + compromissos), a partir de dez/2026.'))
      .toBe('Para seguir esta simulación, el presupuesto total queda en 2.500,00 € al mes (tope + compromisos), desde dic/2026.');
  });
});

function fakeWindow() {
  const listeners = {};
  const windowListeners = {};
  const view = { classList: { contains: () => false }, innerHTML: '' };
  const inputs = { 'plan-ceiling': { value: '' }, 'plan-start': { value: '' } };
  const documentRef = {
    getElementById: (id) => (id === 'view-orcamentos' ? view : (inputs[id] || null)),
    querySelector: () => null,
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }
  };
  const target = { document: documentRef, financeApp: {}, allRecords: [], addEventListener: (type, fn) => { (windowListeners[type] ||= []).push(fn); } };
  const form = { querySelector: (selector) => inputs[selector.slice(1)] };
  return {
    target,
    view,
    inputs,
    emitWindow: (type) => (windowListeners[type] || []).forEach((fn) => fn({})),
    submitPlan: () => (listeners.submit || []).forEach((fn) => fn({ target: { closest: (sel) => (sel === '[data-plan-form]' ? form : null) }, preventDefault: vi.fn() })),
    click: (attrs) => (listeners.click || []).forEach((fn) => fn({ target: { closest: () => ({ hasAttribute: (name) => name in attrs, getAttribute: (name) => attrs[name] }) } })),
    change: (id, value) => (listeners.change || []).forEach((fn) => fn({ target: { id, value } }))
  };
}

describe('plano: interacao', () => {
  function setup() {
    const fake = fakeWindow();
    let listener;
    const service = {
      subscribeBudgets: vi.fn((uid, onChange) => { listener = onChange; return vi.fn(); }),
      saveBudgetLimit: vi.fn(async () => ({})),
      deleteBudget: vi.fn()
    };
    const getMonthModel = vi.fn(monthModel);
    const api = installBudgetsUi(fake.target, { getService: () => service, getUid: () => 'alice', getMonthModel, getCurrentCompetence: () => CURRENT });
    fake.target.renderOrcamentos();
    listener([]);
    return { ...fake, service, api, getMonthModel };
  }

  it('abre o Plano, simula um teto e salva como orcamento total', async () => {
    const { view, click, inputs, submitPlan, service } = setup();
    click({ 'data-budget-view': 'plano' });
    expect(view.innerHTML).toContain('data-plan-view');
    expect(view.innerHTML).toContain('id="plan-start"');
    inputs['plan-ceiling'].value = '1.500';
    inputs['plan-start'].value = '2027-02';
    submitPlan();
    expect(view.innerHTML).toContain('data-plan-save');
    click({ 'data-plan-save': '' });
    await flush();
    expect(service.saveBudgetLimit).toHaveBeenCalledWith('alice', { scope: 'total', category_name: '', competence: '2027-02', amount: 2500 });
    expect(view.innerHTML).toContain('Plano salvo como orçamento total.');
    expect(view.innerHTML).not.toContain('data-plan-save');
  });

  it('teto invalido mostra erro e nao simula', () => {
    const { view, click, inputs, submitPlan } = setup();
    click({ 'data-budget-view': 'plano' });
    inputs['plan-ceiling'].value = 'abc';
    submitPlan();
    expect(view.innerHTML).toContain('Informe um valor válido');
    expect(view.innerHTML).not.toContain('data-plan-save');
  });

  it('troca o periodo e reaproveita os resumos ate os lancamentos mudarem', () => {
    const { view, click, change, getMonthModel, emitWindow } = setup();
    click({ 'data-budget-view': 'plano' });
    const calls = getMonthModel.mock.calls.length;
    change('plan-months', '12');
    expect(view.innerHTML.match(/data-plan-month=/g)).toHaveLength(12);
    expect(getMonthModel.mock.calls.length).toBe(calls);
    emitWindow('financeRecordsChanged');
    expect(getMonthModel.mock.calls.length).toBeGreaterThan(calls);
  });
});
