import { collection, doc, getDocs, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

/**
 * Convites do beta (Etapa 7, item 2).
 *
 * Admin: cria, lista e desativa beta_invites/{codigo} (regras do Firestore).
 * Usuario: resgata pelo servidor (acao "convite_beta" no endpoint de cobranca), que libera o
 * Premium por um prazo sem cobranca. O resgate nunca e feito pelo cliente.
 */
const INVITES = 'beta_invites';
// Sem 0/O/1/I para nao confundir quem digita.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const INVITE_LINK_PARAM = 'convite';
export const PENDING_INVITE_KEY = 'finance-control-beta-invite-v1';

export const INVITE_ERROR_MESSAGES = Object.freeze({
  INVITE_INVALID: 'Código inválido. Confira e tente de novo.',
  INVITE_NOT_FOUND: 'Código de convite não encontrado.',
  INVITE_DISABLED: 'Este convite foi desativado.',
  INVITE_EXPIRED: 'Este convite expirou.',
  INVITE_USED_UP: 'Este convite já foi usado.',
  INVITE_ALREADY_REDEEMED: 'Sua conta já usou um convite do beta.',
  ALREADY_PREMIUM: 'Sua conta já tem o Premium.',
  ACCOUNT_NOT_ACTIVE: 'Sua conta não está ativa.',
  AUTH_INVALID: 'Sua sessão expirou. Entre de novo.',
  BETA_INVITES_NOT_CONFIGURED: 'Convites indisponíveis no momento.',
  BILLING_NOT_CONFIGURED: 'Convites indisponíveis no momento.'
});

export function inviteErrorMessage(error) {
  return INVITE_ERROR_MESSAGES[error?.code] || 'Não foi possível usar o convite agora. Tente de novo.';
}

export function generateInviteCode(randomValues = (bytes) => globalThis.crypto.getRandomValues(bytes)) {
  const bytes = randomValues(new Uint8Array(8));
  const chars = Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join('');
  return `BETA-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Aceita "beta-k7q2-x9pm", "K7Q2 X9PM" etc. Devolve '' quando não parece um código. */
export function normalizeInviteCode(value) {
  const compact = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith('BETA') ? compact.slice(4) : compact;
  if (!/^[A-Z2-9]{8}$/.test(body)) return '';
  return `BETA-${body.slice(0, 4)}-${body.slice(4)}`;
}

export function inviteLink(code, origin = globalThis.location?.origin || '') {
  return `${origin}/?${INVITE_LINK_PARAM}=${encodeURIComponent(code)}`;
}

/** Situação do convite para o painel: ativo, esgotado, vencido ou desativado. */
export function inviteState(invite, nowMs = Date.now()) {
  if (invite?.status !== 'active') return 'disabled';
  const expires = typeof invite.expires_at?.toMillis === 'function' ? invite.expires_at.toMillis() : new Date(invite.expires_at).getTime();
  if (!(expires > nowMs)) return 'expired';
  if (Number(invite.uses || 0) >= Number(invite.max_uses || 0)) return 'used_up';
  return 'active';
}

export function createBetaInvitesService(db, { billing = null, auditService = null, now = () => new Date(), randomValues } = {}) {
  async function listInvites() {
    const snapshot = await getDocs(collection(db, INVITES));
    return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }))
      .sort((a, b) => (b.created_at?.toMillis?.() || 0) - (a.created_at?.toMillis?.() || 0));
  }

  async function createInvite(adminUid, { label = '', maxUses = 1, premiumDays = 60, validDays = 30 } = {}) {
    if (!adminUid) throw new Error('BETA_INVITE_INVALID');
    const code = generateInviteCode(randomValues);
    const expires = new Date(now().getTime() + Math.min(365, Math.max(1, Math.trunc(validDays))) * 86400000);
    const data = {
      code,
      label: String(label || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      status: 'active',
      max_uses: Math.min(100, Math.max(1, Math.trunc(Number(maxUses) || 1))),
      uses: 0,
      premium_days: Math.min(365, Math.max(1, Math.trunc(Number(premiumDays) || 60))),
      expires_at: Timestamp.fromDate(expires),
      created_by: adminUid,
      created_at: serverTimestamp()
    };
    await setDoc(doc(db, INVITES, code), data);
    auditService?.logLater?.('admin.beta_invite_create', { code, max_uses: data.max_uses, premium_days: data.premium_days }, { source: 'web_admin' });
    return { code, ...data };
  }

  async function disableInvite(adminUid, code) {
    if (!adminUid || !code) throw new Error('BETA_INVITE_INVALID');
    await updateDoc(doc(db, INVITES, code), { status: 'disabled', disabled_by: adminUid, disabled_at: serverTimestamp() });
    auditService?.logLater?.('admin.beta_invite_disable', { code }, { source: 'web_admin' });
    return { disabled: true };
  }

  async function redeem(code) {
    const normalized = normalizeInviteCode(code);
    if (!normalized) throw Object.assign(new Error('INVITE_INVALID'), { code: 'INVITE_INVALID' });
    if (!billing?.call) throw Object.assign(new Error('BETA_INVITES_NOT_CONFIGURED'), { code: 'BETA_INVITES_NOT_CONFIGURED' });
    return billing.call('convite_beta', { codigo: normalized });
  }

  return { listInvites, createInvite, disableInvite, redeem };
}
