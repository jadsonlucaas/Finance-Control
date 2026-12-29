import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';
import { DEFAULT_CATEGORIES } from '../../../services/whatsapp-api/src/references.js';
import { appPayrollFigures, normalizePayslip, resolvePayslipPerson } from '../../../services/whatsapp-api/src/payslipImport.js';
import { buildPersonMonthlyEntryConsolidation } from '../../../src/application/entries/consolidatePersonMonthlyEntry.js';
import { isLooseEntry } from '../../../src/application/selectors/looseEntries.js';
import { validateFinanceRecord } from '../../../src/domain/records/index.js';

const API_KEY = 'test-key-123';
const PHONE_BR = '+55 92 99999 0000';
const PHONE_ES = '+34 600 000 000';
const UID = 'user-a';

// Dados ficticios: pessoa "Maria Teste", salario 5.000, quinzenal, H.E. de 999,50 lancadas em jan/2027.
const BASE_RECORDS = [
  { id: 'p1', type: 'pessoa', person: 'Maria', receiving_type: 'quinzenal' },
  { id: 'p2', type: 'pessoa', person: 'Carlos' },
  { id: 's1', type: 'salario_historico', person: 'Maria', salary_base: 5000, start_date: '2026-01-01', end_date: '' },
  { id: 'h1', type: 'controle_horas', person: 'Maria', competence: '2027-01', hour_entry_type: 'Hora Extra', financial_total: 999.5 },
  { id: 'h2', type: 'controle_horas', person: 'Maria', competence: '2026-12', hour_entry_type: 'Hora Extra', financial_total: 500 }
];

const HOLERITE = {
  empresa: 'Empresa Exemplo',
  nome: 'MARIA TESTE DA SILVA',
  referencia: '2026-12',
  liquido: 1960,
  linhas: [
    { descricao: 'SALARIO', valor: 4833.33, tipo: 'salario' },
    { descricao: 'LIC. MEDICA', valor: 166.67, tipo: 'salario' },
    { descricao: 'H.EXTRA 60%', valor: 1000, tipo: 'hora_extra' },
    { descricao: 'INT.S/DSR', valor: 300, tipo: 'dsr' },
    { descricao: '13 SAL.DIF.MEDIA', valor: 200, tipo: 'decimo_terceiro' },
    { descricao: 'FARMACIA', valor: 40, tipo: 'desconto' },
    { descricao: 'I.N.S.S.', valor: 900, tipo: 'inss' },
    { descricao: 'I.N.S.S. 13 SALARIO', valor: 500, tipo: 'inss' },
    { descricao: 'I.R.R.F.', valor: 1000, tipo: 'irrf' },
    { descricao: 'I.R.R.F. 13o SALARIO', valor: 100, tipo: 'irrf_13' },
    { descricao: 'ADIANT. SALARIO', valor: 2000, tipo: 'adiantamento' }
  ]
};

function setup({ phone = PHONE_BR, records = BASE_RECORDS } = {}) {
  const shared = DEFAULT_CATEGORIES.map((item, index) => ({ id: `cat_${index}`, type: 'categoria', category_name: item.nome, macro_category: item.macro }));
  const store = createMemoryStore({ [UID]: records }, { shared });
  const resolver = createPhoneResolver(parsePhoneLinks(JSON.stringify([{ telefone: phone, uid: UID, chatwootAccountId: '3' }])));
  let counter = 0;
  let current = new Date('2026-12-29T12:00:00Z');
  const app = createApp({ store, resolver, apiKey: API_KEY, now: () => current, logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }, newId: () => `id-${++counter}` });
  const call = (route, body) => app.handle({ method: 'POST', path: `/internal/whatsapp/${route}`, headers: { 'x-api-key': API_KEY }, body: { telefone: phone, accountId: 3, ...body } });
  const entries = async () => (await store.listFinanceRecords(UID)).filter((record) => record.type === 'entrada' && record.archived !== true);
  const tick = (ms) => { current = new Date(current.getTime() + ms); };
  return { store, call, entries, tick };
}

describe('whatsapp-api: holerite', () => {
  it('normaliza: competencia = mes seguinte e INSS/IRRF do 13o separados', () => {
    const payslip = normalizePayslip(HOLERITE);
    expect(payslip.competencia).toBe('2027-01');
    expect(payslip.linhas.find((line) => line.descricao === 'I.N.S.S. 13 SALARIO').tipo).toBe('inss_13');
    expect(payslip.linhas.find((line) => line.descricao === 'I.N.S.S.').tipo).toBe('inss');
    expect(() => normalizePayslip({ ...HOLERITE, referencia: 'dez' })).toThrow();
  });

  it('acha a pessoa pelo nome impresso e pede o nome quando nao da para saber', () => {
    expect(resolvePayslipPerson(normalizePayslip(HOLERITE), BASE_RECORDS)).toBe('Maria');
    expect(() => resolvePayslipPerson(normalizePayslip({ ...HOLERITE, nome: 'JOAO' }), BASE_RECORDS)).toThrow(/Carlos, Maria/);
    expect(resolvePayslipPerson(normalizePayslip({ ...HOLERITE, nome: 'JOAO', pessoa: 'carlos' }), BASE_RECORDS)).toBe('Carlos');
    expect(resolvePayslipPerson(normalizePayslip({ ...HOLERITE, pessoa: 'dezembro' }), BASE_RECORDS)).toBe('Maria');
  });

  it('calcula salario, H.E., DSR e quinzena como o app', () => {
    const figures = appPayrollFigures(BASE_RECORDS, 'Maria', '2027-01');
    expect(figures.salario).toBe(5000);
    expect(figures.horaExtra).toBe(999.5);
    expect(figures.adiantamento).toBe(2000);
    // dez/2026: 26 dias uteis e 5 de descanso (4 domingos + 25/12).
    expect(figures.dsr).toBe(192.21);
  });

  it('confere, mostra o resumo e so grava o que o app nao calcula depois do sim', async () => {
    const { call, entries } = setup();
    const prepared = await call('acoes/preparar', { acao: 'importar_holerite', dados: HOLERITE });
    expect(prepared.status).toBe(200);
    expect(prepared.body.status).toBe('aguardando_confirmacao');
    const resumo = prepared.body.resposta_usuario;
    expect(resumo).toContain('🧾 *Holerite dez/2026* · Maria → entra em *jan/2027*');
    expect(resumo).toContain('✅ Salário R$ 5.000,00');
    expect(resumo).toContain('✅ Horas extras R$ 1.000,00');
    expect(resumo).toContain('⚠️ DSR R$ 300,00 · app R$ 192,21 (+R$ 107,79)');
    expect(resumo).toContain('✅ Adiantamento R$ 2.000,00');
    expect(resumo).toContain('• INSS R$ 900,00 (substitui o cálculo)');
    expect(resumo).toContain('• IRRF R$ 1.000,00 (substitui o cálculo)');
    expect(resumo).toContain('• FARMACIA: −R$ 40,00');
    expect(resumo).toContain('• 13º líquido negativo: −R$ 400,00 (R$ 200,00 − R$ 600,00)');
    expect(resumo).toMatch(/Confirma\? \(sim\/não\)$/);
    expect(prepared.body.itens).toBe(4);
    expect(await entries()).toHaveLength(0);

    const confirmed = await call('acoes/confirmar', {});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.resposta_usuario).toContain('4 lançamentos do holerite de dez/2026 de Maria, em jan/2027');
    const saved = await entries();
    expect(saved).toHaveLength(4);
    saved.forEach((record) => {
      expect(validateFinanceRecord(record).isValid).toBe(true);
      expect(record).toMatchObject({ person: 'Maria', competence: '2027-01', status: 'Pago', import_source: 'holerite' });
      expect(record.id).toMatch(/^holerite_[0-9a-f]+_\d$/);
      // Nada do holerite vira "entrada avulsa" nem salario.
      expect(isLooseEntry(record)).toBe(false);
    });

    // A tela de Entradas passa a usar INSS/IRRF do holerite e soma os outros descontos.
    const all = [...BASE_RECORDS, ...saved];
    const consolidated = buildPersonMonthlyEntryConsolidation({ records: all, person: 'Maria', competencia: '2027-01', salaryInfo: { salario: 5000 }, receivingType: 'quinzenal', dsrInfo: { dsr: 192.21 } });
    expect(consolidated.inss).toBe(900);
    expect(consolidated.irrf).toBe(1000);
    expect(consolidated.outrosDescontosManuais).toBe(440);
    expect(consolidated.salaryBase).toBe(5000);
    expect(consolidated.outrosProventos).toBe(0);
  });

  it('13o com liquido positivo vira entrada e responde em espanhol no +34', async () => {
    const { call, entries } = setup({ phone: PHONE_ES });
    const dados = { ...HOLERITE, liquido: 1200, linhas: [{ descricao: '13 SALARIO 2a PARCELA', valor: 2500, tipo: 'decimo_terceiro' }, { descricao: 'INSS 13', valor: 300, tipo: 'inss_13' }, { descricao: 'ADIANT. 13o PAGO EM NOV', valor: 1000, tipo: 'desconto_13' }] };
    const prepared = await call('acoes/preparar', { acao: 'importar_holerite', dados });
    expect(prepared.body.resposta_usuario).toContain('🧾 *Nómina dic/2026*');
    expect(prepared.body.resposta_usuario).toContain('• Paga extra (13º) neta: +');
    expect(prepared.body.resposta_usuario).toMatch(/¿Confirmas\? \(sí\/no\)$/);
    await call('acoes/confirmar', {});
    const [saved] = await entries();
    expect(saved).toMatchObject({ macro_category: 'Rendimento', subcategory: 'Outras receitas', amount: 1200 });
    const consolidated = buildPersonMonthlyEntryConsolidation({ records: [...BASE_RECORDS, saved], person: 'Maria', competencia: '2027-01', salaryInfo: { salario: 5000 } });
    expect(consolidated.outrosProventos).toBe(1200);
    expect(consolidated.salaryBase).toBe(5000);
  });

  it('nao duplica, desfaz e deixa importar de novo', async () => {
    const { call, entries, tick } = setup();
    await call('acoes/preparar', { acao: 'importar_holerite', dados: HOLERITE });
    await call('acoes/confirmar', {});
    tick(60_000);
    const again = await call('acoes/preparar', { acao: 'importar_holerite', dados: HOLERITE });
    expect(again.status).toBe(409);
    expect(again.body.error?.code || again.body.codigo || JSON.stringify(again.body)).toContain('PAYSLIP_ALREADY_IMPORTED');

    const undo = await call('acoes/preparar', { acao: 'desfazer_holerite', dados: {} });
    expect(undo.body.resposta_usuario).toContain('Desfazer o último holerite lançado');
    expect(undo.body.resposta_usuario).toContain('Maria · jan/2027');
    const undone = await call('acoes/confirmar', {});
    expect(undone.body.resposta_usuario).toContain('4 lançamentos arquivados');
    expect(await entries()).toHaveLength(0);

    tick(60_000);
    const reimport = await call('acoes/preparar', { acao: 'importar_holerite', dados: HOLERITE });
    expect(reimport.body.status).toBe('aguardando_confirmacao');
    await call('acoes/confirmar', {});
    expect(await entries()).toHaveLength(4);
  });

  it('INSS ja lancado a mao nao e trocado, e avisa quando o app nao desconta a quinzena', async () => {
    const records = [
      ...BASE_RECORDS.map((record) => (record.id === 'p1' ? { ...record, receiving_type: 'mensal' } : record)),
      { id: 'e1', type: 'entrada', person: 'Maria', competence: '2027-01', macro_category: 'Dedução', subcategory: 'INSS', earning_type: 'INSS', description: 'INSS', amount: 880, status: 'Pago' }
    ];
    const { call } = setup({ records });
    const prepared = await call('acoes/preparar', { acao: 'importar_holerite', dados: HOLERITE });
    const resumo = prepared.body.resposta_usuario;
    expect(resumo).toContain('🔁 INSS já está no app (R$ 880,00); não altero.');
    expect(resumo).not.toContain('• INSS');
    expect(resumo).toContain('⚠️ Adiantamento R$ 2.000,00: o app não desconta.');
    expect(prepared.body.itens).toBe(3);
  });

  it('recusa holerite lido pela metade (so proventos) sem preparar nada', async () => {
    const { call, entries } = setup({ phone: PHONE_ES });
    const dados = { ...HOLERITE, total_descontos: 4540, linhas: HOLERITE.linhas.filter((line) => ['salario', 'hora_extra', 'dsr', 'decimo_terceiro'].includes(line.tipo)) };
    const prepared = await call('acoes/preparar', { acao: 'importar_holerite', dados });
    expect(prepared.status).toBe(422);
    expect(prepared.body.erro.codigo).toBe('PAYSLIP_INCOMPLETE');
    expect(prepared.body.erro.mensagem).toContain('No pude leer la nómina completa');
    const semTotal = await call('acoes/preparar', { acao: 'importar_holerite', dados: { ...dados, total_descontos: 0 } });
    expect(semTotal.body.erro.codigo).toBe('PAYSLIP_INCOMPLETE');
    expect(await entries()).toHaveLength(0);
  });

  it('so conferencia quando nao ha nada a lancar', async () => {
    const { call, entries } = setup();
    const dados = { ...HOLERITE, liquido: 6000, linhas: HOLERITE.linhas.filter((line) => ['salario', 'hora_extra'].includes(line.tipo)) };
    const prepared = await call('acoes/preparar', { acao: 'importar_holerite', dados });
    expect(prepared.body.status).toBe('nada_a_lancar');
    expect(prepared.body.resposta_usuario).toContain('Não há nada novo para lançar.');
    expect(await entries()).toHaveLength(0);
  });
});
