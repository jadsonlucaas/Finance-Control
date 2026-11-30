/**
 * Painel "Métricas do beta" (só admin): ativação e uso, calculados pelo servidor sob demanda.
 * Contas marcadas como "Teste interno" e inativas ficam de fora.
 */
const BUTTON = 'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-60';

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function day(value) {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '-';
}

function tile(label, value, hint = '') {
  return `<div class="rounded-xl border border-surfaceLight bg-surfaceLight/40 p-3" ${hint ? `title="${escapeHtml(hint)}"` : ''}>
      <div class="text-[11px] text-textSecondary">${escapeHtml(label)}</div>
      <div class="text-lg font-bold text-textPrimary mt-1 tabular-nums">${escapeHtml(String(value))}</div>
    </div>`;
}

export function renderBetaMetrics({ metrics = null, pending = false, error = '' } = {}) {
  const header = `
    <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
      <div>
        <h3 class="font-semibold text-sm">Métricas do beta</h3>
        <p class="text-xs text-textSecondary mt-1">${metrics ? `Calculado em ${escapeHtml(new Date(metrics.gerado_em).toLocaleString('pt-BR'))} · ${metrics.contas.fora_das_metricas} contas fora (teste interno ou inativas)` : 'Ativação e uso do app e do WhatsApp. Contas de teste interno ficam de fora.'}</p>
      </div>
      <button type="button" data-beta-metrics-refresh class="${BUTTON} bg-accent text-white hover:bg-accentDark" ${pending ? 'disabled aria-busy="true"' : ''}>${pending ? 'Calculando…' : metrics ? 'Atualizar' : 'Calcular métricas'}</button>
    </div>`;
  const errorHtml = error ? `<div class="text-xs text-danger bg-danger/10 rounded-lg px-3 py-2 mb-3" role="alert">${escapeHtml(error)}</div>` : '';
  if (!metrics) return header + errorHtml;
  const { contas, funil, uso } = metrics;
  const funnel = funil.map((step) => `
      <div class="flex items-center gap-3 text-xs">
        <span class="w-44 shrink-0 text-textSecondary">${escapeHtml(step.etapa)}</span>
        <span class="flex-1 h-2 rounded-full bg-surfaceLight overflow-hidden"><span class="block h-full bg-accent" style="width:${Math.max(0, Math.min(100, Number(step.pct) || 0))}%"></span></span>
        <span class="w-20 text-right tabular-nums text-textPrimary">${step.contas} · ${step.pct}%</span>
      </div>`).join('');
  const rows = metrics.contas_lista.map((row) => `
      <tr class="border-t border-surfaceLight">
        <td class="py-1.5 pr-2 truncate max-w-[180px]">${escapeHtml(row.email || row.uid)}${row.beta ? ' <span class="text-accent">· beta</span>' : ''}</td>
        <td class="py-1.5 pr-2 tabular-nums">${day(row.criado_em)}</td>
        <td class="py-1.5 pr-2 tabular-nums">${row.ultimo_acesso_app ? day(row.ultimo_acesso_app) : '-'}</td>
        <td class="py-1.5 pr-2 tabular-nums">${row.ultimo_whatsapp ? day(`${row.ultimo_whatsapp}T00:00:00Z`) : (row.whatsapp_vinculado ? 'vinculado' : '-')}</td>
        <td class="py-1.5 pr-2 text-right tabular-nums">${row.lancamentos}</td>
        <td class="py-1.5 text-right tabular-nums">${row.mensagens_30d}</td>
      </tr>`).join('');
  return `${header}${errorHtml}
    <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
      ${tile('Contas no beta', contas.total, 'Sem teste interno e sem inativas')}
      ${tile('Novas em 7 dias', contas.novas_7d)}
      ${tile('Entraram por convite', contas.beta)}
      ${tile('Lançamentos (total)', uso.lancamentos_total)}
      ${tile('Ativos no app (7 dias)', uso.app_ativos_7d, `30 dias: ${uso.app_ativos_30d}`)}
      ${tile('Ativos no WhatsApp (7 dias)', uso.whatsapp_ativos_7d, `30 dias: ${uso.whatsapp_ativos_30d}`)}
      ${tile('Mensagens (7 dias)', uso.mensagens_7d)}
      ${tile('Mensagens (30 dias)', uso.mensagens_30d)}
    </div>
    <h4 class="text-xs font-semibold text-textSecondary mt-4 mb-2">Ativação</h4>
    <div class="space-y-2">${funnel}</div>
    <details class="mt-4">
      <summary class="text-xs font-semibold text-textSecondary cursor-pointer">Por conta (${metrics.contas_lista.length})</summary>
      <div class="overflow-x-auto mt-2">
        <table class="w-full text-xs">
          <thead><tr class="text-left text-textSecondary"><th class="pb-1 pr-2 font-medium">Conta</th><th class="pb-1 pr-2 font-medium">Cadastro</th><th class="pb-1 pr-2 font-medium">Último acesso</th><th class="pb-1 pr-2 font-medium">Último WhatsApp</th><th class="pb-1 pr-2 font-medium text-right">Lançamentos</th><th class="pb-1 font-medium text-right">Msgs 30d</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </details>`;
}

export function installBetaMetricsUi(target = globalThis, options = {}) {
  const documentRef = target?.document;
  if (!documentRef) return null;
  if (target.financeApp?.betaMetricsUi) return target.financeApp.betaMetricsUi;
  const billing = () => options.billing || target.billingCheckoutSdk;
  const isAdmin = options.isAdmin || (() => target.isCurrentUserAdmin?.() === true);
  let state = { metrics: null, pending: false, error: '' };

  function panel() {
    let element = documentRef.getElementById('admin-beta-metrics-panel');
    if (element) return element;
    const users = documentRef.getElementById('admin-users-panel');
    if (!users?.parentNode) return null;
    element = documentRef.createElement('div');
    element.id = 'admin-beta-metrics-panel';
    element.className = 'bg-surface rounded-xl p-4 border border-surfaceLight';
    // Primeiro painel do admin: os números ficam no topo.
    users.parentNode.insertBefore(element, users);
    return element;
  }

  function render() {
    const element = panel();
    if (!element) return;
    element.classList.toggle('hidden', !isAdmin());
    if (isAdmin()) element.innerHTML = renderBetaMetrics(state);
  }

  async function load() {
    if (state.pending || !billing()?.call) return state;
    state = { ...state, pending: true, error: '' };
    render();
    try {
      state = { metrics: await billing().call('metricas_beta'), pending: false, error: '' };
    } catch (error) {
      target.console?.error?.(error);
      state = { ...state, pending: false, error: 'Não foi possível calcular as métricas agora.' };
    }
    render();
    return state;
  }

  documentRef.addEventListener('click', (event) => {
    if (!event.target.closest?.('[data-beta-metrics-refresh]')) return;
    event.preventDefault();
    load();
  });

  const api = { refresh: async () => { render(); return state; }, load, getState: () => state };
  target.financeApp = target.financeApp || {};
  target.financeApp.betaMetricsUi = api;
  return api;
}
