import { formatMoney } from './money.js';

/**
 * Frase curta de confirmacao do cadastro automatico, ja no idioma do usuario.
 * O agente do WhatsApp repassa este texto como esta, sem montar lista nem copiar status.
 */
export const ES_CATEGORIES = Object.freeze({
  'Alimentação': 'Alimentación',
  'Reserva de emergência': 'Fondo de emergencia',
  'Investimentos': 'Inversiones',
  'Transporte': 'Transporte',
  'Habitação': 'Vivienda',
  'Assinaturas': 'Suscripciones',
  'Lazer': 'Ocio',
  'Vestuário': 'Ropa',
  'Cuidados pessoais': 'Cuidado personal',
  'Educação': 'Educación',
  'Saúde': 'Salud',
  'Outros': 'Otros'
});

function formatDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

// "bank:mercado_pago" -> "Mercado pago"; textos livres ficam como estao.
function paymentLabel(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const name = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1).replace(/_/g, ' ') : raw;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** @param {object} publicRecord saida de toPublicRecord; @param {string} locale 'es-ES' ou 'pt-BR' */
export function registrationConfirmation(publicRecord, locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  const category = publicRecord.categoria ? (es ? ES_CATEGORIES[publicRecord.categoria] || publicRecord.categoria : publicRecord.categoria) : '';
  const what = publicRecord.descricao || category;
  const showCategory = category && category.toLowerCase() !== String(what).toLowerCase();
  const income = publicRecord.tipo === 'receita';
  const parts = [];
  if (es) {
    parts.push(`Apuntado: ${income ? 'ingreso de ' : ''}${publicRecord.valor_formatado} en ${what}${showCategory ? ` (${category})` : ''}.`);
    const payment = paymentLabel(publicRecord.forma_pagamento);
    if (payment) parts.push(`Pago: ${payment}.`);
    const due = formatDate(publicRecord.vencimento);
    if (due) parts.push(`Vence el ${due}.`);
  } else {
    parts.push(`Anotado: ${income ? 'receita de ' : ''}${publicRecord.valor_formatado} em ${what}${showCategory ? ` (${category})` : ''}.`);
    const payment = paymentLabel(publicRecord.forma_pagamento);
    if (payment) parts.push(`Pagamento: ${payment}.`);
    const due = formatDate(publicRecord.vencimento);
    if (due) parts.push(`Vence em ${due}.`);
  }
  return parts.join(' ');
}

/**
 * Confirmacao de compra parcelada: quantidade, valor de cada parcela, total e periodo.
 * @param {object} firstRecord toPublicRecord da 1a parcela; @param {object} serie resultado.parcelamento
 */
export function installmentConfirmation(firstRecord, serie, locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  const what = String(firstRecord.descricao || '').replace(/\s*\(\d+\/\d+\)\s*$/, '');
  const category = firstRecord.categoria ? (es ? ES_CATEGORIES[firstRecord.categoria] || firstRecord.categoria : firstRecord.categoria) : '';
  const showCategory = category && category.toLowerCase() !== what.toLowerCase();
  const part = formatMoney(serie.valor_parcela);
  const total = formatMoney(serie.valor_total);
  const lastDiffers = Math.round(serie.ultima_parcela * 100) !== Math.round(serie.valor_parcela * 100);
  const first = formatDate(serie.primeiro_vencimento);
  const last = formatDate(serie.ultimo_vencimento);
  if (es) {
    return [
      `Apuntado: ${what}${showCategory ? ` (${category})` : ''} en ${serie.parcelas} cuotas de ${part}${lastDiffers ? ` (la última de ${formatMoney(serie.ultima_parcela)})` : ''}, total ${total}.`,
      `Primera cuota el ${first}, última el ${last}.`
    ].join(' ');
  }
  return [
    `Anotado: ${what}${showCategory ? ` (${category})` : ''} em ${serie.parcelas}x de ${part}${lastDiffers ? ` (a última de ${formatMoney(serie.ultima_parcela)})` : ''}, total ${total}.`,
    `1ª parcela vence em ${first} e a última em ${last}.`
  ].join(' ');
}

const FIELD_LABELS = Object.freeze({
  description: ['descrição', 'descripción'],
  amount: ['valor', 'importe'],
  category_name: ['categoria', 'categoría'],
  payment_method: ['pagamento', 'pago'],
  due_date: ['vencimento', 'vencimiento'],
  occurred_date: ['data', 'fecha'],
  competence: ['competência', 'mes'],
  status: ['status', 'estado'],
  person: ['pessoa', 'persona']
});

const ES_STATUS = Object.freeze({ 'Em aberto': 'pendiente', 'Pago': 'pagado', 'Pendente': 'pendiente', 'Cancelado': 'cancelado' });

function isEs(locale) {
  return String(locale || '').toLowerCase().startsWith('es');
}

function shortRecord(publicRecord, es) {
  const category = publicRecord.categoria ? (es ? ES_CATEGORIES[publicRecord.categoria] || publicRecord.categoria : publicRecord.categoria) : '';
  const what = publicRecord.descricao || category;
  const parts = [`*${what}*`, publicRecord.valor_formatado];
  if (category && category.toLowerCase() !== String(what).toLowerCase()) parts.push(category);
  const due = formatDate(publicRecord.vencimento);
  if (due) parts.push(es ? `vence el ${due}` : `vence em ${due}`);
  else if (publicRecord.data) parts.push(formatDate(publicRecord.data));
  if (publicRecord.status) parts.push(es ? ES_STATUS[publicRecord.status] || publicRecord.status : publicRecord.status.toLowerCase());
  return parts.filter(Boolean).join(' · ');
}

function changeText(field, value, es) {
  const label = FIELD_LABELS[field]?.[es ? 1 : 0] || field;
  let shown = value;
  if (field === 'amount') shown = formatMoney(value);
  else if (field === 'category_name' && es) shown = ES_CATEGORIES[value] || value;
  else if (field === 'status' && es) shown = ES_STATUS[value] || value;
  else if (/date$/.test(field)) shown = formatDate(value) || value;
  return `${label}: ${shown === '' || shown === undefined || shown === null ? (es ? '(vacío)' : '(vazio)') : shown}`;
}

/**
 * Pergunta pronta (no idioma do usuario) antes de pagar/editar/excluir um lancamento.
 * @param {'marcar_pago'|'editar'|'excluir'} acao
 * @param {object} publicRecord saida de toPublicRecord
 * @param {object} [patch] alteracoes (so editar)
 */
export function actionQuestion(acao, publicRecord, locale = 'pt-BR', patch = {}) {
  const es = isEs(locale);
  const item = shortRecord(publicRecord, es);
  const kind = publicRecord.tipo === 'receita' ? (es ? 'este ingreso' : 'esta receita') : (es ? 'este gasto' : 'esta despesa');
  if (acao === 'marcar_pago') {
    return es ? `¿Marco como pagado ${kind}?\n${item}\n\nResponde *sí* o *no*.` : `Marco como pago ${kind}?\n${item}\n\nResponda *sim* ou *não*.`;
  }
  if (acao === 'editar') {
    const changes = Object.entries(patch)
      .filter(([field]) => FIELD_LABELS[field])
      .map(([field, value]) => `• ${changeText(field, value, es)}`);
    return es
      ? `¿Cambio ${kind}?\n${item}\n\n${changes.join('\n')}\n\nResponde *sí* o *no*.`
      : `Altero ${kind}?\n${item}\n\n${changes.join('\n')}\n\nResponda *sim* ou *não*.`;
  }
  return es ? `¿Borro ${kind}?\n${item}\n\nResponde *sí* o *no*.` : `Excluo ${kind}?\n${item}\n\nResponda *sim* ou *não*.`;
}

/** Frase final depois do "sim" para pagar/editar/excluir. */
export function actionConfirmation(acao, publicRecord, locale = 'pt-BR') {
  const es = isEs(locale);
  const item = shortRecord(publicRecord, es);
  if (acao === 'marcar_pago') return es ? `✅ Marcado como pagado: ${item}` : `✅ Marcado como pago: ${item}`;
  if (acao === 'editar') return es ? `✅ Actualizado: ${item}` : `✅ Alterado: ${item}`;
  return es ? `🗑️ Borrado: ${item}` : `🗑️ Excluído: ${item}`;
}

const BATCH_LIST_LIMIT = 10;

function batchLines(records, es) {
  const lines = records.slice(0, BATCH_LIST_LIMIT).map((record) => `• ${shortRecord({ ...record, status: '' }, es)}`);
  const rest = records.length - BATCH_LIST_LIMIT;
  if (rest > 0) lines.push(es ? `• y ${rest} más` : `• e mais ${rest}`);
  return lines.join('\n');
}

function sumOf(records) {
  return records.reduce((sum, record) => sum + Math.abs(Number(record.valor) || 0), 0);
}

/** Pergunta do pagamento em lote: quantidade, total e a lista (ate 10 itens). */
export function batchPayQuestion(payable, skipped = [], total = sumOf(payable), locale = 'pt-BR') {
  const es = isEs(locale);
  const count = payable.length;
  const head = es
    ? `¿Marco como pagados ${count} ${count === 1 ? 'gasto' : 'gastos'} (total ${formatMoney(total)})?`
    : `Marco como pagos ${count} ${count === 1 ? 'lançamento' : 'lançamentos'} (total ${formatMoney(total)})?`;
  const note = skipped.length
    ? (es ? `\n\n${skipped.length} ya estaba${skipped.length === 1 ? '' : 'n'} pagado${skipped.length === 1 ? '' : 's'}.` : `\n\n${skipped.length} já estava${skipped.length === 1 ? '' : 'm'} pago${skipped.length === 1 ? '' : 's'}.`)
    : '';
  return `${head}\n${batchLines(payable, es)}${note}\n\n${es ? 'Responde *sí* o *no*.' : 'Responda *sim* ou *não*.'}`;
}

/** Resultado do pagamento em lote, so com o que de fato foi gravado. */
export function batchPayConfirmation(paid, skipped = [], locale = 'pt-BR') {
  const es = isEs(locale);
  const parts = [];
  if (paid.length) {
    parts.push(es
      ? `✅ ${paid.length} marcado${paid.length === 1 ? '' : 's'} como pagado${paid.length === 1 ? '' : 's'} (total ${formatMoney(sumOf(paid))}):\n${batchLines(paid, es)}`
      : `✅ ${paid.length} marcado${paid.length === 1 ? '' : 's'} como pago${paid.length === 1 ? '' : 's'} (total ${formatMoney(sumOf(paid))}):\n${batchLines(paid, es)}`);
  } else {
    parts.push(es ? 'No marqué nada como pagado.' : 'Nada foi marcado como pago.');
  }
  if (skipped.length) {
    parts.push(es
      ? `${skipped.length} no ${skipped.length === 1 ? 'cambió' : 'cambiaron'} (ya pagado o modificado después del resumen):\n${batchLines(skipped, es)}`
      : `${skipped.length} ficou de fora (já pago ou alterado depois do resumo):\n${batchLines(skipped, es)}`);
  }
  return parts.join('\n\n');
}

/** Nada em aberto no lote pedido. */
export function nothingToPay(skipped = [], locale = 'pt-BR') {
  const es = isEs(locale);
  if (skipped.length) return es ? `No hay nada pendiente: ${skipped.length} ya ${skipped.length === 1 ? 'estaba pagado' : 'estaban pagados'}.` : `Não há nada em aberto: ${skipped.length} já ${skipped.length === 1 ? 'estava pago' : 'estavam pagos'}.`;
  return es ? 'No encontré gastos pendientes con ese vencimiento.' : 'Não encontrei lançamentos em aberto com esse vencimento.';
}
