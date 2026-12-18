import { describe, expect, it } from 'vitest';
import { CalculateWorkSession, createWorkSessionEngine, formatCentesimalHours, isSaturdayOrHolidayDate } from '../../src/domain/workSession.js';

describe('formatCentesimalHours', () => {
  it('converte minutos em horas decimais (centesimais), como no holerite', () => {
    expect(formatCentesimalHours(103)).toBe('1,72 h');
    expect(formatCentesimalHours(403)).toBe('6,72 h');
    expect(formatCentesimalHours(46)).toBe('0,77 h');
    expect(formatCentesimalHours(90, 'es-ES')).toBe('1,50 h');
    expect(formatCentesimalHours(-10)).toBe('0,00 h');
  });

  it('fica disponivel no motor usado pelas telas antigas', () => {
    expect(createWorkSessionEngine().formatCentesimalHours(60)).toBe('1,00 h');
  });
});

describe('hora extra de sabado/feriado', () => {
  it('reconhece sabado e feriados informados', () => {
    expect(isSaturdayOrHolidayDate('2026-12-05')).toBe(true);
    expect(isSaturdayOrHolidayDate('2026-12-07')).toBe(false);
    expect(isSaturdayOrHolidayDate('2026-12-25', ['2026-12-25'])).toBe(true);
    expect(isSaturdayOrHolidayDate('')).toBe(false);
  });

  it('divide 10:19 de sabado em 8h a 110% e 2:19 a 150%', () => {
    const session = CalculateWorkSession({
      startTime: '08:16', endTime: '19:35', breakStartTime: '11:40', breakEndTime: '12:40',
      hourControlType: 'Hora Extra', overtimePercentage: 110, specialDay: true, baseHourlyRateCents: 2624
    });
    expect(session.netMinutes).toBe(619);
    expect(session.overtimeBreakdown.map((segment) => [segment.percentage, segment.minutes, segment.total]))
      .toEqual([[110, 480, 440.83], [150, 139, 151.97]]);
    expect(session.calculatedValueCents).toBe(44083 + 15197);
  });
});
