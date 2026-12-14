import { describe, expect, it } from 'vitest';
import {
  buildMonthlySnapshot,
  classifyExpense,
  monthlySnapshotMonths,
  monthlySnapshotSignature
} from '../../src/domain/monthlySnapshots.js';

const NOW = '2026-12-14T00:00:00.000Z';

// Entrada consolidada como o Dashboard devolve: duas visoes (inicio do mes e quinzena).
const consolidated = { person: 'Ana', competence: '2027-01', salaryBase: 5000, hourExtra: 800, outrosProventos: 0, inss: 600, irrf: 150, outrosDescontos: 0, liquido: 5050, adiantamentoQuinzena: 2000 };
const incomes = [
  { ...consolidated, cycleView: 'INICIO_MES', cardLiquido: 3050 },
  { ...consolidated, cycleView: 'QUINZENA', cardLiquido: 2000 }
];

const expenses = [
  { type: 'saida', status: 'Pago', amount: 1700, macro_category: 'FIXO', category_name: 'Moradia' },
  { type: 'saida', status: 'Em aberto', amount: 290, total_installments: 21, installment_no: 2, category_name: 'Casa' },
  { type: 'saida', status: 'Em aberto', amount: 250, generated_percentage_rule: true, category_name: 'Dizimo' },
  { type: 'saida', status: 'Em aberto', amount: 120.5, macro_category: 'VARIAVEL', category_name: 'Lazer' },
  { type: 'saida', status: 'Pago', amount: 300, macro_category: 'VARIAVEL', category_name: 'Lazer' },
  { type: 'saida', status: 'Cancelado', amount: 999, category_name: 'Lazer' }
];

describe('monthly snapshots (resumo mensal do planejamento)', () => {
  it('soma o liquido das duas visoes e conta o bruto uma vez por pessoa', () => {
    const snapshot = buildMonthlySnapshot({ uid: 'u1', competence: '2027-01', incomes, expenses, calculatedAt: NOW });
    expect(snapshot.entradas).toEqual({ total: 5050, salario_bruto: 5000, horas_extras: 800, outros_proventos: 0, inss: 600, irrf: 150, outros_descontos: 0 });
  });

  it('separa saidas em fixas, parcelas, regras e variaveis, so pagas e em aberto', () => {
    const snapshot = buildMonthlySnapshot({ uid: 'u1', competence: '2027-01', incomes, expenses, calculatedAt: NOW });
    expect(snapshot.saidas).toEqual({ total: 2660.5, pagas: 2000, em_aberto: 660.5, fixas: 1700, variaveis: 420.5, parcelas: 290, regras_percentuais: 250 });
    expect(snapshot.saldo_previsto).toBe(2389.5);
    expect(snapshot.quantidade_saidas).toBe(5);
    expect(snapshot.categorias[0]).toEqual({ nome: 'Moradia', total: 1700, compromissado: 1700 });
    expect(snapshot.categorias.find((item) => item.nome === 'Lazer')).toEqual({ nome: 'Lazer', total: 420.5, compromissado: 0 });
    expect(snapshot).toMatchObject({ owner_uid: 'u1', competence: '2027-01', schema_version: 1, source: 'dashboard', calculated_at: NOW });
  });

  it('classifica recorrencia como fixa e ocorrencia virtual de regra como regra', () => {
    expect(classifyExpense({ recurrence_series_id: 'r1' })).toBe('fixas');
    expect(classifyExpense({ virtual: true, percentage: 5 })).toBe('regras_percentuais');
    expect(classifyExpense({ macro_category: 'VARIAVEL' })).toBe('variaveis');
  });

  it('assinatura ignora a hora do calculo', () => {
    const a = buildMonthlySnapshot({ uid: 'u1', competence: '2027-01', incomes, expenses, calculatedAt: NOW });
    const b = buildMonthlySnapshot({ uid: 'u1', competence: '2027-01', incomes, expenses, calculatedAt: '2026-12-15T00:00:00.000Z' });
    expect(monthlySnapshotSignature(a)).toBe(monthlySnapshotSignature(b));
  });

  it('janela de 3 meses para tras e 12 para frente, virando o ano', () => {
    const months = monthlySnapshotMonths('2026-12');
    expect(months).toHaveLength(16);
    expect(months[0]).toBe('2026-09');
    expect(months.at(-1)).toBe('2027-12');
  });

  it('recusa competencia invalida e usuario vazio', () => {
    expect(() => buildMonthlySnapshot({ uid: '', competence: '2027-01' })).toThrow('AUTH_REQUIRED');
    expect(() => buildMonthlySnapshot({ uid: 'u1', competence: '2027-13' })).toThrow('INVALID_COMPETENCE');
  });
});
