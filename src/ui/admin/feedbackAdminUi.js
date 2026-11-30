import { FEEDBACK_KINDS, FEEDBACK_STATUSES } from '../../services/feedback.js';

/**
 * Painel "Feedback dos testadores" (só admin), abaixo de "Convites do beta".
 * Lista os 50 mais recentes, filtra por andamento e muda o andamento.
 */
const BUTTON = 'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-60';
const KIND_LABELS = Object.fromEntries(FEEDBACK_KINDS.map((item) => [item.value, item.label]));
const STATUS_LABELS = Object.fromEntries(FEEDBACK_STATUSES.map((item) => [item.value, item.label]));

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function formatDateTime(value) {
  const ms = typeof value?.toMillis === 'function' ? value.toMillis() : new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
}

function renderItem(item) {
  const options = FEEDBACK_STATUSES.map((status) => `<option value="${status.value}" ${item.status === status.value ? 'selected' : ''}>${status.label}</option>`).join('');
  return `
    <div class="rounded-xl border border-surfaceLight bg-surfaceLight/40 p-3" data-feedback-row="${escapeHtml(item.id)}">
      <div class="flex flex-wrap items-center gap-2 text-[11px]">
        <span class="px-2 py-0.5 rounded-full font-semibold ${item.kind === 'problema' ? 'bg-danger/10 text-danger' : 'bg-accent/10 text-accent'}">${escapeHtml(KIND_LABELS[item.kind] || item.kind)}</span>
        <span class="text-textSecondary">${item.source === 'whatsapp' ? 'WhatsApp' : 'App'} · ${escapeHtml(formatDateTime(item.created_at))}</span>
        <span class="text-textSecondary truncate">${escapeHtml(item.email || item.uid || '')}${item.page ? ` · ${escapeHtml(item.page)}` : ''}</span>
      </div>
      <p class="text-sm text-textPrimary mt-2 whitespace-pre-wrap break-words">${escapeHtml(item.message)}</p>
      <div class="flex items-center gap-2 mt-2">
        <label class="text-xs text-textSecondary" for="feedback-status-${escapeHtml(item.id)}">Andamento</label>
        <select id="feedback-status-${escapeHtml(item.id)}" data-feedback-status="${escapeHtml(item.id)}" class="bg-surfaceLight border border-surfaceLight rounded-lg px-2 py-1 text-xs">${options}</select>
        <span class="text-[11px] text-textSecondary">${escapeHtml(STATUS_LABELS[item.status] || '')}</span>
      </div>
    </div>`;
}

export function renderFeedbackAdmin({ items = [], filter = 'abertos', error = '' } = {}) {
  const visible = items.filter((item) => (filter === 'abertos' ? item.status !== 'resolvido' : filter === 'todos' ? true : item.status === filter));
  const open = items.filter((item) => item.status !== 'resolvido').length;
  return `
    <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
      <div>
        <h3 class="font-semibold text-sm">Feedback dos testadores</h3>
        <p class="text-xs text-textSecondary mt-1">${open} em aberto · enviados pelo app e pelo WhatsApp (50 mais recentes).</p>
      </div>
      <div class="flex gap-2">
        <select data-feedback-filter class="bg-surfaceLight border border-surfaceLight rounded-lg px-3 py-1.5 text-xs" aria-label="Filtrar feedback">
          <option value="abertos" ${filter === 'abertos' ? 'selected' : ''}>Em aberto</option>
          <option value="resolvido" ${filter === 'resolvido' ? 'selected' : ''}>Resolvidos</option>
          <option value="todos" ${filter === 'todos' ? 'selected' : ''}>Todos</option>
        </select>
        <button type="button" data-feedback-refresh class="${BUTTON} bg-surfaceLight text-textSecondary">Atualizar</button>
      </div>
    </div>
    ${error ? `<div class="text-xs text-danger bg-danger/10 rounded-lg px-3 py-2 mb-3" role="alert">${escapeHtml(error)}</div>` : ''}
    <div class="space-y-2">${visible.length ? visible.map(renderItem).join('') : '<div class="text-textSecondary text-xs text-center py-3">Nenhum feedback aqui.</div>'}</div>`;
}

export function installFeedbackAdminUi(target = globalThis, options = {}) {
  const documentRef = target?.document;
  if (!documentRef) return null;
  if (target.financeApp?.feedbackAdminUi) return target.financeApp.feedbackAdminUi;
  const service = () => options.service || target.feedbackSdk;
  const isAdmin = options.isAdmin || (() => target.isCurrentUserAdmin?.() === true);
  const getAdminUid = options.getAdminUid || (() => target.financeApp?.authContext?.currentUser?.uid || target.authSdk?.getCurrentUser?.()?.uid || '');
  let state = { items: [], filter: 'abertos', error: '' };

  function panel() {
    let element = documentRef.getElementById('admin-feedback-panel');
    if (element) return element;
    const anchor = documentRef.getElementById('admin-beta-invites-panel') || documentRef.getElementById('admin-users-panel');
    if (!anchor?.parentNode) return null;
    element = documentRef.createElement('div');
    element.id = 'admin-feedback-panel';
    element.className = 'bg-surface rounded-xl p-4 border border-surfaceLight';
    anchor.insertAdjacentElement('afterend', element);
    return element;
  }

  function render() {
    const element = panel();
    if (!element) return;
    element.classList.toggle('hidden', !isAdmin());
    if (isAdmin()) element.innerHTML = renderFeedbackAdmin(state);
  }

  async function refresh() {
    if (!isAdmin() || !service()?.listRecent) return state;
    try {
      state = { ...state, items: await service().listRecent({ max: 50 }), error: '' };
    } catch (error) {
      target.console?.error?.(error);
      state = { ...state, error: 'Erro ao carregar o feedback.' };
    }
    render();
    return state;
  }

  async function setStatus(id, status) {
    try {
      await service().setStatus(getAdminUid(), id, status);
      state = { ...state, items: state.items.map((item) => (item.id === id ? { ...item, status } : item)) };
      render();
      return true;
    } catch (error) {
      target.console?.error?.(error);
      target.showToast?.('Erro ao atualizar o feedback', true);
      return false;
    }
  }

  documentRef.addEventListener('change', (event) => {
    const select = event.target.closest?.('[data-feedback-status]');
    if (select) {
      setStatus(select.dataset.feedbackStatus, select.value);
      return;
    }
    if (event.target.closest?.('[data-feedback-filter]')) {
      state = { ...state, filter: event.target.value };
      render();
    }
  });
  documentRef.addEventListener('click', (event) => {
    if (!event.target.closest?.('[data-feedback-refresh]')) return;
    event.preventDefault();
    refresh();
  });

  const api = { refresh, setStatus, getState: () => state };
  target.financeApp = target.financeApp || {};
  target.financeApp.feedbackAdminUi = api;
  return api;
}
