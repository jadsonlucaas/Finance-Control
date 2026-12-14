/**
 * Mantem users/{uid}/monthly_snapshots em dia com o que o Dashboard calcula.
 *
 * Roda depois que os lancamentos carregam ou mudam (evento financeRecordsChanged),
 * com espera curta para juntar varias mudancas. Monta o resumo de cada mes da
 * janela (3 para tras, 12 para frente) e grava so os meses cujo conteudo mudou,
 * para nao gastar cota do Firestore a cada abertura do app.
 */
import { currentCompetenceKey } from '../../core/dates.js';
import {
  buildMonthlySnapshot,
  monthlySnapshotMonths,
  monthlySnapshotSignature
} from '../../domain/monthlySnapshots.js';

export const MONTHLY_SNAPSHOT_SYNC_DELAY_MS = 4000;
const STORAGE_PREFIX = 'financeMonthlySnapshots:v1:';

function hashText(text) {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
  return hash.toString(36);
}

function readHashes(storage, uid) {
  try {
    const parsed = JSON.parse(storage?.getItem?.(`${STORAGE_PREFIX}${uid}`) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeHashes(storage, uid, hashes) {
  try {
    storage?.setItem?.(`${STORAGE_PREFIX}${uid}`, JSON.stringify(hashes));
  } catch {
    // Sem localStorage (modo privado): grava de novo na proxima abertura, sem erro.
  }
}

/**
 * @param target window (ou um objeto de teste)
 * @param options.getMonthModel (AAAA-MM) => { incomes, expenses } | null
 * @param options.getService () => { saveSnapshot(uid, snapshot) } | null
 */
export function createMonthlySnapshotSync(target = globalThis, options = {}) {
  const getUid = options.getUid || (() => target.authSdk?.getCurrentUser?.()?.uid || '');
  const getService = options.getService || (() => target.monthlySnapshotsSdk || null);
  const getMonthModel = options.getMonthModel || ((month) => target.getDashboardUnfilteredMonthModel?.(month) || null);
  const getCurrentCompetence = options.getCurrentCompetence || (() => currentCompetenceKey());
  const now = options.now || (() => new Date().toISOString());
  const storage = options.storage === undefined ? target.localStorage : options.storage;
  const delayMs = options.delayMs ?? MONTHLY_SNAPSHOT_SYNC_DELAY_MS;
  const setTimer = options.setTimeout || target.setTimeout?.bind(target) || setTimeout;
  const clearTimer = options.clearTimeout || target.clearTimeout?.bind(target) || clearTimeout;

  let timer = null;
  let running = null;
  let rerun = false;

  async function syncNow() {
    const uid = getUid();
    const service = getService();
    if (!uid || !service) return { written: 0, skipped: true };
    const months = monthlySnapshotMonths(getCurrentCompetence());
    const hashes = readHashes(storage, uid);
    const calculatedAt = now();
    let written = 0;
    for (const month of months) {
      const model = getMonthModel(month);
      if (!model) return { written, skipped: true };
      const snapshot = buildMonthlySnapshot({ uid, competence: month, incomes: model.incomes, expenses: model.expenses, calculatedAt });
      const hash = hashText(monthlySnapshotSignature(snapshot));
      if (hashes[month] === hash) continue;
      // Conta mudou no meio (logout/login): para sem gravar dados de uma conta na outra.
      if (getUid() !== uid) return { written, skipped: true };
      await service.saveSnapshot(uid, snapshot);
      hashes[month] = hash;
      written += 1;
    }
    Object.keys(hashes).forEach((month) => { if (!months.includes(month)) delete hashes[month]; });
    writeHashes(storage, uid, hashes);
    return { written, skipped: false };
  }

  function run() {
    if (running) {
      rerun = true;
      return running;
    }
    running = syncNow()
      .catch((error) => {
        // Sem valores financeiros no log: so o codigo do erro.
        console.warn('Resumo mensal nao gravado', error?.code || error?.message || 'erro');
        return { written: 0, skipped: true, error: true };
      })
      .finally(() => {
        running = null;
        if (rerun) {
          rerun = false;
          schedule();
        }
      });
    return running;
  }

  function schedule() {
    if (timer) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      run();
    }, delayMs);
  }

  return { schedule, run, syncNow };
}

export function installMonthlySnapshotSync(target = globalThis, options = {}) {
  if (target.financeApp?.monthlySnapshotSync) return target.financeApp.monthlySnapshotSync;
  const sync = createMonthlySnapshotSync(target, options);
  target.addEventListener?.('financeRecordsChanged', () => sync.schedule());
  target.financeApp = target.financeApp || {};
  target.financeApp.monthlySnapshotSync = sync;
  return sync;
}
