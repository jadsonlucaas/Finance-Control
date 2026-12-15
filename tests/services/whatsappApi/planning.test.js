import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';
import { buildPlanFollowUp, buildProjection, monthFromUserText, parseCuts, parseMonthText, resolveProjectionRequest, variableAverage, snapshotFigures } from '../../../services/whatsapp-api/src/planning.js';

const API_KEY = 'test-key-123';
const PHONE = '+55 11 98888 7777';
const UID = 'user-a';
const OTHER_UID = 'user-b';
const NOW = new Date('2026-12-14T15:00:00Z');

// Numeros ficticios.
function snapshot(competence, { entradas = 4000, fixas = 200, parcelas = 600, regras = 0, variaveis = 3000, categorias = [] } = {}) {
  const total = fixas + parcelas + regras + variaveis;
  return {
    owner_uid: UID,
    competence,
    schema_version: 1,
    source: 'dashboard',
    entradas: { total: entradas, salario_bruto: 5000, horas_extras: 0, outros_proventos: 0, inss: 0, irrf: 0, outros_descontos: 0 },
    saidas: { total, pagas: 0, em_aberto: total, fixas, variaveis, parcelas, regras_percentuais: regras },
    saldo_previsto: entradas - total,
    categorias,
    quantidade_saidas: 10,
    calculated_at: '2026-12-14T12:00:00.000Z'
  };
}

function setup({ snapshots = [], budgets = {} } = {}) {
  const store = createMemoryStore({ [UID]: [], [OTHER_UID]: [] });
  snapshots.forEach((item) => store._setMonthlySnapshot(UID, item.competence, item));
  store._setMonthlySnapshot(OTHER_UID, '2026-12', snapshot('2026-12', { entradas: 999999 }));
  Object.entries(budgets).forEach(([id, data]) => store._setBudget(UID, id, data));
  const resolver = createPhoneResolver(parsePhoneLinks(JSON.stringify([{ telefone: PHONE, uid: UID, chatwootAccountId: '3' }])));
  let counter = 0;
  const app = createApp({ store, resolver, apiKey: API_KEY, now: () => NOW, logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }, newId: () => `id-${++counter}` });
  const call = (route, body = {}) => app.handle({ method: 'POST', path: `/internal/whatsapp/${route}`, headers: { 'x-api-key': API_KEY }, body: { telefone: PHONE, accountId: 3, ...body } });
  return { call, store };
}

const HISTORY = [
  snapshot('2026-09', { variaveis: 3000 }),
  snapshot('2026-10', { variaveis: 3600 }),
  snapshot('2026-11', { variaveis: 3300 }),
  snapshot('2026-12', { variaveis: 1000, categorias: [{ nome: 'Mercado', total: 700, compromissado: false }, { nome: 'Energia', total: 200, compromissado: true }] }),
  snapshot('2027-01', { variaveis: 0 }),
  snapshot('2027-02', { variaveis: 0, parcelas: 300 })
];

describe('planejamento: regras puras', () => {
  it('media de variaveis usa os 3 meses fechados antes do atual', () => {
    const byMonth = new Map(HISTORY.map(snapshotFigures).map((item) => [item.competencia, item]));
    expect(variableAverage(byMonth, '2026-12')).toEqual({ valor: 3300, meses: ['2026-09', '2026-10', '2026-11'], base: 'media' });
  });

  it('valida pedido: meses limitados a 12 a frente, cortes em JSON', () => {
    const request = resolveProjectionRequest({ meses: 20, cortes: '[{"categoria":"Lazer","valor":"300"}]' }, '2026-12');
    expect(request.inicio).toBe('2026-12');
    expect(request.meses).toBe(12);
    expect(request.cortes).toEqual([{ categoria: 'Lazer', valor: 300 }]);
    expect(() => resolveProjectionRequest({ competencia_inicio: '2029-01' }, '2026-12')).toThrow();
    expect(() => parseCuts([{ valor: -1 }])).toThrow();
    // "ate junho" em dezembro = 7 meses, sem a IA contar.
    expect(resolveProjectionRequest({ competencia_fim: '2027-06' }, '2026-12').meses).toBe(7);
    expect(resolveProjectionRequest({ competencia_fim: '2029-06' }, '2026-12').meses).toBe(12);
    expect(() => resolveProjectionRequest({ competencia_fim: '2026-11' }, '2026-12')).toThrow();
    expect(resolveProjectionRequest({ ate: 'hasta junio' }, '2026-12').meses).toBe(7);
  });

  it('mes citado em texto vira competencia (proxima ocorrencia)', () => {
    expect(parseMonthText('junho', '2026-12')).toBe('2027-06');
    expect(parseMonthText('Junio', '2026-12')).toBe('2027-06');
    expect(parseMonthText('dezembro', '2026-12')).toBe('2026-12');
    expect(parseMonthText('março de 2027', '2026-12')).toBe('2027-03');
    expect(parseMonthText('jun/27', '2026-12')).toBe('2027-06');
    expect(parseMonthText('2027-08', '2026-12')).toBe('2027-08');
    expect(parseMonthText('', '2026-12')).toBe('');
    expect(() => parseMonthText('semana que vem', '2026-12')).toThrow();
  });

  it('mensagem do usuario com ate/hasta + mes vence a contagem da IA', () => {
    expect(monthFromUserText('como quedó hasta junio?', '2026-12')).toBe('2027-06');
    expect(monthFromUserText('Como fico até o fim de março de 2027?', '2026-12')).toBe('2027-03');
    expect(monthFromUserText('hasta el mes de agosto', '2026-12')).toBe('2027-08');
    expect(monthFromUserText('como estou este mês?', '2026-12')).toBe('');
    expect(monthFromUserText('ate amanha', '2026-12')).toBe('');
    expect(resolveProjectionRequest({ meses: '6', texto_usuario: 'cómo quedo hasta junio?' }, '2026-12').meses).toBe(7);
  });

  it('sem resumos: pede para abrir o app, sem inventar numeros', () => {
    const result = buildProjection({ snapshots: [], currentCompetence: '2026-12', request: resolveProjectionRequest({}, '2026-12') });
    expect(result.status).toBe('sem_resumo');
    expect(result.resposta_usuario).toMatch(/abra o app/i);
  });
});

describe('whatsapp-api: planejamento', () => {
  it('projecao sem plano usa a media para variaveis futuros', async () => {
    const { call } = setup({ snapshots: HISTORY });
    const response = await call('planejamento/projecao', { meses: 3 });
    expect(response.status).toBe(200);
    const { meses, tem_plano: temPlano, totais } = response.body;
    expect(temPlano).toBe(false);
    expect(meses.map((item) => item.competencia)).toEqual(['2026-12', '2027-01', '2027-02']);
    // 4000 - (200+600) - max(1000, 3300)
    expect(meses[0].saldo_sem_ajuste).toBe(-100);
    expect(meses[2].saldo_sem_ajuste).toBe(4000 - 500 - 3300);
    expect(totais.acumulado_sem_ajuste).toBe(-100 - 100 + 200);
    expect(response.body.resposta_usuario).toContain('Projeção dez/26 a fev/27');
  });

  it('simulacao com teto e corte mostra os dois cenarios', async () => {
    const { call } = setup({ snapshots: HISTORY });
    const response = await call('planejamento/projecao', { meses: 2, teto_variaveis: 2800, cortes: [{ categoria: 'Lazer', valor: 300 }] });
    const [dez, jan] = response.body.meses;
    expect(dez.teto_variaveis_plano).toBe(2500);
    expect(dez.saldo_plano).toBe(4000 - 800 - 2500);
    expect(jan.saldo_plano).toBe(700);
    expect(response.body.resposta_usuario).toMatch(/com plano \+R\$ 700,00/);
    expect(response.body.resposta_usuario).toMatch(/cortar R\$ 300,00 em Lazer/);
    // teto 2500 + compromissos 800 em dez/26
    expect(response.body.orcamento_total_sugerido).toEqual({ competencia: '2026-12', valor: 3300 });
    expect(response.body.resposta_usuario).toContain('salva o plano');
  });

  it('orcamento total salvo vira o plano (teto = limite - compromissos)', async () => {
    const { call } = setup({ snapshots: HISTORY, budgets: { total: { scope: 'total', category_name: '', limits: { '2026-12': 3500 } } } });
    const response = await call('planejamento/projecao', { meses: 2 });
    expect(response.body.tem_plano).toBe(true);
    expect(response.body.meses[1].teto_variaveis_plano).toBe(2700);
    expect(response.body.meses[1].saldo_plano).toBe(500);
    expect(response.body.orcamento_total_sugerido).toBeNull();
  });

  it('teto acima da media nao piora a projecao (teto so corta)', async () => {
    const { call } = setup({ snapshots: HISTORY, budgets: { total: { scope: 'total', category_name: '', limits: { '2026-12': 6000 } } } });
    const response = await call('planejamento/projecao', { meses: 2 });
    const jan = response.body.meses[1];
    expect(jan.teto_variaveis_plano).toBe(5200);
    expect(jan.variaveis_plano).toBe(3300);
    expect(jan.saldo_plano).toBe(jan.saldo_sem_ajuste);
    expect(response.body.resposta_usuario).toContain('não reduz a projeção');
  });

  it('aviso de teto acima da media aparece mesmo com o mes atual ja estourado', async () => {
    const history = HISTORY.map((item) => (item.competence === '2026-12' ? snapshot('2026-12', { variaveis: 7000 }) : item));
    const { call } = setup({ snapshots: history, budgets: { total: { scope: 'total', category_name: '', limits: { '2026-12': 4500 } } } });
    const response = await call('planejamento/projecao', { competencia_fim: '2027-02' });
    expect(response.body.meses).toHaveLength(3);
    expect(response.body.meses[0].saldo_plano).toBe(4000 - 800 - 7000);
    expect(response.body.resposta_usuario).toContain('não reduz a projeção');
  });

  it('diagnostico do mes atual: renda, compromissos, media e teto para nao ficar no vermelho', async () => {
    const { call } = setup({ snapshots: HISTORY });
    const response = await call('planejamento/diagnostico', {});
    expect(response.status).toBe(200);
    const body = response.body;
    expect(body.competencia).toBe('2026-12');
    expect(body.entradas).toBe(4000);
    expect(body.compromissos).toBe(800);
    expect(body.saldo_lancado).toBe(2200);
    expect(body.saldo_previsto).toBe(-100);
    expect(body.teto_variaveis_para_zerar).toBe(3200);
    expect(body.maiores_categorias[0].nome).toBe('Mercado');
    expect(body.resposta_usuario).toContain('Diagnóstico de dez/26');
    expect(body.resposta_usuario).not.toContain('999');
  });

  it('telefone nao vinculado nao le resumo de ninguem', async () => {
    const { call } = setup({ snapshots: HISTORY });
    const response = await call('planejamento/projecao', { meses: 1, telefone: '+34 600 000 000' });
    expect(response.status).toBe(403);
    expect(JSON.stringify(response.body)).not.toContain('999');
  });

  it('sem resumo do usuario: status sem_resumo (nao usa resumo de outra conta)', async () => {
    const { call } = setup({ snapshots: [] });
    const response = await call('planejamento/diagnostico', {});
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('sem_resumo');
  });
});

describe('planejamento: acompanhamento do plano', () => {
  // Dez/26: entradas 4000, compromissos 800, variaveis 1000; orcamento total 2600 => teto 1800.
  const BUDGET = { total: { scope: 'total', limits: { '2026-12': 2600 } } };

  it('mes atual: quanto foi, quanto resta por dia, meta de sobra', async () => {
    const { call } = setup({ snapshots: HISTORY, budgets: BUDGET });
    const response = await call('planejamento/acompanhamento', {});
    expect(response.status).toBe(200);
    const data = response.body.dados || response.body;
    expect(data).toMatchObject({ status: 'ok', competencia: '2026-12', teto_variaveis: 1800, variaveis: 1000, disponivel: 800, dias_restantes: 18, meta_sobra: 1400, estado: 'alerta', ritmo_variaveis: 2214.29 });
    expect(data.resposta_usuario).toContain('Variáveis: R$ 1.000,00 de R$ 1.800,00 ⚠️');
    expect(data.resposta_usuario).toContain('No ritmo atual, o mês fecharia com R$ 2.214,29');
    expect(data.resposta_usuario).toContain('Restam R$ 800,00 para 18 dias');
  });

  it('no ritmo de passar do teto vira alerta; limites de categoria estourados aparecem', () => {
    const records = [{ type: 'saida', status: 'Pago', amount: 300, category_name: 'Lazer', competence: '2026-12' }];
    const budgets = [{ id: 'total', scope: 'total', limits: { '2026-12': 2000 } }, { id: 'cat_lazer', scope: 'category', category_name: 'Lazer', limits: { '2026-12': 200 } }];
    const result = buildPlanFollowUp({ snapshots: HISTORY, budgets, records, currentCompetence: '2026-12', today: '2026-12-14', locale: 'es-ES' });
    expect(result.estado).toBe('alerta');
    expect(result.limites_categoria).toEqual([{ id: 'cat_lazer', categoria: 'Lazer', limite: 200, valor: 300, tipo: 'estourado' }]);
    expect(result.resposta_usuario).toContain('Al ritmo actual');
    expect(result.resposta_usuario).toContain('• Ocio: R$ 300,00 de R$ 200,00 🔴');
  });

  it('sem plano salvo ou sem resumo: explica o que fazer, sem numeros', async () => {
    const { call } = setup({ snapshots: HISTORY });
    const data = (await call('planejamento/acompanhamento', {})).body;
    expect((data.dados || data).status).toBe('sem_plano');
    expect(buildPlanFollowUp({ snapshots: [], budgets: [{ id: 'total', scope: 'total', limits: { '2026-12': 1 } }], currentCompetence: '2026-12', today: '2026-12-14' }).status).toBe('sem_resumo');
  });

  it('isolamento: telefone nao vinculado nao le o plano de ninguem', async () => {
    const { call } = setup({ snapshots: HISTORY, budgets: BUDGET });
    const response = await call('planejamento/acompanhamento', { telefone: '+34 600 000 000' });
    expect(response.status).toBe(403);
  });
});
