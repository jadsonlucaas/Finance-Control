// Canal (ambiente) em que esta instancia da API roda.
//
// - beta: a stack que atende os testadores (Firebase finance-control-cce4f, Stripe em modo teste).
// - dev: desenvolvimento; nunca pode apontar para o Firebase do beta/producao.
// - producao: reservado para quando houver cobranca real.
//
// APP_CHANNEL vazio vale "beta" (a stack que ja esta no ar nao precisa mudar),
// ou "dev" quando a API roda com o banco em memoria (WHATSAPP_API_STORE=memory).
// A combinacao proibida (dev + projeto do beta) derruba a API na partida, para que
// credenciais e dados nunca se misturem por engano.

export const CHANNELS = Object.freeze(['beta', 'dev', 'producao']);
export const BETA_PROJECT_ID = 'finance-control-cce4f';

export function resolveChannel({ channel = '', projectId = '', storeMode = '' } = {}) {
  const memory = String(storeMode || '') === 'memory';
  const raw = String(channel || '').trim().toLowerCase();
  const canal = raw || (memory ? 'dev' : 'beta');
  if (!CHANNELS.includes(canal)) {
    return { ok: false, canal, erro: 'APP_CHANNEL_INVALIDO' };
  }
  const project = String(projectId || '').trim();
  if (canal === 'dev' && !memory && project === BETA_PROJECT_ID) {
    return { ok: false, canal, erro: 'DEV_APONTANDO_PARA_BETA' };
  }
  if (canal !== 'dev' && memory) {
    return { ok: false, canal, erro: 'MEMORIA_FORA_DO_DEV' };
  }
  return { ok: true, canal };
}

/**
 * Projeto Firebase que a API vai usar: FIREBASE_PROJECT_ID ou o project_id da service account
 * (JSON em FIREBASE_SERVICE_ACCOUNT_JSON ou arquivo em GOOGLE_APPLICATION_CREDENTIALS).
 * Nunca lanca erro; devolve '' quando nao da para saber.
 */
export function detectProjectId({ env = {}, serviceAccountJson = '', readFile = null } = {}) {
  const explicit = String(env.FIREBASE_PROJECT_ID || '').trim();
  if (explicit) return explicit;
  const fromJson = (text) => {
    try {
      return String(JSON.parse(text)?.project_id || '').trim();
    } catch {
      return '';
    }
  };
  if (serviceAccountJson) return fromJson(serviceAccountJson);
  const path = String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (path && typeof readFile === 'function') {
    try {
      return fromJson(readFile(path));
    } catch {
      return '';
    }
  }
  return '';
}
