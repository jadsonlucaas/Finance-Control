import { APP_CHANNEL } from '../../core/brand.js';
import { getLocale } from '../../core/i18n.js';
import { FEEDBACK_KINDS, validateFeedback } from '../../services/feedback.js';

/**
 * "Enviar feedback" (Etapa 7, item 4): abre pelo menu da conta ou pelo selo "Beta".
 * Qualquer elemento com data-open-feedback abre o formulário.
 */
const BUTTON_PRIMARY = 'bg-accent hover:bg-accentDark text-white text-sm font-semibold px-4 py-2.5 rounded-xl disabled:opacity-60';
const BUTTON_SECONDARY = 'border border-surfaceLight text-textSecondary hover:text-textPrimary text-sm font-semibold px-4 py-2.5 rounded-xl';

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

/** state: { open, kind, message, pending, error, sent } */
export function renderFeedback(state = {}) {
  if (!state.open) return '';
  const content = state.sent
    ? `<h2 class="text-lg font-bold text-textPrimary">Feedback enviado</h2>
      <p class="text-sm text-textSecondary mt-2">Obrigado! A equipe recebeu sua mensagem e responde pelo seu e-mail ou WhatsApp se precisar.</p>
      <div class="flex justify-end mt-4">
        <button type="button" data-feedback-action="close" class="${BUTTON_PRIMARY}">Fechar</button>
      </div>`
    : `<h2 class="text-lg font-bold text-textPrimary" id="feedback-title">Enviar feedback</h2>
      <p class="text-sm text-textSecondary mt-1">Conte o que aconteceu ou o que podemos melhorar. Se for um problema, diga o que você fez antes.</p>
      <fieldset class="mt-4">
        <legend class="text-xs font-semibold text-textSecondary mb-2">Tipo</legend>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          ${FEEDBACK_KINDS.map((item) => `<label class="flex items-center gap-2 rounded-lg border ${state.kind === item.value ? 'border-accent text-textPrimary' : 'border-surfaceLight text-textSecondary'} px-3 py-2 text-sm cursor-pointer min-h-[44px]">
            <input type="radio" name="feedback-kind" value="${item.value}" data-feedback-field="kind" ${state.kind === item.value ? 'checked' : ''}> ${item.label}
          </label>`).join('')}
        </div>
      </fieldset>
      <label class="block mt-4 text-xs font-semibold text-textSecondary" for="feedback-message">Mensagem</label>
      <textarea id="feedback-message" data-feedback-field="message" rows="5" maxlength="2000" class="mt-1 w-full bg-bg border border-surfaceLight rounded-lg px-3 py-2 text-sm text-textPrimary">${escapeHtml(state.message || '')}</textarea>
      ${state.error ? `<p class="text-xs text-danger mt-2" role="alert">${escapeHtml(state.error)}</p>` : ''}
      <div class="flex justify-end gap-2 mt-4">
        <button type="button" data-feedback-action="close" class="${BUTTON_SECONDARY}">Cancelar</button>
        <button type="button" data-feedback-action="send" class="${BUTTON_PRIMARY}" ${state.pending ? 'disabled aria-busy="true"' : ''}>${state.pending ? 'Enviando…' : 'Enviar feedback'}</button>
      </div>`;
  return `<div class="fixed inset-0 z-[95] bg-black/60 flex items-center justify-center p-4" data-feedback-modal role="dialog" aria-modal="true" aria-labelledby="feedback-title">
      <div class="bg-surface rounded-2xl border border-surfaceLight w-full max-w-lg max-h-[90vh] overflow-y-auto p-5">${content}</div>
    </div>`;
}

export function createFeedbackModel({ service, render, readForm = () => ({}) }) {
  let state = { open: false };
  const set = (next) => { state = next; render(state); };

  function open() {
    set({ open: true, kind: 'problema', message: '', pending: false, error: '', sent: false });
    return state;
  }

  function close() {
    set({ open: false });
  }

  async function send() {
    if (state.pending) return state;
    const form = { kind: state.kind, message: state.message, ...readForm() };
    const checked = validateFeedback(form);
    if (!checked.ok) {
      set({ ...state, ...form, error: checked.error });
      return state;
    }
    set({ ...state, ...form, pending: true, error: '' });
    try {
      await service.send(checked.value);
      set({ ...state, pending: false, sent: true });
    } catch (error) {
      set({ ...state, pending: false, error: error?.userMessage || 'Não foi possível enviar agora. Tente de novo em instantes.' });
    }
    return state;
  }

  return { open, close, send, getState: () => state };
}

export function installFeedbackUi(target = globalThis, options = {}) {
  const documentRef = target?.document;
  if (!documentRef) return null;
  if (target.financeApp?.feedbackUi) return target.financeApp.feedbackUi;
  const service = options.service ?? target.feedbackSdk;
  if (!service) return null;

  const root = () => {
    let element = documentRef.getElementById('feedback-root');
    if (!element) {
      element = documentRef.createElement('div');
      element.id = 'feedback-root';
      documentRef.body.appendChild(element);
    }
    return element;
  };
  const model = createFeedbackModel({
    service,
    render: (state) => {
      root().innerHTML = renderFeedback(state);
      if (state.open && !state.sent) root().querySelector('[data-feedback-field="message"]')?.focus?.();
    },
    readForm: () => ({
      kind: root().querySelector('[data-feedback-field="kind"]:checked')?.value || '',
      message: root().querySelector('[data-feedback-field="message"]')?.value || ''
    })
  });

  documentRef.addEventListener('click', (event) => {
    if (event.target.closest?.('[data-open-feedback]')) {
      event.preventDefault();
      model.open();
      return;
    }
    const action = event.target.closest?.('[data-feedback-action]')?.dataset.feedbackAction;
    if (action === 'close') model.close();
    if (action === 'send') model.send();
  });
  documentRef.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && model.getState().open) model.close();
    if ((event.key === 'Enter' || event.key === ' ') && event.target?.matches?.('[data-app-channel-badge][data-open-feedback]')) {
      event.preventDefault();
      model.open();
    }
  });

  const api = { installed: true, open: model.open, close: model.close, model };
  target.financeApp = target.financeApp || {};
  target.financeApp.feedbackContext = () => feedbackContext(target);
  target.financeApp.feedbackUi = api;
  return api;
}

export function feedbackContext(target = globalThis) {
  return {
    page: String(target.location?.hash || '').slice(0, 100),
    channel: APP_CHANNEL,
    locale: getLocale(),
    userAgent: String(target.navigator?.userAgent || ''),
    appVersion: String(import.meta.env?.VITE_APP_VERSION || '')
  };
}
