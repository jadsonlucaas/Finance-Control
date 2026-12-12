import { describe, expect, it } from 'vitest';
import {
  buildRefreshedPercentageOccurrence,
  isPercentageOccurrenceAutoRefreshable,
  markPercentageOccurrenceManualEdit
} from '../../src/domain/percentage-rules.js';
import { buildEditedSaidaPayload } from '../../src/domain/recordPayloads.js';

const now = () => '2026-12-12T12:00:00.000Z';

// Dizimo 5% salvo em jan/2027 antes da H.E. entrar: 5% de 5.772,89.
const persisted = {
  id: 'percentage_exit_dizimo_jadson_2027_01',
  type: 'saida',
  person: 'Jadson',
  description: 'Dízimo (5,00%)',
  amount: 288.64,
  status: 'Em aberto',
  paid_at: '',
  archived: false,
  competence: '2027-01',
  cycle: 'INICIO_MES',
  generated_percentage_rule: true,
  percentage_rule_id: 'pct_dizimo',
  percentage_rate: 5,
  percentage_base: 'base_total',
  percentage_base_amount: 5772.89,
  virtual_record: false
};

// Mesmo mes calculado agora, com H.E. de 2.125,31.
const live = {
  ...persisted,
  amount: 394.91,
  percentage_base_amount: 7898.2,
  virtual_record: true
};

describe('recalculo de ocorrencias percentuais salvas', () => {
  it('atualiza o valor de uma ocorrencia em aberto quando a base do mes muda', () => {
    const updated = buildRefreshedPercentageOccurrence(persisted, live, now);
    expect(updated).toMatchObject({
      id: persisted.id,
      amount: 394.91,
      percentage_base_amount: 7898.2,
      status: 'Em aberto',
      virtual_record: false,
      updated_at: now()
    });
  });

  it('nao devolve nada quando o valor ja esta certo', () => {
    expect(buildRefreshedPercentageOccurrence({ ...persisted, amount: 394.91, percentage_base_amount: 7898.2 }, live, now)).toBeNull();
  });

  it('mantem fixo o que foi pago, arquivado ou editado a mao', () => {
    expect(buildRefreshedPercentageOccurrence({ ...persisted, status: 'Pago', paid_at: '2027-01-05' }, live, now)).toBeNull();
    expect(buildRefreshedPercentageOccurrence({ ...persisted, archived: true }, live, now)).toBeNull();
    expect(buildRefreshedPercentageOccurrence({ ...persisted, percentage_materialization_manual_edit: true }, live, now)).toBeNull();
    expect(isPercentageOccurrenceAutoRefreshable({ ...persisted, virtual_record: true })).toBe(false);
  });

  it('nao zera a ocorrencia quando o calculo atual nao tem base', () => {
    expect(buildRefreshedPercentageOccurrence(persisted, null, now)).toBeNull();
    expect(buildRefreshedPercentageOccurrence(persisted, { ...live, amount: 0 }, now)).toBeNull();
  });

  it('acompanha mudanca de percentual da regra', () => {
    const updated = buildRefreshedPercentageOccurrence(persisted, {
      ...live,
      amount: 789.82,
      description: 'Dízimo (10,00%)',
      percentage_rate: 10
    }, now);
    expect(updated).toMatchObject({ amount: 789.82, description: 'Dízimo (10,00%)', percentage_rate: 10 });
  });
});

describe('edicao manual de ocorrencia percentual', () => {
  it('marca como editada a mao quando o valor muda', () => {
    expect(markPercentageOccurrenceManualEdit(persisted, { ...persisted, amount: 300 }))
      .toMatchObject({ amount: 300, percentage_materialization_manual_edit: true });
  });

  it('nao marca quando so outros campos mudam ou o registro nao e de regra', () => {
    expect(markPercentageOccurrenceManualEdit(persisted, { ...persisted, description: 'x' }))
      .not.toHaveProperty('percentage_materialization_manual_edit');
    expect(markPercentageOccurrenceManualEdit({ type: 'saida', amount: 10 }, { amount: 20 }))
      .not.toHaveProperty('percentage_materialization_manual_edit');
  });

  it('formulario de saida marca a ocorrencia editada', () => {
    const payload = buildEditedSaidaPayload(persisted, {
      person: 'Jadson',
      macro: 'FIXO',
      subcategory: 'Outros',
      description: 'Dízimo (5,00%)',
      amount: 250,
      status: 'Em aberto',
      competence: '2027-01',
      cycle: 'INICIO_MES'
    });
    expect(payload.percentage_materialization_manual_edit).toBe(true);
    expect(payload.generated_percentage_rule).toBe(true);
  });
});
