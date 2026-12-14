import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';

const API_KEY = 'test-key-123';
const PHONE = '+34 637 210 215';
const UID = 'user-a';
const OTHER_UID = 'user-b';
const NOW = new Date('2026-12-14T15:00:00Z');
const T0 = '2026-12-01T10:00:00.000Z';

function seed() {
  const open = (id, description, amount, due = '2026-12-15') => ({ id, type: 'saida', description, amount, category_name: 'Outros', status: 'Em aberto', competence: '2026-12', due_date: due, updated_at: T0 });
  return {
    [UID]: [
      open('a1', 'Spotify', 40.9),
      open('a2', 'Hostinger', 108.99),
      open('a3', 'Bluefit', 159.9),
      { ...open('a4', 'Ja pago', 10), status: 'Pago', paid_at: '2026-12-10' },
      { ...open('a5', 'Arquivado', 99), archived: true },
      open('a6', 'Outro dia', 70, '2026-12-20')
    ],
    [OTHER_UID]: [open('x1', 'Segredo', 999)]
  };
}

function setup() {
  const store = createMemoryStore(seed());
  const resolver = createPhoneResolver(parsePhoneLinks(JSON.stringify([{ telefone: PHONE, uid: UID, chatwootAccountId: '3' }])));
  let counter = 0;
  const app = createApp({ store, resolver, apiKey: API_KEY, now: () => NOW, logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }, newId: () => `id-${++counter}` });
  const call = (route, body) => app.handle({ method: 'POST', path: `/internal/whatsapp/${route}`, headers: { 'x-api-key': API_KEY }, body: { telefone: PHONE, accountId: 3, ...body } });
  return { call, store };
}

describe('whatsapp-api: marcar como pago em lote', () => {
  it('paga todos os em aberto de um vencimento com um unico sim', async () => {
    const { call, store } = setup();
    const prepared = await call('acoes/preparar', { acao: 'marcar_pago', dados: { vencimento: '2026-12-15' } });
    expect(prepared.status).toBe(200);
    expect(prepared.body.status).toBe('aguardando_confirmacao');
    expect(prepared.body.resposta_usuario).toMatch(/^¿Marco como pagados 3 gastos \(total /);
    expect(prepared.body.resposta_usuario).toContain('1 ya estaba pagado.');
    expect((await store.getRecord(UID, 'a1')).status).toBe('Em aberto');

    const done = await call('acoes/confirmar', {});
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'executado', pagos: 3, ignorados: 0 });
    expect(done.body.resposta_usuario).toMatch(/^✅ 3 marcados como pagados \(total /);
    for (const id of ['a1', 'a2', 'a3']) expect(await store.getRecord(UID, id)).toMatchObject({ status: 'Pago', paid_at: '2026-12-14' });
    expect((await store.getRecord(UID, 'a6')).status).toBe('Em aberto');
    expect((await store.getRecord(UID, 'a5')).status).toBe('Em aberto');
    expect(store._dump(UID).audit.filter((item) => item.result_status === 'success')).toHaveLength(3);
  });

  it('aceita lista de ids e deixa de fora o que mudou depois do resumo', async () => {
    const { call, store } = setup();
    const prepared = await call('acoes/preparar', { acao: 'marcar_pago', dados: { lancamento_ids: ['a1', 'a2', 'a2'] } });
    expect(prepared.body.resposta_usuario).toMatch(/^¿Marco como pagados 2 gastos/);
    await store.updateRecord(UID, 'a2', { amount: 1, updated_at: '2026-12-14T14:59:00.000Z' });
    const done = await call('acoes/confirmar', { confirmation_id: prepared.body.confirmation_id });
    expect(done.body).toMatchObject({ pagos: 1, ignorados: 1 });
    expect(done.body.resposta_usuario).toContain('1 no cambió');
    expect((await store.getRecord(UID, 'a1')).status).toBe('Pago');
    expect((await store.getRecord(UID, 'a2')).status).toBe('Em aberto');
  });

  it('nao alcanca lancamento de outro usuario e limita o tamanho do lote', async () => {
    const { call, store } = setup();
    expect((await call('acoes/preparar', { acao: 'marcar_pago', dados: { lancamento_ids: ['a1', 'x1'] } })).status).toBe(404);
    expect((await store.getRecord(OTHER_UID, 'x1')).status).toBe('Em aberto');
    const many = Array.from({ length: 51 }, (_, index) => `id${index}`);
    expect((await call('acoes/preparar', { acao: 'marcar_pago', dados: { lancamento_ids: many } })).body.erro.codigo).toBe('BATCH_TOO_LARGE');
    expect((await call('acoes/preparar', { acao: 'marcar_pago', dados: { vencimento: '15/12' } })).body.erro.codigo).toBe('INVALID_DATE');
  });

  it('sem nada em aberto devolve nada_a_pagar sem acao pendente', async () => {
    const { call } = setup();
    const res = await call('acoes/preparar', { acao: 'marcar_pago', dados: { lancamento_ids: ['a4'] } });
    expect(res.body).toMatchObject({ status: 'nada_a_pagar', ignorados: 1 });
    expect((await call('acoes/confirmar', {})).body.status).toBe('sem_acao_pendente');
  });

  it('um lancamento so continua igual (lancamento_id)', async () => {
    const { call, store } = setup();
    const prepared = await call('acoes/preparar', { acao: 'marcar_pago', dados: { lancamento_id: 'a1' } });
    expect(prepared.body.resposta_usuario).toMatch(/^¿Marco como pagado este gasto\?/);
    await call('acoes/confirmar', {});
    expect((await store.getRecord(UID, 'a1')).status).toBe('Pago');
  });
});
