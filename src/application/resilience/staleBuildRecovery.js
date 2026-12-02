/**
 * Recuperacao de versao antiga do app.
 *
 * Cada publicacao na Vercel troca os nomes dos arquivos das telas carregadas sob demanda
 * (Orcamentos, Configuracoes, Planner...). Uma aba aberta antes da publicacao ainda pede
 * os nomes antigos, que nao existem mais: o import falha e a tela fica presa no
 * carregamento ate a pessoa apertar F5. Aqui o app recarrega sozinho uma vez nesses casos.
 * Um intervalo minimo entre recargas evita ficar recarregando em loop se o erro continuar.
 */
const STORAGE_KEY = 'finance:stale-build-reload-at';
export const STALE_BUILD_RELOAD_INTERVAL_MS = 60_000;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /unable to preload css/i,
  /loading (css )?chunk [\w-]+ failed/i,
  /chunkloaderror/i
];

function messagesOf(error, depth = 0) {
  if (!error || depth > 3) return [];
  const own = [error?.name, error?.message, typeof error === 'string' ? error : ''].filter(Boolean).map(String);
  return own.concat(messagesOf(error?.cause, depth + 1), messagesOf(error?.payload, depth + 1));
}

/** True quando o erro e de arquivo de tela que nao existe mais (versao antiga do app). */
export function isStaleBuildError(error) {
  const texts = messagesOf(error);
  return texts.some((text) => CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(text)));
}

function readLastReload(target) {
  try {
    return Number(target?.sessionStorage?.getItem(STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeLastReload(target, value) {
  try {
    target?.sessionStorage?.setItem(STORAGE_KEY, String(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * Recarrega a pagina se o erro for de versao antiga e nao houve recarga recente.
 * Devolve true quando pediu a recarga.
 */
export function recoverFromStaleBuild(error, target = globalThis, { now = () => Date.now() } = {}) {
  if (!isStaleBuildError(error)) return false;
  if (typeof target?.location?.reload !== 'function') return false;
  const current = now();
  if (current - readLastReload(target) < STALE_BUILD_RELOAD_INTERVAL_MS) return false;
  // Sem sessionStorage nao da para saber se ja recarregou: melhor nao arriscar um loop.
  if (!writeLastReload(target, current)) return false;
  target.location.reload();
  return true;
}

/** Escuta o aviso do Vite (vite:preloadError) e falhas de import nao tratadas. */
export function installStaleBuildRecovery(target = globalThis, options = {}) {
  if (!target?.addEventListener || target.__financeStaleBuildRecovery) return false;
  target.__financeStaleBuildRecovery = true;
  target.addEventListener('vite:preloadError', (event) => {
    if (recoverFromStaleBuild(event?.payload || event, target, options)) event?.preventDefault?.();
  });
  target.addEventListener('unhandledrejection', (event) => {
    if (recoverFromStaleBuild(event?.reason, target, options)) event?.preventDefault?.();
  });
  return true;
}
