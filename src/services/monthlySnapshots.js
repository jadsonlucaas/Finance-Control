import { doc, setDoc } from 'firebase/firestore';
import { MONTHLY_SNAPSHOTS_COLLECTION } from '../domain/monthlySnapshots.js';

/**
 * Gravacao do resumo mensal calculado (users/{uid}/monthly_snapshots/{AAAA-MM}).
 * Documento inteiro por mes: o Dashboard e a unica fonte; a API do WhatsApp so le.
 */
export function createMonthlySnapshotService(db) {
  async function saveSnapshot(uid, snapshot) {
    if (!uid) throw new Error('AUTH_REQUIRED');
    if (!snapshot?.competence || snapshot.owner_uid !== uid) throw new Error('INVALID_SNAPSHOT');
    await setDoc(doc(db, 'users', uid, MONTHLY_SNAPSHOTS_COLLECTION, snapshot.competence), snapshot);
    return snapshot;
  }

  return { saveSnapshot };
}
