import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { computeBetaMetrics, messagesByDay, metricMonths, createBetaMetricsService } from '../../../services/whatsapp-api/src/betaMetrics.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver } from '../../../services/whatsapp-api/src/phoneLinks.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const rec = (id, type = 'saida') => ({ id, type, description: 'x', amount: 10, status: 'Pago', competence: '2026-12' });

function setup() {
  const store = createMemoryStore({
    ana: [rec('a1'), rec('a2', 'entrada'), rec('cat', 'categoria')],
    eva: [rec('e1')]
  }, {
    profiles: {
      jadson: { uid: 'jadson', email: 'j@x.test', role: 'owner', status: 'active', created_at: '2026-11-01T00:00:00Z', last_login_at: '2026-12-10T10:00:00Z' },
      ana: { uid: 'ana', email: 'ana@x.test', role: 'user', status: 'active', created_at: '2026-12-05T00:00:00Z', last_login_at: '2026-12-09T00:00:00Z' },
      eva: { uid: 'eva', email: 'eva@x.test', role: 'user', status: 'active', created_at: '2026-11-15T00:00:00Z', last_login_at: '2026-11-20T00:00:00Z' },
      ivo: { uid: 'ivo', email: 'ivo@x.test', role: 'user', status: 'active', created_at: '2026-12-08T00:00:00Z' },
      old: { uid: 'old', email: 'old@x.test', role: 'user', status: 'inactive', created_at: '2026-10-01T00:00:00Z' }
    }
  });
  store._setAccountTag('jadson', { uid: 'jadson', internal_test: true });
  store._putLink('+5592900000001', { uid: 'ana', telefone: '+5592900000001', status: 'active' });
  store._putLink('+34600000002', { uid: 'eva', telefone: '+34600000002', status: 'revoked' });
  return store;
}

describe('metricas do beta', () => {
  it('soma mensagens por dia a partir do consumo mensal', () => {
    expect(messagesByDay([{ month: '2026-12', by_day: { '01': { messages: 2 }, '09': { messages: 0 }, '10': { messages: 3 } } }])).toEqual({ '2026-12-01': 2, '2026-12-10': 3 });
    expect(metricMonths(new Date('2026-12-10T00:00:00Z'))).toEqual(['2026-11', '2026-12']);
    expect(metricMonths(new Date('2026-12-31T00:00:00Z'))).toEqual(['2026-12']);
  });

  it('monta funil e uso sem contas internas nem inativas', async () => {
    const store = setup();
    await store.incrementUsage('ana', '2026-12', { messages: 5, 'by_day.09.messages': 4, 'by_day.01.messages': 1 }, NOW.toISOString());
    await store.incrementUsage('eva', '2026-11', { messages: 2, 'by_day.20.messages': 2 }, NOW.toISOString());
    const rows = await store.collectBetaMetricsRows({ months: metricMonths(NOW) });
    const metrics = computeBetaMetrics(rows, NOW);
    expect(metrics.contas).toEqual({ total: 3, fora_das_metricas: 2, novas_7d: 2, novas_30d: 3, beta: 0 });
    expect(metrics.funil.map((step) => [step.etapa, step.contas, step.pct])).toEqual([
      ['Cadastro', 3, 100],
      ['Primeiro lançamento', 2, 67],
      ['WhatsApp vinculado', 1, 33],
      ['Usou o WhatsApp (30 dias)', 2, 67]
    ]);
    expect(metrics.uso).toMatchObject({ app_ativos_7d: 1, app_ativos_30d: 2, whatsapp_ativos_7d: 1, mensagens_7d: 4, mensagens_30d: 7, lancamentos_total: 3 });
    const ana = metrics.contas_lista.find((row) => row.uid === 'ana');
    expect(ana).toMatchObject({ lancamentos: 2, whatsapp_vinculado: true, ultimo_whatsapp: '2026-12-09', mensagens_7d: 4 });
    expect(metrics.contas_lista.map((row) => row.uid)).toEqual(['ivo', 'ana', 'eva']);
  });

  it('so admin ativo pede as metricas pelo endpoint', async () => {
    const store = setup();
    const verifyIdToken = vi.fn(async (token) => ({ uid: token }));
    const betaMetrics = createBetaMetricsService({ store, verifyIdToken, now: () => NOW });
    const app = createApp({ store, resolver: createPhoneResolver(new Map(), { store }), apiKey: 'k', logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }, betaMetrics });
    const call = (idToken) => app.handle({ method: 'POST', path: '/internal/billing', headers: { 'x-api-key': 'k' }, body: { acao: 'metricas_beta', idToken } });
    expect((await call('ana')).status).toBe(403);
    const ok = await call('jadson');
    expect(ok.status).toBe(200);
    expect(ok.body.contas.total).toBe(3);
    expect((await call('')).status).toBe(401);
  });
});
