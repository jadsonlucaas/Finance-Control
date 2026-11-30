import { ApiError } from './errors.js';

/**
 * Convite do beta (Etapa 7, item 2): acesso Premium sem cobrança, por prazo.
 *
 * O admin cria beta_invites/{codigo} no Dashboard (regras do Firestore). O usuario, ja logado,
 * manda o codigo com o ID token pelo mesmo endpoint de cobranca (acao "convite_beta"); so o
 * servidor resgata, numa transacao:
 * - whatsapp_comp_access/{uid}: cortesia com expires_at (Premium no app e no WhatsApp ate a data);
 * - beta_members/{uid}: de qual convite veio e ate quando vale (uma conta resgata um convite so);
 * - beta_invites/{codigo}.uses + 1.
 */
export const BETA_INVITE_ACTION = 'convite_beta';
export const INVITE_CODE_PATTERN = /^BETA-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

export function normalizeInviteCode(value) {
  const compact = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith('BETA') ? compact.slice(4) : compact;
  if (body.length !== 8) return '';
  const code = `BETA-${body.slice(0, 4)}-${body.slice(4)}`;
  return INVITE_CODE_PATTERN.test(code) ? code : '';
}

const toMillis = (value) => {
  if (!value) return NaN;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return new Date(value).getTime();
};

const SUBSCRIPTION_PREMIUM = ['trialing', 'active', 'past_due'];

/**
 * Regra pura do resgate. Devolve { ok: true, premiumUntil } ou { ok: false, codigo }.
 * Usada dentro da transacao do store (Firestore e memoria).
 */
export function decideRedemption({ invite, member, comp, subscription, profile, now }) {
  const nowMs = now.getTime();
  if (!profile || profile.status !== 'active') return { ok: false, codigo: 'ACCOUNT_NOT_ACTIVE' };
  if (!invite) return { ok: false, codigo: 'INVITE_NOT_FOUND' };
  if (invite.status !== 'active') return { ok: false, codigo: 'INVITE_DISABLED' };
  if (toMillis(invite.expires_at) <= nowMs) return { ok: false, codigo: 'INVITE_EXPIRED' };
  if (Number(invite.uses || 0) >= Number(invite.max_uses || 0)) return { ok: false, codigo: 'INVITE_USED_UP' };
  if (member) return { ok: false, codigo: 'INVITE_ALREADY_REDEEMED' };
  const compActive = comp?.status === 'active' && !(toMillis(comp.expires_at) <= nowMs);
  if (compActive || SUBSCRIPTION_PREMIUM.includes(String(subscription?.status || ''))) {
    return { ok: false, codigo: 'ALREADY_PREMIUM' };
  }
  const days = Math.min(365, Math.max(1, Math.trunc(Number(invite.premium_days) || 0)));
  return { ok: true, premiumUntil: new Date(nowMs + days * 86400000) };
}

const ERRORS = Object.freeze({
  ACCOUNT_NOT_ACTIVE: [403, 'Sua conta nao esta ativa.'],
  INVITE_NOT_FOUND: [404, 'Codigo de convite nao encontrado.'],
  INVITE_DISABLED: [410, 'Este convite foi desativado.'],
  INVITE_EXPIRED: [410, 'Este convite expirou.'],
  INVITE_USED_UP: [410, 'Este convite ja foi usado.'],
  INVITE_ALREADY_REDEEMED: [409, 'Esta conta ja usou um convite do beta.'],
  ALREADY_PREMIUM: [409, 'Sua conta ja tem o Premium.']
});

export function createBetaInviteService({ store, verifyIdToken, now = () => new Date(), logger = console } = {}) {
  const configured = Boolean(typeof store?.redeemBetaInvite === 'function' && verifyIdToken);

  async function redeem(body = {}) {
    if (!configured) throw new ApiError(503, 'BETA_INVITES_NOT_CONFIGURED', 'Convites indisponiveis no momento.');
    const token = String(body?.idToken || '');
    if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Entre na sua conta.');
    let decoded;
    try {
      decoded = await verifyIdToken(token);
      if (!decoded?.uid) throw new Error('no uid');
    } catch {
      throw new ApiError(401, 'AUTH_INVALID', 'Sessao expirada. Entre de novo.');
    }
    const code = normalizeInviteCode(body?.codigo);
    if (!code) throw new ApiError(400, 'INVITE_INVALID', 'Codigo de convite invalido.');
    const result = await store.redeemBetaInvite({ uid: decoded.uid, code, now: now() });
    if (!result.ok) {
      const [status, message] = ERRORS[result.codigo] || [400, 'Convite invalido.'];
      throw new ApiError(status, result.codigo, message);
    }
    logger.info?.(JSON.stringify({ level: 'info', event: 'beta_invite_redeemed', premium_until: result.premiumUntil.toISOString() }));
    return { resultado: 'convite_aceito', premium_ate: result.premiumUntil.toISOString() };
  }

  return { configured, redeem };
}
