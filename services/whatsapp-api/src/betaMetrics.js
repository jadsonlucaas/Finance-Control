import { ApiError } from './errors.js';

/**
 * Metricas de ativacao e uso do beta (Etapa 7, item 5).
 *
 * Calculadas sob demanda pelo servidor quando um admin abre o painel no Dashboard
 * (acao "metricas_beta" no endpoint de cobranca, com o ID token do admin). Nada novo
 * e coletado: usa o que ja existe (perfil com last_login_at, lancamentos, vinculo do
 * WhatsApp, consumo por dia em users/{uid}/usage/{AAAA-MM}, membros do beta).
 * Contas marcadas como "Teste interno" e contas inativas ficam fora.
 */
export const BETA_METRICS_ACTION = 'metricas_beta';
const DAY = 86400000;
const MAX_ROWS = 300;

const ms = (value) => {
  if (!value) return NaN;
  if (typeof value.toMillis === 'function') return value.toMillis();
  return new Date(value).getTime();
};

/** Mensagens do WhatsApp por dia (AAAA-MM-DD) a partir dos documentos de consumo por mes. */
export function messagesByDay(usageDocs = []) {
  const days = {};
  for (const doc of usageDocs) {
    if (!doc?.month || !doc.by_day) continue;
    for (const [dd, value] of Object.entries(doc.by_day)) {
      const count = Number(value?.messages || 0);
      if (count > 0) days[`${doc.month}-${String(dd).padStart(2, '0')}`] = count;
    }
  }
  return days;
}

function sumSince(days, sinceMs) {
  return Object.entries(days).reduce((total, [day, count]) => (ms(`${day}T23:59:59Z`) >= sinceMs ? total + count : total), 0);
}

function lastDay(days) {
  return Object.keys(days).sort().at(-1) || '';
}

const pct = (part, total) => (total ? Math.round((part / total) * 100) : 0);

/**
 * rows: [{ uid, email, status, created_at, last_login_at, internal_test, beta, linked, records, usage: [docs] }]
 */
export function computeBetaMetrics(rows = [], now = new Date()) {
  const nowMs = now.getTime();
  const d7 = nowMs - 7 * DAY;
  const d30 = nowMs - 30 * DAY;
  const excluded = rows.filter((row) => row.internal_test === true || row.status === 'inactive').length;
  const accounts = rows
    .filter((row) => row.internal_test !== true && row.status !== 'inactive')
    .map((row) => {
      const days = messagesByDay(row.usage);
      return {
        uid: row.uid,
        email: String(row.email || ''),
        beta: Boolean(row.beta),
        convite: row.beta?.label || row.beta?.invite_code || '',
        criado_em: row.created_at || '',
        ultimo_acesso_app: row.last_login_at || '',
        ultimo_whatsapp: lastDay(days),
        whatsapp_vinculado: Boolean(row.linked),
        lancamentos: Number(row.records || 0),
        mensagens_7d: sumSince(days, d7),
        mensagens_30d: sumSince(days, d30)
      };
    });
  const count = (fn) => accounts.filter(fn).length;
  const total = accounts.length;
  const withRecord = count((a) => a.lancamentos > 0);
  const linked = count((a) => a.whatsapp_vinculado);
  const usedWa30 = count((a) => a.mensagens_30d > 0);
  return {
    gerado_em: now.toISOString(),
    contas: {
      total,
      fora_das_metricas: excluded,
      novas_7d: count((a) => ms(a.criado_em) >= d7),
      novas_30d: count((a) => ms(a.criado_em) >= d30),
      beta: count((a) => a.beta)
    },
    funil: [
      { etapa: 'Cadastro', contas: total, pct: total ? 100 : 0 },
      { etapa: 'Primeiro lançamento', contas: withRecord, pct: pct(withRecord, total) },
      { etapa: 'WhatsApp vinculado', contas: linked, pct: pct(linked, total) },
      { etapa: 'Usou o WhatsApp (30 dias)', contas: usedWa30, pct: pct(usedWa30, total) }
    ],
    uso: {
      app_ativos_7d: count((a) => ms(a.ultimo_acesso_app) >= d7),
      app_ativos_30d: count((a) => ms(a.ultimo_acesso_app) >= d30),
      whatsapp_ativos_7d: count((a) => a.mensagens_7d > 0),
      whatsapp_ativos_30d: usedWa30,
      mensagens_7d: accounts.reduce((sum, a) => sum + a.mensagens_7d, 0),
      mensagens_30d: accounts.reduce((sum, a) => sum + a.mensagens_30d, 0),
      lancamentos_total: accounts.reduce((sum, a) => sum + a.lancamentos, 0)
    },
    contas_lista: accounts
      .sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)))
      .slice(0, MAX_ROWS)
  };
}

/** Meses (AAAA-MM) que cobrem os ultimos 30 dias. */
export function metricMonths(now = new Date()) {
  const current = now.toISOString().slice(0, 7);
  const before = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 7);
  return before === current ? [current] : [before, current];
}

export function createBetaMetricsService({ store, verifyIdToken, now = () => new Date() } = {}) {
  const configured = Boolean(typeof store?.collectBetaMetricsRows === 'function' && verifyIdToken);

  async function compute(body = {}) {
    if (!configured) throw new ApiError(503, 'BETA_METRICS_NOT_CONFIGURED', 'Metricas indisponiveis no momento.');
    const token = String(body?.idToken || '');
    if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Entre na sua conta.');
    let decoded;
    try {
      decoded = await verifyIdToken(token);
      if (!decoded?.uid) throw new Error('no uid');
    } catch {
      throw new ApiError(401, 'AUTH_INVALID', 'Sessao expirada. Entre de novo.');
    }
    const profile = await store.getUserProfile(decoded.uid);
    const isAdmin = decoded.admin === true || (profile?.status === 'active' && ['admin', 'owner'].includes(profile?.role));
    if (!isAdmin) throw new ApiError(403, 'ADMIN_REQUIRED', 'Apenas administradores.');
    const current = now();
    const rows = await store.collectBetaMetricsRows({ months: metricMonths(current) });
    return computeBetaMetrics(rows, current);
  }

  return { configured, compute };
}
