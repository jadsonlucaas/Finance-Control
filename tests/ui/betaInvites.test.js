import { describe, expect, it, vi } from 'vitest';
import { createPlanChooserModel, renderPlanChooser } from '../../src/ui/billing/planChooserModel.js';
import { renderBetaInvitesPanel } from '../../src/ui/admin/betaInvitesUi.js';
import {
  generateInviteCode,
  inviteErrorMessage,
  inviteLink,
  inviteState,
  normalizeInviteCode
} from '../../src/services/betaInvites.js';
import { evaluateWhatsAppAccess } from '../../src/services/whatsappAccess.js';
import { normalizeInviteCode as serverNormalize, INVITE_CODE_PATTERN } from '../../services/whatsapp-api/src/betaInvites.js';

const DETAILS = { name: 'Luana', country: 'BR', whatsapp_phone: '+5592981327903', whatsapp_consent: true };

function harness({ redeem = async () => ({ resultado: 'convite_aceito', premium_ate: '2027-01-30T12:00:00.000Z' }), inviteOnly = false, pendingInvite = '' } = {}) {
  const renders = [];
  let liveForm = {};
  const onInviteRedeemed = vi.fn();
  const invites = { redeem: vi.fn(redeem), errorMessage: inviteErrorMessage };
  const model = createPlanChooserModel({
    onboarding: { getMyDetails: vi.fn(async () => DETAILS), saveSignupDetails: vi.fn() },
    billing: { enabled: true, startCheckout: vi.fn(), errorMessage: () => 'x' },
    validate: () => ({ ok: true }),
    getUid: () => 'uid',
    navigate: vi.fn(),
    render: (state) => { renders.push(state); liveForm = {}; },
    readForm: () => liveForm,
    invites,
    inviteOnly,
    pendingInvite: () => pendingInvite,
    onInviteRedeemed
  });
  return { model, invites, onInviteRedeemed, last: () => renders.at(-1), type: (value) => { liveForm = { invite: value }; } };
}

describe('convite do beta: código no Dashboard', () => {
  it('gera códigos no formato aceito pelo servidor e normaliza o que a pessoa digita', () => {
    let seed = 0;
    const code = generateInviteCode((bytes) => bytes.map(() => (seed += 7)));
    expect(code).toMatch(INVITE_CODE_PATTERN);
    expect(code).not.toMatch(/[01OI]/);
    expect(normalizeInviteCode('beta k7q2-x9pm')).toBe('BETA-K7Q2-X9PM');
    expect(normalizeInviteCode('k7q2x9pm')).toBe(serverNormalize('k7q2x9pm'));
    expect(normalizeInviteCode('nada')).toBe('');
    expect(inviteLink('BETA-K7Q2-X9PM', 'https://app.test')).toBe('https://app.test/?convite=BETA-K7Q2-X9PM');
  });

  it('classifica convites para o painel', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    const base = { status: 'active', uses: 0, max_uses: 1, expires_at: '2026-12-31T00:00:00Z' };
    expect(inviteState(base, now)).toBe('active');
    expect(inviteState({ ...base, uses: 1 }, now)).toBe('used_up');
    expect(inviteState({ ...base, expires_at: { toMillis: () => now - 1 } }, now)).toBe('expired');
    expect(inviteState({ ...base, status: 'disabled' }, now)).toBe('disabled');
  });

  it('painel admin lista convites com ações conforme a situação', () => {
    const html = renderBetaInvitesPanel({
      nowMs: Date.parse('2026-12-01T00:00:00Z'),
      invites: [
        { code: 'BETA-AAAA-BBBB', label: '<b>Amigos</b>', status: 'active', uses: 0, max_uses: 3, premium_days: 60, expires_at: '2026-12-31T00:00:00Z' },
        { code: 'BETA-CCCC-DDDD', label: '', status: 'disabled', uses: 1, max_uses: 1, premium_days: 30, expires_at: '2026-12-31T00:00:00Z' }
      ]
    });
    expect(html).toContain('data-beta-invite-copy="BETA-AAAA-BBBB"');
    expect(html).toContain('data-beta-invite-disable="BETA-AAAA-BBBB"');
    expect(html).not.toContain('data-beta-invite-copy="BETA-CCCC-DDDD"');
    expect(html).toContain('&lt;b&gt;Amigos&lt;/b&gt;');
    expect(html).toContain('0/3 usos');
    expect(renderBetaInvitesPanel({})).toContain('Nenhum convite criado ainda.');
  });

  it('cortesia com prazo vale até a data e depois volta ao Gratuito', () => {
    const comp = { status: 'active', expires_at: '2027-01-30T12:00:00.000Z' };
    expect(evaluateWhatsAppAccess({ comp }, { nowMs: Date.parse('2027-01-01T00:00:00Z') })).toMatchObject({ allowed: true, source: 'comp', expiresAt: '2027-01-30T12:00:00.000Z' });
    expect(evaluateWhatsAppAccess({ comp }, { nowMs: Date.parse('2027-02-01T00:00:00Z') }).allowed).toBe(false);
    expect(evaluateWhatsAppAccess({ comp: { status: 'active' } }).allowed).toBe(true);
  });
});

describe('convite do beta: escolha de plano', () => {
  it('mostra o campo de convite e, no modo só convite, esconde o Stripe', async () => {
    const normal = harness();
    await normal.model.open();
    let html = renderPlanChooser(normal.last());
    expect(html).toContain('data-plan-invite');
    expect(html).toContain('Testar 7 dias grátis');

    const beta = harness({ inviteOnly: true, pendingInvite: 'BETA-K7Q2-X9PM' });
    await beta.model.open();
    html = renderPlanChooser(beta.last());
    expect(html).toContain('data-plan-invite-only');
    expect(html).toContain('Grátis no beta');
    expect(html).not.toContain('R$ 24,90');
    expect(html).not.toContain('Testar 7 dias grátis');
    expect(html).toContain('value="BETA-K7Q2-X9PM"');
  });

  it('resgata o convite e mostra até quando vale', async () => {
    const { model, invites, onInviteRedeemed, last, type } = harness();
    await model.open();
    type('beta-k7q2-x9pm');
    await model.redeemInvite();
    expect(invites.redeem).toHaveBeenCalledWith('beta-k7q2-x9pm');
    expect(last()).toMatchObject({ mode: 'invite_success', premiumUntil: '2027-01-30T12:00:00.000Z', pending: false });
    expect(onInviteRedeemed).toHaveBeenCalled();
    const html = renderPlanChooser(last());
    expect(html).toContain('Bem-vindo ao beta');
    expect(html).toContain('30/01/2027');
  });

  it('mostra o motivo quando o convite não vale e não chama o servidor sem código', async () => {
    const failing = harness({ redeem: async () => { throw Object.assign(new Error('x'), { code: 'INVITE_USED_UP' }); } });
    await failing.model.open();
    failing.type('BETA-K7Q2-X9PM');
    await failing.model.redeemInvite();
    expect(failing.last()).toMatchObject({ mode: 'choose', error: 'Este convite já foi usado.' });

    const empty = harness();
    await empty.model.open();
    empty.type('   ');
    await empty.model.redeemInvite();
    expect(empty.invites.redeem).not.toHaveBeenCalled();
    expect(empty.last().error).toBe('Digite o código do convite.');
  });
});
