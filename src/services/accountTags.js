import { collection, doc, getDocs, serverTimestamp, setDoc } from 'firebase/firestore';

/**
 * Marcas internas de conta, só para admins (Etapa 7, beta).
 *
 * account_tags/{uid}.internal_test = true marca contas da equipe usadas para testar
 * (test@gmail.com, teste.dominio etc.). Elas continuam funcionando normalmente, mas ficam
 * fora das métricas de ativação/uso do beta. O usuário não lê nem grava a própria marca.
 */
const TAGS = 'account_tags';

export function createAccountTagsService(db, auditService = null) {
  // Coleção pequena (uma linha por conta marcada): uma leitura por página do painel.
  async function listTags() {
    const snapshot = await getDocs(collection(db, TAGS));
    return Object.fromEntries(snapshot.docs.map((item) => [item.id, item.data()]));
  }

  async function setInternalTest(adminUid, uid, internalTest, { targetEmail = '' } = {}) {
    if (!adminUid || !uid) throw new Error('ACCOUNT_TAGS_INVALID');
    const value = internalTest === true;
    await setDoc(doc(db, TAGS, uid), { uid, internal_test: value, updated_by: adminUid, updated_at: serverTimestamp() });
    auditService?.logLater?.('admin.account_internal_test', { target_uid: uid, target_email: targetEmail, internal_test: value }, { source: 'web_admin' });
    return { internalTest: value };
  }

  return { listTags, setInternalTest };
}
