import { describe, expect, it } from 'vitest';
import { calcularDSRHoraExtraCompat, getPreviousCompetenceKey } from '../../src/legacy/dsrHoraExtraCompat.js';
import { GLOBAL_BRIDGE_API, installGlobalBridge } from '../../src/legacy/globalBridge.js';

const records = [
  { type: 'controle_horas', person: 'Jadson', competence: '2027-01', hour_control_type: 'Hora Extra', financial_total: 75.51 },
  { type: 'controle_horas', person: 'Jadson', competence: '2027-01', hour_control_type: 'Hora Extra', financial_total: 387.75 },
  { type: 'controle_horas', person: 'Jadson', competence: '2027-01', hour_control_type: 'Banco de Horas', financial_total: 0 },
  { type: 'controle_horas', person: 'Maria', competence: '2027-01', hour_control_type: 'Hora Extra', financial_total: 100 },
  { type: 'controle_horas', person: 'Jadson', competence: '2026-12', hour_control_type: 'Hora Extra', financial_total: 50 }
];

describe('calcularDSRHoraExtra global (compat)', () => {
  it('uses the previous month as calendar', () => {
    expect(getPreviousCompetenceKey('2027-01')).toBe('2026-12');
  });

  it('sums the person overtime of the paid competence and uses the worked month calendar', () => {
    const result = calcularDSRHoraExtraCompat({ person: 'Jadson', competencia: '2027-01', records, holidayDates: [] });
    // dez/2026: 4 domingos + 25/12 = 5 dias de descanso; 26 dias uteis.
    expect(result.competenciaCalendario).toBe('2026-12');
    expect(result.totalHoraExtra).toBe(463.26);
    expect(result.diasDescanso).toBe(5);
    expect(result.diasUteis).toBe(26);
    expect(result.dsr).toBe(89.09);
  });

  it('keeps an explicit total and adds the current entry', () => {
    const result = calcularDSRHoraExtraCompat({ person: 'Jadson', competencia: '2027-01', totalHoraExtra: 100, incluirLancamentoAtual: 30, records, holidayDates: [] });
    expect(result.totalHoraExtra).toBe(130);
  });

  it('is the function installed by the global bridge', () => {
    const target = {};
    installGlobalBridge(target);
    expect(target.calcularDSRHoraExtra).toBe(GLOBAL_BRIDGE_API.calcularDSRHoraExtra);
    expect(target.calcularDSRHoraExtra).toBe(calcularDSRHoraExtraCompat);
  });
});
