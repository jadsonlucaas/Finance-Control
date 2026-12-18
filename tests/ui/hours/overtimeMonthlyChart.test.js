import { describe, expect, it } from 'vitest';
import { formatDecimalHours } from '../../../src/ui/hours/overtimeMonthlyChart.js';

describe('overtimeMonthlyChart', () => {
  it('mostra horas em decimal (centesimal), como no holerite', () => {
    expect(formatDecimalHours(690, 'pt-BR')).toBe('11,50 h');
    expect(formatDecimalHours(615, 'pt-BR')).toBe('10,25 h');
    expect(formatDecimalHours(5235, 'pt-BR')).toBe('87,25 h');
    expect(formatDecimalHours(0, 'pt-BR')).toBe('0,00 h');
    expect(formatDecimalHours(-30, 'pt-BR')).toBe('0,00 h');
  });
});
