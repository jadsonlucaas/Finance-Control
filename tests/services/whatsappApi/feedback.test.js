import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { normalizeFeedbackKind, toNotification } from '../../../services/whatsapp-api/src/feedback.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver } from '../../../services/whatsapp-api/src/phoneLinks.js';

const API_KEY = 'k';
const PHONE = '+5592981327903';
const PHONE_ES = '+34637210215';
const NOW = new Date('2026-12-01T12:00:00.000Z');

function setup({ accessMode = 'entitlement' } = {}) {
  const store = createMemoryStore({}, {
    profiles: {
      ana: { uid: 'ana', status: 'active', role: 'user' },
      eva: { uid: 'eva', status: 'active', role: 'user' }
    }
  });
  store._putLink(PHONE, { uid: 'ana', telefone: PHONE, status: 'active', chatwoot_account_id: '3' });
  store._putLink(PHONE_ES, { uid: 'eva', telefone: PHONE_ES, status: 'active', chatwoot_account_id: '3' });
  store._setOnboarding('eva', { country: 'ES', whatsapp_phone: PHONE_ES, locale: 'es-ES' });
  const app = createApp({
    store,
    resolver: createPhoneResolver(new Map(), { store }),
    apiKey: API_KEY,
    accessMode,
    now: () => NOW,
    logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
  });
  const post = (path, body, headers = { 'x-api-key': API_KEY }) => app.handle({ method: 'POST', path, headers, body });
  return { store, post, whatsapp: (body, phone = PHONE) => post('/internal/whatsapp/feedback', { telefone: phone, accountId: 3, ...body }) };
}

describe('whatsapp-api: feedback do beta', () => {
  it('registra pelo WhatsApp mesmo sem Premium e responde no idioma da conta', async () => {
    const { store, whatsapp } = setup();
    const res = await whatsapp({ mensagem: '  o resumo   veio errado ', tipo: 'bug' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ resultado: 'feedback_registrado', resposta_usuario: expect.stringMatching(/^Obrigado/) });
    expect(store._listFeedback()[0]).toMatchObject({ uid: 'ana', kind: 'problema', message: 'o resumo veio errado', source: 'whatsapp', status: 'novo', notified: false });

    const es = await whatsapp({ mensagem: 'me gustaría exportar a Excel', tipo: 'idea' }, PHONE_ES);
    expect(es.body.resposta_usuario).toMatch(/^Gracias/);
    expect(store._listFeedback()[1]).toMatchObject({ uid: 'eva', kind: 'sugestao', locale: 'es-ES' });
  });

  it('sem o relato não grava nada e pede para a pessoa contar, no idioma dela', async () => {
    const { store, whatsapp } = setup();
    const res = await whatsapp({ mensagem: ' ', tipo: 'sugestao' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ resultado: 'feedback_sem_mensagem', resposta_usuario: expect.stringMatching(/^Claro! Me conte/) });
    const es = await whatsapp({}, PHONE_ES);
    expect(es.body.resposta_usuario).toMatch(/^¡Claro! Cuéntame/);
    expect(store._listFeedback()).toHaveLength(0);
  });

  it('pendentes exige chave, devolve os novos uma vez so e sem telefone', async () => {
    const { post, whatsapp } = setup();
    await whatsapp({ mensagem: 'primeiro' });
    await whatsapp({ mensagem: 'segundo', tipo: 'duvida' });
    expect((await post('/internal/feedback/pendentes', {}, {})).status).toBe(401);
    const first = await post('/internal/feedback/pendentes', {});
    expect(first.status).toBe(200);
    expect(first.body.total).toBe(2);
    expect(first.body.itens[1]).toMatchObject({ tipo: 'duvida', origem: 'whatsapp', mensagem: 'segundo', criado_em: NOW.toISOString() });
    expect(JSON.stringify(first.body)).not.toContain(PHONE);
    expect((await post('/internal/feedback/pendentes', {})).body).toEqual({ total: 0, itens: [] });
  });

  it('classifica tipos livres e corta mensagens longas no e-mail', () => {
    expect(normalizeFeedbackKind('Sugestão')).toBe('sugestao');
    expect(normalizeFeedbackKind('pregunta')).toBe('duvida');
    expect(normalizeFeedbackKind('')).toBe('problema');
    expect(toNotification({ id: 'x', kind: 'problema', message: 'a'.repeat(900), created_at: { toDate: () => NOW } }).mensagem).toHaveLength(500);
  });

  it('exclusao de conta apaga o feedback e a exportacao inclui', async () => {
    const { store, whatsapp } = setup();
    await whatsapp({ mensagem: 'meu feedback' });
    expect((await store.exportAccountData('ana')).feedback).toHaveLength(1);
    const counts = await store.purgeAccountData('ana');
    expect(counts.feedback).toBe(1);
    expect(store._listFeedback()).toHaveLength(0);
  });
});
