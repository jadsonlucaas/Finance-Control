import { describe, expect, it } from 'vitest';
import { buildPeriodSummary, periodGeometry } from '../../src/ui/dashboard/balanceTrajectoryCard.js';

const monthly = {
  months: ['2027-01', '2027-02', '2027-03'],
  labels: ['jan/2027', 'fev/2027', 'mar/2027'],
  entradas: [10000, 9800, 9800],
  saidas: [6000, 6200, 10000],
  balance: [4000, 3600, -200]
};

describe('buildPeriodSummary', () => {
  it('soma a sobra do período e calcula a média por mês', () => {
    const period = buildPeriodSummary(monthly, [
      { status: 'Em aberto', amount: 100 },
      { status: 'Pago', amount: 50 },
      { status: 'Atrasado', amount: -25.5 }
    ]);
    expect(period.total).toBe(7400);
    expect(period.average).toBe(2466.67);
    expect(period.items[2]).toMatchObject({ month: '2027-03', label: 'mar/2027', income: 9800, expense: 10000, surplus: -200 });
    expect(period.openTotal).toBe(125.5);
    expect(period.openCount).toBe(2);
  });

  it('não vale para um mês só ou sem série', () => {
    expect(buildPeriodSummary({ ...monthly, months: ['2027-01'] })).toBeNull();
    expect(buildPeriodSummary(null)).toBeNull();
  });
});

describe('periodGeometry', () => {
  it('põe entradas e saídas lado a lado em cada mês e a sobra abaixo de zero quando negativa', () => {
    const period = buildPeriodSummary(monthly);
    const geometry = periodGeometry(period, 600, 168);
    expect(geometry.months).toHaveLength(3);
    const [first, , last] = geometry.months;
    expect(first.income.x + first.income.width).toBeLessThanOrEqual(first.expense.x);
    expect(first.income.x).toBeGreaterThan(0);
    expect(last.expense.x + last.expense.width).toBeLessThan(600);
    expect(first.point[1]).toBeLessThan(geometry.zeroY);
    expect(last.point[1]).toBeGreaterThan(geometry.zeroY);
  });
});
