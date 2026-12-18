import { describe, expect, it } from 'vitest';
import {
  buildOvertimeMonthlyChart,
  getOvertimeBand,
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

  it('separa horas e valores nas faixas 60%, 110% e 150%', () => {
    expect(getOvertimeBand({ overtime_percentage: 60 })).toBe('60');
    expect(getOvertimeBand({ overtime_percentage: 0.6 })).toBe('60');
    expect(getOvertimeBand({ overtime_percentage: '110' })).toBe('110');
    expect(getOvertimeBand({ percentualUsado: 150 })).toBe('150');
    expect(getOvertimeBand({ overtime_percentage: 75 })).toBe('outros');
    expect(getOvertimeBand({})).toBe('outros');

    const model = buildOvertimeMonthlyChart({
      records: [
        overtime({ overtime_percentage: 60, net_minutes: 90, financial_total: 80 }),
        overtime({ overtime_percentage: 60, net_minutes: 30, financial_total: 20 }),
        overtime({ overtime_percentage: 110, net_minutes: 60, financial_total: 70 }),
        overtime({ overtime_percentage: 150, net_minutes: 120, financial_total: 200 }),
        overtime({ competence: '2026-12', overtime_percentage: 150, net_minutes: 60, financial_total: 100 })
      ],
      endCompetence: '2026-12',
      calculateDsr: () => 0
    });
    const nov = model.rows[0];
    expect(nov.bands['60']).toEqual({ minutes: 120, amount: 100, hours: 2 });
    expect(nov.bands['110']).toEqual({ minutes: 60, amount: 70, hours: 1 });
    expect(nov.bands['150']).toEqual({ minutes: 120, amount: 200, hours: 2 });
    expect(nov.bands.outros.minutes).toBe(0);
    expect(model.totals.bands['150']).toEqual({ minutes: 180, amount: 300, hours: 3 });
    expect(model.totals.bands['60'].amount).toBe(100);
  });

  it('distribui o sabado dividido (110% ate 8h, 150% no excedente) nas duas faixas', () => {
    const model = buildOvertimeMonthlyChart({
      records: [overtime({
        net_minutes: 600,
        financial_total: 218,
        overtime_percentage: 110,
        overtime_split_mode: 'special-day-progressive',
        overtime_breakdown: [
          { percentage: 110, minutes: 480, quantity: 8, total: 168 },
          { percentage: 150, minutes: 120, quantity: 2, total: 50 }
        ]
      })],
      endCompetence: '2026-11',
      calculateDsr: () => 0
    });
    expect(model.rows[0].bands['110']).toEqual({ minutes: 480, amount: 168, hours: 8 });
    expect(model.rows[0].bands['150']).toEqual({ minutes: 120, amount: 50, hours: 2 });
    expect(model.rows[0].overtimeAmount).toBe(218);
  });
});
