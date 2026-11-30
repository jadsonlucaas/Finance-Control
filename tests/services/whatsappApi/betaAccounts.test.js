import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createBetaInviteService } from '../../../services/whatsapp-api/src/betaInvites.js';
import { createBetaMetricsService } from '../../../services/whatsapp-api/src/betaMetrics.js';
import { createFeedbackService } from '../../../services/whatsapp-api/src/feedback.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';

// Etapa 7, item 3: contas independentes do beta convivendo na mesma API.
// Cada conta tem país, moeda, plano e número próprios; nada vaza de uma para outra.

const API_KEY = 'beta-key';
const NOW = new Date('2026-12-01T12:00:00.000Z');
const CODE = 'BETA-K7Q2-X9PM';
const PHONES = { br: '+5592991110001', es: '+34600110002', conv: '+5511991110003', interno: '+5592991110004' };
const profile = (uid, extra = {}) => ({ uid, email: `${uid}@beta.test`, role: 'user', status: 'active', created_at: '2026-11-28T00:00:00Z', last_login_at: '2026-11-30T00:00:00Z', ...extra });
const saida = (id, amount, extra = {}) => ({ id, type: 'saida', description: `Conta ${id}`, amount, status: 'Em aberto', competence: '2026-12', due_date: '2026-12-10', ...extra });

function setup() {
  let now = NOW;
  const store = createMemoryStore({
    br: [saida('br1', 1234.5)],
    es: [saida('es1', 80), saida('es2', 20)],
    conv: [],
    interno: [saida('in1', 10)]
  }, {
    profiles: {
      br: profile('br'),
      es: profile('es'),
      conv: profile('conv', { last_login_at: '' }),
      interno: profile('interno'),
      admin: profile('admin', { role: 'owner' })
    }
  });
  store._setOnboarding('br', { country: 'BR' });
  store._setOnboarding('es', { country: 'ES' });
  store._setComp('es', { uid: 'es', status: 'active' });
  store._setComp('interno', { uid: 'interno', status: 'active' });
  store._setAccountTag('interno', { uid: 'interno', internal_test: true });
  store._setBetaInvite(CODE, { code: CODE, label: 'Amigos', status: 'active', max_uses: 5, uses: 0, premium_days: 30, expires_at: '2026-12-31T00:00:00.000Z' });
  const links = Object.entries(PHONES).map(([uid, telefone]) => ({ telefone, uid, chatwootAccountId: '3' }));
  const verifyIdToken = vi.fn(async (token) => ({ uid: token.replace(/^tok-/, '') }));
  const clock = () => now;
  let counter = 0;
  const app = createApp({
    store,
    resolver: createPhoneResolver(parsePhoneLinks(JSON.stringify(links)), { store }),
    apiKey: API_KEY,
    accessMode: 'entitlement',
    now: clock,
    newId: () => `id-${++counter}`,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    betaInvites: createBetaInviteService({ store, verifyIdToken, now: clock, logger: { info: vi.fn() } }),
    betaMetrics: createBetaMetricsService({ store, verifyIdToken, now: clock }),
    feedback: createFeedbackService({ store, now: clock })
  });
  const whatsapp = (uid, route, body = {}) => app.handle({ method: 'POST', path: `/internal/whatsapp/${route}`, headers: { 'x-api-key': API_KEY }, body: { telefone: PHONES[uid], accountId: 3, ...body } });
  const billing = (uid, acao, extra = {}) => app.handle({ method: 'POST', path: '/internal/billing', headers: { 'x-api-key': API_KEY }, body: { acao, idToken: `tok-${uid}`, ...extra } });
  return { store, whatsapp, billing, setNow: (value) => { now = new Date(value); } };
}

describe('beta: contas independentes', () => {
  it('cada conta vê só os próprios lançamentos, na própria moeda e idioma', async () => {
    const { whatsapp } = setup();
    const es = await whatsapp('es', 'lancamentos', { competencia: '2026-12' });
    expect(es.status).toBe(200);
    expect(es.body.preferencias).toEqual({ idioma: 'es-ES', moeda: 'EUR', fuso: 'Europe/Madrid' });
    const esText = JSON.stringify(es.body);
    expect(esText).toContain('80,00 €');
    expect(esText).not.toContain('br1');
    expect(esText).not.toContain('R$');
    const interno = await whatsapp('interno', 'lancamentos', { competencia: '2026-12' });
    expect(JSON.stringify(interno.body)).not.toMatch(/es1|br1/);
  });

  it('Gratuito (BR) fica sem o assistente, mas consegue mandar feedback', async () => {
    const { whatsapp, store } = setup();
    const blocked = await whatsapp('br', 'lancamentos', { competencia: '2026-12' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.erro?.codigo || blocked.body.codigo).toBe('WHATSAPP_ACCESS_REQUIRED');
    const fb = await whatsapp('br', 'feedback', { mensagem: 'Não consigo ver meu resumo', tipo: 'problema' });
    expect(fb.status).toBe(200);
    expect(store._listFeedback().map((item) => item.uid)).toEqual(['br']);
  });

  it('convidado ganha o Premium do beta pelo convite e perde no fim do prazo', async () => {
    const { whatsapp, billing, setNow } = setup();
    expect((await whatsapp('conv', 'lancamentos', {})).status).toBe(403);
    const redeemed = await billing('conv', 'convite_beta', { codigo: CODE });
    expect(redeemed.body).toEqual({ resultado: 'convite_aceito', premium_ate: '2026-12-31T12:00:00.000Z' });
    expect((await whatsapp('conv', 'lancamentos', {})).status).toBe(200);
    // Outra conta usando o mesmo convite não mexe no acesso da primeira.
    expect((await billing('br', 'convite_beta', { codigo: CODE })).status).toBe(200);
    expect((await whatsapp('es', 'lancamentos', {})).status).toBe(200);
    setNow('2027-01-01T00:00:00.000Z');
    expect((await whatsapp('conv', 'lancamentos', {})).status).toBe(403);
  });

  it('métricas contam convidados e deixam a conta de teste interno de fora', async () => {
    const { billing } = setup();
    await billing('conv', 'convite_beta', { codigo: CODE });
    const res = await billing('admin', 'metricas_beta');
    expect(res.status).toBe(200);
    expect(res.body.contas_lista.map((row) => row.uid).sort()).toEqual(['admin', 'br', 'conv', 'es']);
    expect(res.body.contas.beta).toBe(1);
    expect(res.body.contas.fora_das_metricas).toBe(1);
    expect((await billing('es', 'metricas_beta')).status).toBe(403);
  });
});
