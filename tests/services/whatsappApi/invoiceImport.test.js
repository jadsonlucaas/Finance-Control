import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';
import { DEFAULT_CATEGORIES } from '../../../services/whatsapp-api/src/references.js';
import { normalizeInvoice } from '../../../services/whatsapp-api/src/invoiceImport.js';
import { validateFinanceRecord } from '../../../src/domain/records/index.js';

const API_KEY = 'test-key-123';
const PHONE_ES = '+34 637 210 215';
const PHONE_BR = '+55 92 99999 0000';
const UID = 'user-a';

function setup({ now = new Date('2026-12-01T12:00:00Z'), phone = PHONE_ES, dailyLimits, clock } = {}) {
  const shared = DEFAULT_CATEGORIES.map((item, index) => ({ id: `cat_${index}`, type: 'categoria', category_name: item.nome, macro_category: item.macro }));
  const store = createMemoryStore({ [UID]: [] }, { shared });
  const resolver = createPhoneResolver(parsePhoneLinks(JSON.stringify([{ telefone: phone, uid: UID, chatwootAccountId: '3' }])));
  let counter = 0;
  const app = createApp({ store, resolver, apiKey: API_KEY, now: clock || (() => now), dailyLimits, logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }, newId: () => `id-${++counter}` });
  const call = (route, body) => app.handle({ method: 'POST', path: `/internal/whatsapp/${route}`, headers: { 'x-api-key': API_KEY }, body: { telefone: phone, accountId: 3, ...body } });
  const records = async () => (await store.listFinanceRecords(UID)).filter((record) => record.type === 'saida');
  return { store, call, records };
}

const FATURA = {
  cartao: 'Nubank',
  vencimento: '2026-12-10',
  total: 389.7,
  itens: [
    { descricao: 'IFOOD *RESTAURANTE', valor: 52.9, data: '2026-11-03' },
    { descricao: 'UBER *TRIP', valor: 23.4, data: '2026-11-05' },
    { descricao: 'Netflix', valor: 39.9, data: '2026-11-07' },
    { descricao: 'Loja de Moveis', valor: 250, data: '2026-11-08', parcela: '3/10' },
    { descricao: 'IOF compra internacional', valor: 3.5, data: '2026-11-09' },
    { descricao: 'Estorno Uber', valor: -10 },
    { descricao: 'Pagamento recebido', valor: -1200 },
    { descricao: 'Pagamento de fatura', valor: 1200 }
  ]
};

describe('whatsapp-api: fatura de cartao', () => {
  it('separa compras, creditos e o pagamento da fatura anterior', () => {
    const invoice = normalizeInvoice(FATURA);
    expect(invoice.charges.map((item) => item.descricao)).toEqual(['IFOOD *RESTAURANTE', 'UBER *TRIP', 'Netflix', 'Loja de Moveis', 'IOF compra internacional']);
    expect(invoice.credits).toEqual([{ descricao: 'Estorno Uber', valor: 10 }]);
    expect(invoice.payments).toBe(2);
    expect(invoice.chargesTotal).toBe(369.7);
    expect(invoice.charges[3].parcela).toEqual({ current: 3, total: 10 });
    expect(invoice.charges[4].tarifa).toBe(true);
  });

  it('mostra o resumo e so grava as compras depois do sim', async () => {
    const { call, records } = setup();
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    expect(prepared.status).toBe(200);
    expect(prepared.body.status).toBe('aguardando_confirmacao');
    expect(prepared.body.itens).toBe(5);
    const resumo = prepared.body.resposta_usuario;
    expect(resumo).toContain('🧾 *Factura Nubank* · vence el 10/12/2026');
    expect(resumo).toContain('4 compras');
    expect(resumo).toContain('• Cuotas: 1 compra a plazos');
    expect(resumo).toContain('📅 Cuotas futuras: 7 cuotas de 1 compra a plazos, R$ 1.750,00, hasta 07/2027');
    expect(resumo).toContain('y *7 cuotas futuras* (R$ 1.750,00, hasta 07/2027)');
    expect(resumo).toContain('Intereses/comisiones');
    expect(resumo).toContain('Créditos/devoluciones');
    expect(resumo).toMatch(/¿Confirmas\? \(sí\/no\)$/);
    expect(resumo.length).toBeLessThanOrEqual(1000);
    expect(await records()).toHaveLength(0);

    const confirmed = await call('acoes/confirmar', {});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.resposta_usuario).toContain('5 movimientos apuntados de la factura Nubank');
    expect(confirmed.body.resposta_usuario).toContain('📅 7 cuotas futuras apuntadas hasta 07/2027');
    const all = await records();
    expect(all).toHaveLength(12);
    all.forEach((record) => expect(validateFinanceRecord(record).isValid).toBe(true));
    const saved = all.filter((record) => record.due_date === '2026-12-10');
    expect(saved).toHaveLength(5);
    saved.forEach((record) => {
      expect(record).toMatchObject({ due_date: '2026-12-10', competence: '2026-12', status: 'Em aberto', payment_method: 'Cartão Nubank' });
    });
    // Parcelas 3/10 (nesta fatura) a 10/10, uma por mes, na mesma serie (tela Parcelamentos).
    const series = all.filter((record) => record.is_installment).sort((a, b) => a.installment_no - b.installment_no);
    expect(series.map((record) => record.installment_no)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(series.map((record) => record.parent_id)).size).toBe(1);
    expect(series.map((record) => record.due_date)).toEqual(['2026-12-10', '2027-01-10', '2027-02-10', '2027-03-10', '2027-04-10', '2027-05-10', '2027-06-10', '2027-07-10']);
    expect(series[7]).toMatchObject({ description: 'Loja de Moveis (10/10)', competence: '2027-07', amount: 250, total_installments: 10, purchase_name: 'Loja de Moveis' });
    const byDescription = Object.fromEntries(saved.map((record) => [record.description, record]));
    expect(byDescription['Loja de Moveis (3/10)'].amount).toBe(250);
    expect(byDescription['IFOOD *RESTAURANTE'].category_name).toBe('Alimentação');
    expect(byDescription['UBER *TRIP'].category_name).toBe('Transporte');
    expect(byDescription['UBER *TRIP'].occurred_date).toBe('2026-11-05');
  });

  it('a mesma fatura mandada de novo nao duplica', async () => {
    const { call, records } = setup();
    await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    await call('acoes/confirmar', {});
    const again = await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    expect(again.status).toBe(409);
    expect(again.body.erro.codigo).toBe('INVOICE_ALREADY_IMPORTED');
    expect(await records()).toHaveLength(12);
  });

  it('a fatura do mes seguinte reconhece a parcela ja lancada e nao repete as futuras', async () => {
    const { call, records } = setup({ phone: PHONE_BR });
    await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    await call('acoes/confirmar', {});
    const before = (await records()).length;
    const next = { cartao: 'Nubank', vencimento: '2027-01-10', itens: [
      { descricao: 'Loja de Moveis', valor: 250, data: '2026-11-08', parcela: '4/10' },
      { descricao: 'Padaria', valor: 12, data: '2026-12-20' }
    ] };
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: next });
    expect(prepared.body.itens).toBe(1);
    expect(prepared.body.resposta_usuario).toContain('🔁 6 parcelas futuras já estavam no app');
    expect(prepared.body.resposta_usuario).not.toContain('📅');
    await call('acoes/confirmar', {});
    const added = (await records()).slice(before).map((record) => record.description);
    expect(added).toEqual(['Padaria']);
  });

  it('parcela lancada a mao so no mes: lanca as futuras que faltam', async () => {
    const { call, records } = setup({ phone: PHONE_BR });
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Colchao', valor: 287, data: '2026-11-13' } });
    await call('acoes/confirmar', {});
    const dados = { cartao: 'Nubank', vencimento: '2026-12-10', itens: [{ descricao: 'BRANDAO COLCHOES', valor: 287, data: '2026-11-13', parcela: '20/21' }] };
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados });
    expect(prepared.body.status).toBe('aguardando_confirmacao');
    expect(prepared.body.resposta_usuario).toContain('Lanço só as *1 parcela futura* (R$ 287,00, até 01/2027)');
    await call('acoes/confirmar', {});
    const saved = await records();
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({ description: 'BRANDAO COLCHOES (21/21)', due_date: '2027-01-10', installment_no: 21 });
  });

  it('modo total grava um unico lancamento, em portugues para +55', async () => {
    const { call, records } = setup({ phone: PHONE_BR });
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: { ...FATURA, modo: 'total' } });
    expect(prepared.body.resposta_usuario).toContain('🧾 *Fatura Nubank* · vence em 10/12/2026\nTotal: *R$ 389,70*');
    expect(prepared.body.resposta_usuario).toContain('Lanço um único gasto de R$ 389,70');
    expect(prepared.body.resposta_usuario).toMatch(/Confirma\? \(sim\/não\)$/);
    await call('acoes/confirmar', {});
    const saved = await records();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ description: 'Fatura Nubank', amount: 389.7, due_date: '2026-12-10' });
  });

  it('cancelar descarta a importacao', async () => {
    const { call, records } = setup();
    await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    expect((await call('acoes/cancelar', {})).body.status).toBe('cancelado');
    expect(await records()).toHaveLength(0);
  });

  it('valida vencimento e itens', async () => {
    const { call } = setup();
    expect((await call('acoes/preparar', { acao: 'importar_fatura', dados: { ...FATURA, vencimento: '10/12/2026' } })).body.erro.codigo).toBe('INVOICE_DUE_DATE_REQUIRED');
    expect((await call('acoes/preparar', { acao: 'importar_fatura', dados: { ...FATURA, itens: [] } })).body.erro.codigo).toBe('INVOICE_ITEMS_REQUIRED');
    expect((await call('acoes/preparar', { acao: 'importar_fatura', dados: { ...FATURA, itens: [{ descricao: 'Pagamento recebido', valor: -50 }] } })).body.erro.codigo).toBe('INVOICE_ITEMS_REQUIRED');
    expect((await call('acoes/preparar', { acao: 'importar_fatura', dados: { ...FATURA, modo: 'tudo' } })).body.erro.codigo).toBe('INVALID_INVOICE_MODE');
  });
});

describe('whatsapp-api: limite diario de documentos', () => {
  it('autoriza ate o teto e depois devolve a mensagem pronta', async () => {
    const { call, store } = setup({ dailyLimits: { documents: 2 } });
    expect((await call('documento/autorizar', {})).body).toMatchObject({ permitido: true, restantes_hoje: 1 });
    expect((await call('documento/autorizar', {})).body).toMatchObject({ permitido: true, restantes_hoje: 0 });
    const blocked = await call('documento/autorizar', {});
    expect(blocked.status).toBe(200);
    expect(blocked.body.permitido).toBe(false);
    expect(blocked.body.mensagem).toContain('límite de 2 documentos');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const usage = await store.getUsage(UID, '2026-12');
    expect(usage.documents).toBe(2);
  });
});

describe('whatsapp-api: fatura nao duplica o que ja foi lancado', () => {
  it('deixa de fora as compras ja lancadas no app e avisa no resumo', async () => {
    const { call, records } = setup({ phone: PHONE_BR });
    // Lancadas enquanto gastava: iFood no dia (valor igual), Netflix 2 dias depois, parcela 3/10 dos moveis.
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'iFood', valor: 52.9, data: '2026-11-03' } });
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Netflix', valor: 39.9, data: '2026-11-09' } });
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Moveis', parcelas: 10, valor_parcela: 250, vencimento: '2026-10-10' } });
    // Mesmo valor, mas muito longe da data: nao e a mesma compra.
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Uber antigo', valor: 23.4, data: '2026-09-01' } });
    const before = (await records()).length;

    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    expect(prepared.body.status).toBe('aguardando_confirmacao');
    expect(prepared.body.itens).toBe(2);
    expect(prepared.body.ja_lancadas).toBe(3);
    expect(prepared.body.resposta_usuario).toContain('Já lançadas no app (não vou duplicar): 3 compras');
    expect(prepared.body.resposta_usuario).toContain('Lanço *2 lançamentos novos*');
    expect(prepared.body.resposta_usuario).toContain('🔁 7 parcelas futuras já estavam no app');
    expect(prepared.body.resposta_usuario.length).toBeLessThanOrEqual(1000);

    const confirmed = await call('acoes/confirmar', {});
    expect(confirmed.body.resposta_usuario).toContain('3 já estavam no app e não foram duplicadas');
    const added = (await records()).slice(before).map((record) => record.description).sort();
    expect(added).toEqual(['IOF compra internacional', 'UBER *TRIP']);
  });

  it('se tudo ja foi lancado, nao prepara nada', async () => {
    const { call, records } = setup({ phone: PHONE_BR });
    const dados = { cartao: 'Nubank', vencimento: '2026-12-10', itens: [{ descricao: 'Padaria', valor: 12.5, data: '2026-11-20' }] };
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Padaria', valor: 12.5, data: '2026-11-21' } });
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados });
    expect(prepared.body.status).toBe('nada_a_lancar');
    expect(prepared.body.resposta_usuario).toContain('não há nada novo para lançar');
    expect(await records()).toHaveLength(1);
  });

  it('avisa quando a fatura ja foi lancada como um valor so', async () => {
    const { call } = setup({ phone: PHONE_BR });
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Fatura Nubank', valor: 389.7, vencimento: '2026-12-10' } });
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    expect(prepared.body.resposta_usuario).toContain('⚠️ Já existe "Fatura Nubank" de R$ 389,70');
  });
});

describe('whatsapp-api: fatura - categorias e linhas', () => {
  it('usa a categoria que o usuario ja usa para o mesmo estabelecimento e entende o tipo da linha', async () => {
    const { call, records } = setup({ phone: PHONE_BR });
    // Historico: Geralds Burger ja foi lancado como Lazer pelo usuario.
    await call('acoes/preparar', { acao: 'registrar_despesa', dados: { descricao: 'Geralds Burger', valor: 30, categoria: 'Lazer', data: '2026-10-01' } });
    const before = (await records()).length;
    const dados = {
      cartao: 'Bradesco', vencimento: '2026-12-01', total: 400, moeda: 'BRL',
      itens: [
        { descricao: 'GERALDS BURGER LTDA', valor: 45, data: '2026-11-10', tipo: 'compra', categoria: 'Outros' },
        { descricao: 'UBER *TRIP HELP.UBER.COM', valor: 18, data: '2026-11-11', tipo: 'compra', categoria: 'Outros' },
        { descricao: 'AUTO POSTO INTERLAGOS', valor: 50, data: '2026-11-12', tipo: 'compra', categoria: 'Outros' },
        { descricao: 'BRANDAO COLCHOES 01/21', valor: 287, data: '2026-11-13', tipo: 'parcela', categoria: 'Outros' },
        { descricao: 'PAGTO. POR DEB EM C/C', valor: -2321.93, data: '2026-11-05', tipo: 'pagamento', categoria: 'Outros' }
      ]
    };
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados });
    expect(prepared.body.itens).toBe(4);
    expect(prepared.body.resposta_usuario).not.toContain('Créditos');
    expect(prepared.body.resposta_usuario).not.toContain('não bate');
    await call('acoes/confirmar', {});
    const added = Object.fromEntries((await records()).slice(before).filter((record) => record.due_date === '2026-12-01').map((record) => [record.description, record.category_name]));
    expect(added).toEqual({
      'GERALDS BURGER LTDA': 'Lazer',
      'UBER *TRIP HELP.UBER.COM': 'Transporte',
      'AUTO POSTO INTERLAGOS': 'Transporte',
      'BRANDAO COLCHOES (1/21)': 'Outros'
    });
  });

  it('avisa quando a moeda da fatura e diferente da conta', async () => {
    const { call } = setup();
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: { ...FATURA, moeda: 'USD' } });
    expect(prepared.body.resposta_usuario).toContain('Factura en USD y cuenta en BRL');
  });

  it('documento/autorizar devolve as categorias do usuario (sem as de reserva)', async () => {
    const { call } = setup();
    const body = (await call('documento/autorizar', {})).body;
    expect(body.categorias).toContain('Alimentação');
    expect(body.categorias).toContain('Transporte');
    expect(body.categorias).not.toContain('Investimentos');
  });

  it('Pix no credito: lanca so juros/IOF e explica a diferenca do total', async () => {
    const { call, records } = setup();
    const dados = {
      cartao: 'Nubank', vencimento: '2026-12-04', total: 1385.13, fatura_anterior: 775.36,
      itens: [
        { descricao: 'Google Cloud Rcldwq', valor: 150, data: '2026-11-12', tipo: 'compra' },
        { descricao: 'iFood - NuPay', valor: 108.56, data: '2026-11-01', tipo: 'compra' },
        { descricao: 'Outras compras', valor: 813.91, data: '2026-11-20', tipo: 'compra' },
        { descricao: 'Pagamento em 04 NOV', valor: -775.36, data: '2026-11-04', tipo: 'pagamento' },
        { descricao: 'Pagamento em 11 NOV', valor: -150, data: '2026-11-11', tipo: 'pagamento' },
        { descricao: 'Pagamento em 19 NOV', valor: -30, data: '2026-11-19', tipo: 'pagamento' },
        { descricao: 'Pix no crédito', valor: 492.66, encargos: 46.98, data: '2026-11-09', tipo: 'financiamento' }
      ]
    };
    const invoice = normalizeInvoice(dados);
    expect(invoice.financings).toEqual([{ descricao: 'Pix no crédito', valor: 492.66, encargos: 46.98, principal: 445.68 }]);
    const resumo = (await call('acoes/preparar', { acao: 'importar_fatura', dados })).body.resposta_usuario;
    expect(resumo).toContain('apunto solo intereses/impuestos (R$ 46,98');
    expect(resumo).toContain('Total comprobado');
    expect(resumo).toContain('445,68');
    expect(resumo).toContain('180,00');
    expect(resumo).not.toContain('no cuadra');
    await call('acoes/confirmar', {});
    const saved = await records();
    expect(saved).toHaveLength(4);
    const fee = saved.find((record) => record.description === 'Pix no crédito (juros/IOF)');
    expect(fee.amount).toBe(46.98);
    expect(saved.some((record) => record.amount === 492.66 || record.amount === 445.68)).toBe(false);
  });

  it('sem o saldo anterior, tenta deixar de fora o pagamento da fatura anterior', async () => {
    const { call } = setup();
    const dados = {
      cartao: 'Nubank', vencimento: '2026-12-04', total: 900,
      itens: [
        { descricao: 'Mercado', valor: 1000, data: '2026-11-12', tipo: 'compra' },
        { descricao: 'Pagamento recebido', valor: -700, tipo: 'pagamento' },
        { descricao: 'Pagamento parcial', valor: -100, tipo: 'pagamento' }
      ]
    };
    const resumo = (await call('acoes/preparar', { acao: 'importar_fatura', dados })).body.resposta_usuario;
    expect(resumo).toContain('Total comprobado');
    expect(resumo).toContain('− R$ 100,00 pagado antes');
  });

  it('se a diferenca nao se explica, mostra quanto falta', async () => {
    const { call } = setup();
    const dados = { cartao: 'Nubank', vencimento: '2026-12-04', total: 500, itens: [{ descricao: 'Mercado', valor: 300, tipo: 'compra' }] };
    const resumo = (await call('acoes/preparar', { acao: 'importar_fatura', dados })).body.resposta_usuario;
    expect(resumo).toContain('no cuadra');
    expect(resumo).toContain('diferencia');
    expect(resumo).toContain('200,00');
  });

  it('reenviar a fatura lida com uma linha a mais nao duplica o que ja foi importado', async () => {
    const { call, records } = setup();
    const base = {
      cartao: 'Nubank', vencimento: '2026-12-04', total: 300,
      itens: [
        { descricao: 'Mercado', valor: 100, data: '2026-11-10', tipo: 'compra' },
        { descricao: 'Uber', valor: 50, data: '2026-11-12', tipo: 'compra' },
        { descricao: 'Loja X', valor: 150, data: '2026-12-04', tipo: 'compra' }
      ]
    };
    await call('acoes/preparar', { acao: 'importar_fatura', dados: base });
    await call('acoes/confirmar', {});
    expect(await records()).toHaveLength(3);

    const again = { ...base, total: 310, itens: [...base.itens, { descricao: 'Pix no crédito', valor: 60, encargos: 10, data: '2026-11-09', tipo: 'financiamento' }] };
    const prepared = await call('acoes/preparar', { acao: 'importar_fatura', dados: again });
    expect(prepared.body.itens).toBe(1);
    expect(prepared.body.ja_lancadas).toBe(3);
    await call('acoes/confirmar', {});
    const saved = await records();
    expect(saved).toHaveLength(4);
    expect(saved.filter((record) => record.amount === 10)).toHaveLength(1);
    const named = normalizeInvoice({ vencimento: '2026-12-04', itens: [{ descricao: 'JADSON LUCAS DA SILVA', valor: 492.66, encargos: 46.98, tipo: 'financiamento' }] });
    expect(named.charges[0].descricao).toBe('Pix/saque no crédito (juros/IOF)');
  });

  it('desfazer_fatura tambem arquiva as parcelas futuras lancadas pela fatura', async () => {
    const { call, store } = setup();
    await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    await call('acoes/confirmar', {});
    const prepared = await call('acoes/preparar', { acao: 'desfazer_fatura', dados: {} });
    expect(prepared.body.itens).toBe(12);
    expect(prepared.body.resposta_usuario).toContain('• Vence el 10/12/2026');
    await call('acoes/confirmar', {});
    const active = async () => (await store.listFinanceRecords(UID)).filter((record) => record.type === 'saida' && record.archived !== true);
    expect(await active()).toHaveLength(0);

    // Depois de desfeita, a mesma fatura pode ser importada de novo (sem esbarrar nos arquivados).
    const again = await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    expect(again.status).toBe(200);
    expect(again.body.itens).toBe(5);
    expect(again.body.resposta_usuario).toContain('📅 Cuotas futuras: 7 cuotas');
    await call('acoes/confirmar', {});
    expect(await active()).toHaveLength(12);
    // E enquanto essa nova importacao esta ativa, reenviar continua bloqueado.
    expect((await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA })).status).toBe(409);
  });

  it('desfazer_fatura arquiva so a ultima importacao, depois do sim', async () => {
    let current = new Date('2026-12-01T12:00:00Z');
    const { call, store } = setup({ clock: () => current });
    const active = async () => (await store.listFinanceRecords(UID)).filter((record) => record.type === 'saida' && record.archived !== true);
    expect((await call('acoes/preparar', { acao: 'desfazer_fatura', dados: {} })).body.status).toBe('nada_a_desfazer');

    await call('acoes/preparar', { acao: 'importar_fatura', dados: FATURA });
    await call('acoes/confirmar', {});
    const second = { cartao: 'Itaú', vencimento: '2026-12-15', itens: [{ descricao: 'Padaria', valor: 12, data: '2026-11-20' }, { descricao: 'Cinema', valor: 40, data: '2026-11-21' }] };
    current = new Date('2026-12-01T12:05:00Z');
    await call('acoes/preparar', { acao: 'importar_fatura', dados: second });
    await call('acoes/confirmar', {});
    expect(await active()).toHaveLength(14);

    const prepared = await call('acoes/preparar', { acao: 'desfazer_fatura', dados: {} });
    expect(prepared.body.status).toBe('aguardando_confirmacao');
    expect(prepared.body.itens).toBe(2);
    expect(prepared.body.resposta_usuario).toContain('↩️ *Deshacer la última importación de factura*');
    expect(await active()).toHaveLength(14);

    const done = await call('acoes/confirmar', {});
    expect(done.status).toBe(200);
    expect(done.body.resposta_usuario).toContain('2 movimientos archivados');
    const left = await active();
    expect(left).toHaveLength(12);
    expect(left.some((record) => record.due_date === '2026-12-15')).toBe(false);
  });
});
