import { inviteLink, inviteState } from '../../services/betaInvites.js';

/**
 * Painel "Convites do beta" (só admin), logo abaixo de "Usuários do sistema".
 * Cria códigos com prazo e limite de usos, copia o link e desativa.
 */
const BUTTON = 'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-60 disabled:cursor-not-allowed';
const INPUT = 'bg-surfaceLight border border-surfaceLight rounded-lg px-3 py-1.5 text-xs min-w-0';

const STATE_LABELS = {
  active: ['Ativo', 'bg-success/10 text-success'],
  used_up: ['Esgotado', 'bg-surface text-textSecondary border border-surfaceLight'],
  expired: ['Vencido', 'bg-warn/10 text-warn'],
  disabled: ['Desativado', 'bg-danger/10 text-danger']
};

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function formatDate(value) {
  const ms = typeof value?.toMillis === 'function' ? value.toMillis() : new Date(value).getTime();
  if (!Number.isFinite(ms)) return '-';
  return new Date(ms).toLocaleDateString('pt-BR');
}

function renderInvite(invite, nowMs) {
  const state = inviteState(invite, nowMs);
  const [label, style] = STATE_LABELS[state];
  return `
    <div class="rounded-xl border border-surfaceLight bg-surfaceLight/40 p-3 flex flex-col md:flex-row md:items-center md:justify-between gap-2" data-beta-invite-row="${escapeHtml(invite.code)}">
      <div class="min-w-0">
        <div class="font-mono text-sm font-semibold text-textPrimary">${escapeHtml(invite.code)}</div>
        <div class="text-xs text-textSecondary mt-1">${escapeHtml(invite.label || 'Sem descrição')} · ${Number(invite.uses || 0)}/${Number(invite.max_uses || 0)} usos · Premium por ${Number(invite.premium_days || 0)} dias · vale até ${formatDate(invite.expires_at)}</div>
      </div>
      <div class="flex gap-2 flex-wrap items-center">
        <span class="px-2 py-1 rounded-full text-[11px] font-semibold ${style}">${label}</span>
        ${state === 'active' ? `<button type="button" data-beta-invite-copy="${escapeHtml(invite.code)}" class="${BUTTON} bg-accent/10 text-accent hover:bg-accent hover:text-white">Copiar link</button>` : ''}
        ${invite.status === 'active' ? `<button type="button" data-beta-invite-disable="${escapeHtml(invite.code)}" class="${BUTTON} bg-danger/10 text-danger hover:bg-danger hover:text-white">Desativar</button>` : ''}
      </div>
    </div>`;
}

export function renderBetaInvitesPanel({ invites = [], pending = false, error = '', nowMs = Date.now() } = {}) {
  return `
    <div class="mb-3">
      <h3 class="font-semibold text-sm">Convites do beta</h3>
      <p class="text-xs text-textSecondary mt-1">Cada convite libera o Premium sem cobrança pelo prazo escolhido. Uma conta usa um convite só.</p>
    </div>
    <form data-beta-invite-form class="grid grid-cols-2 md:grid-cols-5 gap-2 mb-3 items-end">
      <label class="col-span-2 md:col-span-2 text-xs text-textSecondary">Descrição
        <input data-beta-invite-field="label" maxlength="60" class="${INPUT} w-full mt-1" placeholder="Ex.: Amigos Manaus">
      </label>
      <label class="text-xs text-textSecondary">Usos
        <input data-beta-invite-field="maxUses" type="number" min="1" max="100" value="1" class="${INPUT} w-full mt-1">
      </label>
      <label class="text-xs text-textSecondary">Dias de Premium
        <input data-beta-invite-field="premiumDays" type="number" min="1" max="365" value="60" class="${INPUT} w-full mt-1">
      </label>
      <label class="text-xs text-textSecondary">Convite vale (dias)
        <input data-beta-invite-field="validDays" type="number" min="1" max="365" value="30" class="${INPUT} w-full mt-1">
      </label>
      <button type="submit" class="${BUTTON} py-2 col-span-2 md:col-span-5 bg-accent text-white hover:bg-accentDark" ${pending ? 'disabled aria-busy="true"' : ''}>${pending ? 'Criando…' : 'Criar convite'}</button>
    </form>
    ${error ? `<div class="text-xs text-danger bg-danger/10 rounded-lg px-3 py-2 mb-3" role="alert">${escapeHtml(error)}</div>` : ''}
    <div class="space-y-2" data-beta-invite-list>
      ${invites.length ? invites.map((invite) => renderInvite(invite, nowMs)).join('') : '<div class="text-textSecondary text-xs text-center py-3">Nenhum convite criado ainda.</div>'}
    </div>`;
}

export function installBetaInvitesUi(target = globalThis, options = {}) {
  const documentRef = target?.document;
  if (!documentRef) return null;
  if (target.financeApp?.betaInvitesUi) return target.financeApp.betaInvitesUi;

  const service = () => options.service || target.betaInvitesSdk;
  const isAdmin = options.isAdmin || (() => target.isCurrentUserAdmin?.() === true);
  const getAdminUid = options.getAdminUid || (() => target.financeApp?.authContext?.currentUser?.uid || target.authSdk?.getCurrentUser?.()?.uid || '');
  const notify = options.notify || target.showToast;
  const confirmFn = options.confirm || target.confirm;
  let state = { invites: [], pending: false, error: '' };

  function panel() {
    let element = documentRef.getElementById('admin-beta-invites-panel');
    if (element) return element;
    const users = documentRef.getElementById('admin-users-panel');
    if (!users?.parentNode) return null;
    element = documentRef.createElement('div');
    element.id = 'admin-beta-invites-panel';
    element.className = 'bg-surface rounded-xl p-4 border border-surfaceLight';
    users.insertAdjacentElement('afterend', element);
    return element;
  }

  function render() {
    const element = panel();
    if (!element) return;
    element.classList.toggle('hidden', !isAdmin());
    if (!isAdmin()) return;
    element.innerHTML = renderBetaInvitesPanel(state);
  }

  async function refresh() {
    if (!isAdmin() || !service()) return state;
    try {
      state = { ...state, invites: await service().listInvites(), error: '' };
    } catch (error) {
      target.console?.error?.(error);
      state = { ...state, error: 'Erro ao carregar os convites.' };
    }
    render();
    return state;
  }

  const field = (name) => documentRef.querySelector(`[data-beta-invite-field="${name}"]`)?.value;

  async function create() {
    if (state.pending || !service()) return null;
    state = { ...state, pending: true, error: '' };
    render();
    try {
      const invite = await service().createInvite(getAdminUid(), {
        label: field('label') || '',
        maxUses: Number(field('maxUses') || 1),
        premiumDays: Number(field('premiumDays') || 60),
        validDays: Number(field('validDays') || 30)
      });
      notify?.(`Convite ${invite.code} criado.`);
      state = { ...state, pending: false };
      await refresh();
      return invite;
    } catch (error) {
      target.console?.error?.(error);
      state = { ...state, pending: false, error: 'Não foi possível criar o convite.' };
      render();
      return null;
    }
  }

  async function copy(code) {
    const link = inviteLink(code, target.location?.origin || '');
    try {
      await target.navigator?.clipboard?.writeText?.(link);
      notify?.('Link do convite copiado.');
    } catch {
      notify?.(link);
    }
    return link;
  }

  async function disable(code) {
    if (!service() || (confirmFn && !confirmFn(`Desativar o convite ${code}? Quem já entrou continua com o Premium até o fim do prazo.`))) return false;
    try {
      await service().disableInvite(getAdminUid(), code);
      notify?.('Convite desativado.');
      await refresh();
      return true;
    } catch (error) {
      target.console?.error?.(error);
      notify?.('Erro ao desativar o convite', true);
      return false;
    }
  }

  documentRef.addEventListener('submit', (event) => {
    if (!event.target?.closest?.('[data-beta-invite-form]')) return;
    event.preventDefault();
    create();
  });
  documentRef.addEventListener('click', (event) => {
    const copyButton = event.target.closest?.('[data-beta-invite-copy]');
    if (copyButton) {
      event.preventDefault();
      copy(copyButton.dataset.betaInviteCopy);
      return;
    }
    const disableButton = event.target.closest?.('[data-beta-invite-disable]');
    if (disableButton) {
      event.preventDefault();
      disable(disableButton.dataset.betaInviteDisable);
    }
  });

  const api = { refresh, create, copy, disable, getState: () => state };
  target.financeApp = target.financeApp || {};
  target.financeApp.betaInvitesUi = api;
  return api;
}
