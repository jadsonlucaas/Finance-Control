import { describe, expect, it } from 'vitest';
import { createWorkSessionEngine, formatCentesimalHours } from '../../src/domain/workSession.js';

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
