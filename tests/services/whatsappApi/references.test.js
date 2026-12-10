import { describe, expect, it } from 'vitest';
import { autoExpenseCategory, buildPaymentMethods, buildReferenceCatalog, resolveExpenseCategory } from '../../../services/whatsapp-api/src/references.js';
import { buildLancamentos, parseListFilters, toPublicRecord } from '../../../services/whatsapp-api/src/queries.js';
import { actionConfirmation, actionQuestion } from '../../../services/whatsapp-api/src/confirmationText.js';

describe('whatsapp-api: referencias de cadastro', () => {
  it('usa os padroes do app quando nao ha categorias e ignora arquivadas e duplicadas', () => {
    expect(buildReferenceCatalog([]).macros).toEqual(['FIXO', 'VARIAVEL', 'RESERVA']);
    const catalog = buildReferenceCatalog([
      { type: 'categoria', category_name: 'Lazer', macro_category: 'VARIAVEL' },
      { type: 'categoria', category_name: 'lazer ', macro_category: 'VARIAVEL' },
      { type: 'categoria', category_name: 'Velha', macro_category: 'FIXO', archived: true },
      { type: 'macro', macro_category: 'FIXO' }
    ]);
    expect(catalog.categorias).toEqual([{ nome: 'Lazer', macro: 'VARIAVEL' }]);
    expect(catalog.macros).toEqual(['FIXO', 'VARIAVEL']);
  });

  it('ordena formas de pagamento pelo uso e ignora regra percentual', () => {
    const methods = buildPaymentMethods([
      { type: 'saida', payment_method: 'Pix' },
      { type: 'saida', payment_method: 'Nubank' },
      { type: 'saida', payment_method: 'nubank' },
      { type: 'saida', payment_method: 'Regra percentual' },
      { type: 'entrada', payment_method: 'Conta' },
      { type: 'saida', payment_method: 'Antigo', archived: true }
    ]);
    expect(methods).toEqual(['Nubank', 'Pix']);
  });

  it('resolve categoria sem acento e caixa', () => {
    const catalog = buildReferenceCatalog([]);
    expect(resolveExpenseCategory(catalog, 'alimentacao')).toEqual({ category_name: 'Alimentação', macro_category: 'VARIAVEL' });
  });

  it('gasto "com alimentacao" vai para Alimentacao mesmo com a categoria em duas macros', () => {
    const catalog = buildReferenceCatalog([
      { type: 'categoria', category_name: 'Alimentação', macro_category: 'FIXO' },
      { type: 'categoria', category_name: 'Alimentação', macro_category: 'VARIAVEL' },
      { type: 'categoria', category_name: 'Outros', macro_category: 'VARIAVEL' }
    ]);
    expect(autoExpenseCategory(catalog, { descricao: 'Alimentação', categoria: 'Alimentação' }))
      .toEqual({ category_name: 'Alimentação', macro_category: 'VARIAVEL' });
    expect(autoExpenseCategory(catalog, { descricao: 'gasto com alimentacion' }))
      .toEqual({ category_name: 'Alimentação', macro_category: 'VARIAVEL' });
  });
});

describe('whatsapp-api: ultimo lancamento', () => {
  const now = new Date('2026-12-10T20:25:00Z');
  const records = [
    { id: 'cama_21', type: 'saida', description: 'Cama (21/21)', amount: 290, due_date: '2028-08-05', competence: '2028-08', status: 'Em aberto', created_at: '2026-11-16T12:40:00Z' },
    { id: 'novo', type: 'saida', description: 'Alimentação', amount: 10000, occurred_date: '2026-12-10', competence: '2026-12', status: 'Em aberto', created_at: '2026-12-10T20:23:00Z' },
    { id: 'antigo', type: 'saida', description: 'Mercado', amount: 50, occurred_date: '2026-12-01', competence: '2026-12', status: 'Pago' }
  ];

  it('sem competencia, o primeiro e o ultimo cadastrado (nao a parcela de 2028)', () => {
    const result = buildLancamentos(records, parseListFilters({ limite: 1 }, now));
    expect(result.lancamentos[0].id).toBe('novo');
    expect(result.lancamentos[0].cadastrado_em).toBe('2026-12-10T20:23:00Z');
    expect(result.filtros.ordem).toBe('cadastro');
  });

  it('com competencia, a lista do mes segue o vencimento; ordem invalida da erro', () => {
    const result = buildLancamentos(records, parseListFilters({ competencia: '2026-12' }, now));
    expect(result.lancamentos.map((item) => item.id)).toEqual(['novo', 'antigo']);
    expect(result.filtros.ordem).toBe('vencimento');
    expect(() => parseListFilters({ ordem: 'xyz' }, now)).toThrow();
  });
});

describe('whatsapp-api: pagar/editar/excluir no idioma do usuario', () => {
  const record = toPublicRecord({ id: 'n', type: 'saida', description: 'Comida', amount: 10000, category_name: 'Outros', macro_category: 'VARIAVEL', competence: '2026-12', occurred_date: '2026-12-10', status: 'Em aberto' });

  it('conta em espanhol recebe tudo em espanhol, sem macro nem datas ISO', () => {
    const question = actionQuestion('excluir', record, 'es-ES');
    expect(question).toContain('¿Borro este gasto?');
    expect(question).toContain('Otros');
    expect(question).toContain('10/12/2026');
    expect(question).toContain('pendiente');
    expect(question).not.toMatch(/VARIAVEL|2026-12|Vou|despesa/);
    expect(actionConfirmation('excluir', record, 'es-ES')).toMatch(/^🗑️ Borrado: \*Comida\*/);
    expect(actionQuestion('marcar_pago', record, 'es-ES')).toContain('¿Marco como pagado este gasto?');
    expect(actionQuestion('editar', record, 'es-ES', { amount: 50, category_name: 'Alimentação' })).toMatch(/• importe: .*50,00/);
  });

  it('conta em portugues recebe em portugues', () => {
    expect(actionQuestion('excluir', record, 'pt-BR')).toContain('Excluo esta despesa?');
    expect(actionConfirmation('marcar_pago', record, 'pt-BR')).toMatch(/^✅ Marcado como pago/);
  });
});
