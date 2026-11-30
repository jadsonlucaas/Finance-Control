import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createBetaInviteService, decideRedemption, normalizeInviteCode } from '../../../services/whatsapp-api/src/betaInvites.js';
import { evaluateAccess } from '../../../services/whatsapp-api/src/access.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const CODE = 'BETA-K7Q2-X9PM';
const profile = (uid, status = 'active') => ({ uid, email: `${uid}@example.test`, role: 'user', status });
const invite = (extra = {}) => ({
  code: CODE, label: 'Amigos BR', status: 'active', max_uses: 2, uses: 0, premium_days: 60,
  expires_at: '2026-12-31T00:00:00.000Z', created_by: 'admin', ...extra
});

function setup({ profiles = { ana: profile('ana'), bia: profile('bia'), caio: profile('caio') } } = {}) {
  const store = createMemoryStore({}, { profiles });
  store._setBetaInvite(CODE, invite());
  const verifyIdToken = vi.fn(async (token) => {
    if (!token.startsWith('tok-')) throw new Error('bad');
    return { uid: token.slice(4) };
  });
  const betaInvites = createBetaInviteService({ store, verifyIdToken, now: () => NOW, logger: { info: vi.fn() } });
  const app = createApp({
    store,
    resolver: createPhoneResolver(parsePhoneLinks('[]')),
    apiKey: 'k',
    logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
    betaInvites
  });
  const redeem = (uid, codigo = CODE) => app.handle({ method: 'POST', path: '/internal/billing', headers: { 'x-api-key': 'k' }, body: { acao: 'convite_beta', idToken: `tok-${uid}`, codigo } });
  return { store, redeem, app };
}

describe('convite do beta: codigo', () => {
  it('normaliza digitacao comum e recusa o resto', () => {
    expect(normalizeInviteCode(' beta-k7q2-x9pm ')).toBe(CODE);
    expect(normalizeInviteCode('k7q2x9pm')).toBe(CODE);
    expect(normalizeInviteCode('BETA K7Q2 X9PM')).toBe(CODE);
    expect(normalizeInviteCode('BETA-K7Q2-X9P')).toBe('');
    expect(normalizeInviteCode('BETA-K7Q2-X9P0')).toBe(''); // 0 nao faz parte do alfabeto
    expect(normalizeInviteCode('')).toBe('');
  });
});

describe('convite do beta: resgate', () => {
  it('libera Premium por 60 dias, registra o membro e conta o uso', async () => {
    const { store, redeem } = setup();
    const res = await redeem('ana', 'beta k7q2 x9pm');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ resultado: 'convite_aceito', premium_ate: '2027-01-30T12:00:00.000Z' });
    const access = await store.getWhatsAppAccess('ana');
    expect(access.comp).toMatchObject({ status: 'active', granted_by: 'beta_invite', expires_at: '2027-01-30T12:00:00.000Z', note: 'Convite beta: Amigos BR' });
    expect(store._getBetaMember('ana')).toMatchObject({ invite_code: CODE, label: 'Amigos BR' });
    expect(store._getBetaInvite(CODE).uses).toBe(1);
    expect(evaluateAccess(access, { nowMs: NOW.getTime() }).allowed).toBe(true);
    expect(evaluateAccess(access, { nowMs: new Date('2027-01-31T00:00:00Z').getTime() }).allowed).toBe(false);
  });

  it('respeita o limite de usos e uma conta so resgata um convite', async () => {
    const { redeem } = setup();
    expect((await redeem('ana')).status).toBe(200);
    expect((await redeem('ana')).body.erro.codigo).toBe('INVITE_ALREADY_REDEEMED');
    expect((await redeem('bia')).status).toBe(200);
    const third = await redeem('caio');
    expect(third.status).toBe(410);
    expect(third.body.erro.codigo).toBe('INVITE_USED_UP');
  });

  it('recusa token invalido, codigo mal formado e codigo inexistente', async () => {
    const { app, redeem } = setup();
    const noToken = await app.handle({ method: 'POST', path: '/internal/billing', headers: { 'x-api-key': 'k' }, body: { acao: 'convite_beta', codigo: CODE } });
    expect(noToken.status).toBe(401);
    expect((await app.handle({ method: 'POST', path: '/internal/billing', headers: { 'x-api-key': 'k' }, body: { acao: 'convite_beta', idToken: 'x', codigo: CODE } })).status).toBe(401);
    expect((await redeem('ana', 'abc')).body.erro.codigo).toBe('INVITE_INVALID');
    expect((await redeem('ana', 'BETA-AAAA-BBBB')).status).toBe(404);
  });

  it('funciona sem Stripe configurado (convite nao depende de cobranca)', async () => {
    const { redeem } = setup();
    expect((await redeem('ana')).status).toBe(200);
  });
});

describe('convite do beta: regra pura', () => {
  const base = { invite: invite(), member: null, comp: null, subscription: null, profile: profile('ana'), now: NOW };

  it('bloqueia convite desativado, vencido, conta inativa e quem ja e Premium', () => {
    expect(decideRedemption({ ...base, invite: invite({ status: 'disabled' }) }).codigo).toBe('INVITE_DISABLED');
    expect(decideRedemption({ ...base, invite: invite({ expires_at: '2026-11-30T00:00:00Z' }) }).codigo).toBe('INVITE_EXPIRED');
    expect(decideRedemption({ ...base, profile: profile('ana', 'inactive') }).codigo).toBe('ACCOUNT_NOT_ACTIVE');
    expect(decideRedemption({ ...base, comp: { status: 'active' } }).codigo).toBe('ALREADY_PREMIUM');
    expect(decideRedemption({ ...base, subscription: { status: 'trialing' } }).codigo).toBe('ALREADY_PREMIUM');
  });

  it('cortesia vencida ou revogada e assinatura cancelada nao impedem o convite', () => {
    expect(decideRedemption({ ...base, comp: { status: 'active', expires_at: '2026-11-01T00:00:00Z' } }).ok).toBe(true);
    expect(decideRedemption({ ...base, comp: { status: 'revoked' } }).ok).toBe(true);
    expect(decideRedemption({ ...base, subscription: { status: 'canceled' } }).ok).toBe(true);
  });

  it('aceita Timestamp do Firestore e limita o prazo entre 1 e 365 dias', () => {
    const ts = { toMillis: () => new Date('2026-12-31T00:00:00Z').getTime() };
    expect(decideRedemption({ ...base, invite: invite({ expires_at: ts, premium_days: 9999 }) }).premiumUntil.toISOString()).toBe('2027-12-01T12:00:00.000Z');
  });
});
