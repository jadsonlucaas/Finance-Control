import { addDoc, collection, doc, getDocs, limit, orderBy, query, serverTimestamp, updateDoc } from 'firebase/firestore';

/**
 * Feedback e suporte do beta (Etapa 7, item 4).
 *
 * O usuário envia pelo menu da conta ("Enviar feedback"); o mesmo registro pode chegar pelo
 * WhatsApp (whatsapp-api, source "whatsapp"). O admin acompanha em Configurações e recebe
 * e-mail pelo n8n (workflow que lê /internal/feedback/pendentes).
 */
const FEEDBACK = 'feedback';
export const FEEDBACK_KINDS = Object.freeze([
  { value: 'problema', label: 'Problema' },
  { value: 'sugestao', label: 'Sugestão' },
  { value: 'duvida', label: 'Dúvida' },
  { value: 'elogio', label: 'Elogio' }
]);
export const FEEDBACK_STATUSES = Object.freeze([
  { value: 'novo', label: 'Novo' },
  { value: 'em_andamento', label: 'Em andamento' },
  { value: 'resolvido', label: 'Resolvido' }
]);

export function validateFeedback({ kind = '', message = '' } = {}) {
  const text = String(message || '').trim();
  if (!FEEDBACK_KINDS.some((item) => item.value === kind)) return { ok: false, error: 'Escolha o tipo do feedback.' };
  if (text.length < 3) return { ok: false, error: 'Conte um pouco mais (pelo menos 3 letras).' };
  if (text.length > 2000) return { ok: false, error: 'A mensagem passou de 2000 caracteres.' };
  return { ok: true, value: { kind, message: text } };
}

export function createFeedbackService(db, { getUser = () => null, context = () => ({}), now = () => new Date() } = {}) {
  async function send({ kind, message }) {
    const checked = validateFeedback({ kind, message });
    if (!checked.ok) throw Object.assign(new Error('FEEDBACK_INVALID'), { code: 'FEEDBACK_INVALID', userMessage: checked.error });
    const user = getUser();
    if (!user?.uid) throw Object.assign(new Error('AUTH_REQUIRED'), { code: 'AUTH_REQUIRED' });
    const extra = context() || {};
    const data = {
      uid: user.uid,
      kind: checked.value.kind,
      message: checked.value.message,
      source: 'app',
      status: 'novo',
      notified: false,
      created_at: serverTimestamp()
    };
    if (user.email) data.email = user.email;
    if (extra.page) data.page = String(extra.page).slice(0, 100);
    if (['beta', 'dev', ''].includes(extra.channel)) data.channel = extra.channel;
    if (['pt-BR', 'es-ES'].includes(extra.locale)) data.locale = extra.locale;
    if (extra.userAgent) data.user_agent = String(extra.userAgent).slice(0, 300);
    if (extra.appVersion) data.app_version = String(extra.appVersion).slice(0, 40);
    const ref = await addDoc(collection(db, FEEDBACK), data);
    return { id: ref.id, sentAt: now().toISOString() };
  }

  // Admin: os mais recentes primeiro (filtro de andamento fica na tela, sem indice composto).
  async function listRecent({ max = 50 } = {}) {
    const snapshot = await getDocs(query(collection(db, FEEDBACK), orderBy('created_at', 'desc'), limit(max)));
    return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
  }

  async function setStatus(adminUid, id, status, note) {
    if (!FEEDBACK_STATUSES.some((item) => item.value === status)) throw new Error('FEEDBACK_STATUS_INVALID');
    const patch = { status, updated_by: adminUid, updated_at: serverTimestamp() };
    if (typeof note === 'string') patch.admin_note = note.trim().slice(0, 500);
    await updateDoc(doc(db, FEEDBACK, id), patch);
    return { id, status };
  }

  return { send, listRecent, setStatus };
}
