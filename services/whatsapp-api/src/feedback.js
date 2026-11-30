import { ApiError } from './errors.js';

/**
 * Feedback e suporte do beta (Etapa 7, item 4).
 *
 * feedback/{id}: o Dashboard grava direto (regras do Firestore); pelo WhatsApp, a rota
 * /internal/whatsapp/feedback grava com source "whatsapp". Todo feedback nasce com
 * notified=false; o workflow do n8n chama /internal/feedback/pendentes a cada poucos minutos,
 * recebe os novos e manda um e-mail ao admin (a rota ja marca como avisados).
 */
export const FEEDBACK_KINDS = Object.freeze(['problema', 'sugestao', 'duvida', 'elogio']);
export const FEEDBACK_PENDING_PATH = '/internal/feedback/pendentes';
const MAX_MESSAGE = 2000;

export function normalizeFeedbackKind(value) {
  const raw = String(value || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (FEEDBACK_KINDS.includes(raw)) return raw;
  if (['erro', 'bug', 'falha', 'suporte', 'ayuda', 'error', 'fallo'].includes(raw)) return 'problema';
  if (['ideia', 'idea', 'pedido', 'sugerencia'].includes(raw)) return 'sugestao';
  if (['pregunta', 'pergunta'].includes(raw)) return 'duvida';
  return 'problema';
}

export function buildWhatsAppFeedback({ uid, body, prefs = {}, now }) {
  const message = String(body?.mensagem || '').replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE);
  if (message.length < 3) throw new ApiError(400, 'FEEDBACK_EMPTY', 'Escreva a mensagem do feedback.');
  return {
    uid,
    kind: normalizeFeedbackKind(body?.tipo),
    message,
    source: 'whatsapp',
    status: 'novo',
    notified: false,
    locale: prefs.locale === 'es-ES' ? 'es-ES' : 'pt-BR',
    created_at: now
  };
}

export function feedbackAskReply(locale) {
  return locale === 'es-ES'
    ? '¡Claro! Cuéntame en un mensaje qué pasó o cuál es tu sugerencia y lo envío al equipo.'
    : 'Claro! Me conte em uma mensagem o que aconteceu ou qual é a sua sugestão, que eu envio para a equipe.';
}

export function feedbackReply(locale) {
  return locale === 'es-ES'
    ? 'Gracias. Tu mensaje llegó al equipo y te responderemos por aquí si hace falta.'
    : 'Obrigado! Sua mensagem chegou à equipe e, se precisar, respondemos por aqui.';
}

/** Resumo para o e-mail do admin: sem telefone, mensagem cortada. */
export function toNotification(item) {
  const created = item.created_at?.toDate ? item.created_at.toDate() : new Date(item.created_at);
  return {
    id: item.id,
    tipo: item.kind,
    origem: item.source,
    email: String(item.email || ''),
    pagina: String(item.page || ''),
    mensagem: String(item.message || '').slice(0, 500),
    criado_em: Number.isFinite(created?.getTime?.()) ? created.toISOString() : ''
  };
}

export function createFeedbackService({ store, now = () => new Date() } = {}) {
  const configured = typeof store?.createFeedback === 'function' && typeof store?.takePendingFeedback === 'function';

  async function fromWhatsApp(uid, body, prefs) {
    if (!configured) throw new ApiError(503, 'FEEDBACK_NOT_CONFIGURED', 'Feedback indisponivel no momento.');
    // O agente as vezes chama a ferramenta antes de o usuario contar o que houve
    // ("quero mandar uma sugestao"): nada e gravado e a resposta pede o relato.
    if (String(body?.mensagem || '').replace(/\s+/g, ' ').trim().length < 3) {
      return { resultado: 'feedback_sem_mensagem', resposta_usuario: feedbackAskReply(prefs?.locale) };
    }
    const data = buildWhatsAppFeedback({ uid, body, prefs, now: now() });
    const id = await store.createFeedback(data);
    return { resultado: 'feedback_registrado', id, resposta_usuario: feedbackReply(data.locale) };
  }

  async function takePending({ limit = 20 } = {}) {
    if (!configured) throw new ApiError(503, 'FEEDBACK_NOT_CONFIGURED', 'Feedback indisponivel no momento.');
    const items = await store.takePendingFeedback({ limit: Math.min(50, Math.max(1, Number(limit) || 20)), now: now() });
    return { total: items.length, itens: items.map(toNotification) };
  }

  return { configured, fromWhatsApp, takePending };
}
