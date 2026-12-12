import { describe, expect, it } from 'vitest';
import {
  buildOvertimeMonthlyChart,
  getWorkedCompetence,
  listOvertimePeople
} from '../../../src/application/readModels/overtimeMonthlyChartReadModel.js';

function overtime(overrides = {}) {
  return {
    id: overrides.id || `he-${Math.random()}`,
    type: 'controle_horas',
    hour_control_type: 'Hora Extra',
    person: 'Ana',
    competence: '2026-11',
    occurred_date: '2026-10-10',
    net_minutes: 120,
    financial_total: 100,
    ...overrides
  };
}

describe('overtimeMonthlyChartReadModel', () => {
  it('liga cada competencia de pagamento ao mes trabalhado (anterior)', () => {
    expect(getWorkedCompetence('2026-11')).toBe('2026-10');
    expect(getWorkedCompetence('2026-01')).toBe('2025-12');
  });

  it('soma horas, H.E. e DSR por competencia de pagamento', () => {
    const model = buildOvertimeMonthlyChart({
      records: [
        overtime({ net_minutes: 90, financial_total: 160 }),
        overtime({ net_minutes: 150, financial_total: 100 }),
        overtime({ competence: '2026-12', occurred_date: '2026-11-03', net_minutes: 60, financial_total: 50 })
      ],
      endCompetence: '2026-12'
    });

    expect(model.rows.map((row) => row.paidCompetence)).toEqual(['2026-11', '2026-12']);
    const nov = model.rows[0];
    expect(nov.workedCompetence).toBe('2026-10');
    expect(nov.minutes).toBe(240);
    expect(nov.hours).toBe(4);
    expect(nov.overtimeAmount).toBe(260);
    // out/2026: 26 dias uteis e 5 de descanso (4 domingos + 12/10) -> 260 / 26 * 5
    expect(nov.dsrAmount).toBe(50);
    expect(nov.totalReceived).toBe(310);
    expect(model.totals.totalReceived).toBe(nov.totalReceived + model.rows[1].totalReceived);
    expect(model.totals.hours).toBe(5);
  });

  it('usa o calculo de DSR injetado, por pessoa', () => {
    const calls = [];
    const model = buildOvertimeMonthlyChart({
      records: [overtime({ person: 'Ana' }), overtime({ person: 'Bruno', financial_total: 40 })],
      endCompetence: '2026-11',
      calculateDsr: (input) => {
        calls.push(input);
        return 10;
      }
    });
    expect(calls).toEqual([
      { person: 'Ana', paidCompetence: '2026-11', totalHoraExtra: 100 },
      { person: 'Bruno', paidCompetence: '2026-11', totalHoraExtra: 40 }
    ]);
    expect(model.rows[0].dsrAmount).toBe(20);
    expect(model.rows[0].totalReceived).toBe(160);
  });

  it('filtra pessoa, ignora banco de horas, arquivados e outros tipos', () => {
    const records = [
      overtime({ person: 'Ana' }),
      overtime({ person: 'Bruno', financial_total: 999 }),
      overtime({ hour_control_type: 'Banco de Horas', financial_total: 0 }),
      overtime({ archived: true, financial_total: 500 }),
      { type: 'entrada', person: 'Ana', competence: '2026-11', amount: 3000 }
    ];
    const model = buildOvertimeMonthlyChart({ records, person: 'Ana', endCompetence: '2026-11', calculateDsr: () => 0 });
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0].overtimeAmount).toBe(100);
    expect(model.rows[0].entriesCount).toBe(1);
    expect(listOvertimePeople(records)).toEqual(['Ana', 'Bruno']);
  });

  it('mantem meses sem hora extra no meio e corta os vazios do inicio da janela', () => {
    const model = buildOvertimeMonthlyChart({
      records: [overtime({ competence: '2026-08' }), overtime({ competence: '2026-11' })],
      endCompetence: '2026-12',
      months: 12,
      calculateDsr: () => 0
    });
    expect(model.rows.map((row) => row.paidCompetence)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(model.rows[1].totalReceived).toBe(0);
  });

  it('respeita a janela de meses e devolve vazio sem hora extra', () => {
    const old = buildOvertimeMonthlyChart({ records: [overtime({ competence: '2025-01' })], endCompetence: '2026-11', calculateDsr: () => 0 });
    expect(old.hasData).toBe(false);
    expect(old.rows).toEqual([]);
    expect(buildOvertimeMonthlyChart({ records: [] }).hasData).toBe(false);
  });
});
