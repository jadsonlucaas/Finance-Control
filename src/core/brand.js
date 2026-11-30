// Nome do app num lugar só.
//
// A marca definitiva ainda não foi aprovada; até lá o app usa um nome
// provisório. Para trocar, basta definir VITE_APP_NAME na Vercel (e redeploy)
// ou mudar DEFAULT_APP_NAME aqui. Textos de interface e mensagens evitam citar
// o nome; só o título da aba, o topo e a tela de entrada usam esta constante.

import { onLocaleChange, translateText } from './i18n.js';

export const DEFAULT_APP_NAME = 'Controle Financeiro';

export function resolveAppName(env = {}) {
  const value = String(env?.VITE_APP_NAME ?? '').replace(/\s+/g, ' ').trim();
  return value || DEFAULT_APP_NAME;
}

export const APP_NAME = resolveAppName(import.meta.env || {});

/** Aplica o nome no título da aba, no topo (#app-title) e na tela de entrada. */
export function applyAppName(target = globalThis, name = APP_NAME) {
  const documentRef = target?.document;
  if (!documentRef) return name;
  const translate = (text) => translateText(text) || text;
  const label = translate(name);
  documentRef.title = label;
  documentRef.querySelectorAll?.('[data-app-name]').forEach((element) => {
    element.textContent = label;
  });
  const title = documentRef.getElementById?.('app-title');
  if (title) title.textContent = label;
  return label;
}

// Canal do build (Etapa 7): o app no ar é o beta; builds locais e de staging são dev.
// VITE_APP_CHANNEL manda; sem ele, local-e2e/staging viram "dev" e o resto não mostra selo.
const CHANNELS = ['beta', 'dev'];

export function resolveAppChannel(env = {}) {
  const value = String(env?.VITE_APP_CHANNEL ?? '').trim().toLowerCase();
  if (CHANNELS.includes(value)) return value;
  const environment = String(env?.VITE_FINANCE_ENV ?? '').trim();
  if (environment === 'local-e2e' || environment === 'staging') return 'dev';
  return '';
}

export const APP_CHANNEL = resolveAppChannel(import.meta.env || {});

const CHANNEL_LABELS = { beta: 'Beta', dev: 'Dev' };
const CHANNEL_CLASSES = {
  beta: 'app-channel-badge ml-2 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-accent/15 text-accent align-middle',
  dev: 'app-channel-badge ml-2 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-warn/15 text-warn align-middle'
};

/** Mostra o selo "Beta"/"Dev" ao lado do título do topo; sem canal, remove o selo. */
export function applyAppChannel(target = globalThis, channel = APP_CHANNEL) {
  const documentRef = target?.document;
  if (!documentRef) return channel;
  if (documentRef.documentElement?.dataset) {
    if (channel) documentRef.documentElement.dataset.appChannel = channel;
    else delete documentRef.documentElement.dataset.appChannel;
  }
  const title = documentRef.getElementById?.('app-title');
  const existing = documentRef.querySelector?.('[data-app-channel-badge]') || null;
  if (!channel || !title) {
    existing?.remove?.();
    return channel;
  }
  const badge = existing || documentRef.createElement('span');
  badge.setAttribute('data-app-channel-badge', channel);
  badge.className = CHANNEL_CLASSES[channel];
  badge.textContent = CHANNEL_LABELS[channel];
  if (channel === 'beta') {
    // O selo do beta também abre o "Enviar feedback".
    badge.setAttribute('data-open-feedback', '');
    badge.setAttribute('role', 'button');
    badge.setAttribute('tabindex', '0');
    badge.className += ' cursor-pointer';
  }
  badge.title = channel === 'beta'
    ? (translateText('Versão de testes: pode mudar e ter falhas. Envie seu feedback.') || 'Versão de testes: pode mudar e ter falhas. Envie seu feedback.')
    : 'Ambiente de desenvolvimento: não use dados reais.';
  if (!existing) title.insertAdjacentElement?.('afterend', badge);
  return channel;
}

/** Aplica agora e de novo quando o idioma da conta muda. */
export function installAppName(target = globalThis) {
  applyAppName(target);
  applyAppChannel(target);
  onLocaleChange(() => {
    applyAppName(target);
    applyAppChannel(target);
  });
  target.financeBrand = Object.freeze({ name: APP_NAME, channel: APP_CHANNEL, apply: () => applyAppName(target) });
}
