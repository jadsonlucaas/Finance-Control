import { createHash } from 'node:crypto';
import { ApiError, badRequest } from './errors.js';
import { isDate } from './dates.js';
import { formatMoney, parseAmount } from './money.js';
import { ES_CATEGORIES } from './confirmationText.js';
import { autoExpenseCategory, canonicalPaymentMethod, normalizeKey } from './references.js';
import { addMonthsClamped } from '../../../src/domain/installmentSeries.js';

/**
 * Fatura de cartao de credito lida pelo WhatsApp (PDF ou foto).
 *
 * O n8n extrai os itens com IA e chama acoes/preparar com acao "importar_fatura".
 * Aqui os itens viram lancamentos (um por compra, ou um so com o total) e um resumo curto
 * no idioma do usuario. Nada e gravado antes do "sim": a fatura fica como acao pendente.
 *
 * dados = {
 *   cartao?: 'Nubank', vencimento: 'AAAA-MM-DD', total?: 2345.67, forma_pagamento?: 'Cartao Nubank',
 *   modo?: 'itens' | 'total',
 *   fatura_anterior?: 775.36,
 *   itens: [{ descricao, valor, data?: 'AAAA-MM-DD', parcela?: '3/10', categoria?, tipo?, encargos? }]
 * }
 * valor negativo (ou credito/estorno) nao vira lancamento: aparece so no resumo.
 * tipo "financiamento" (Pix no credito, saque, parcelamento da fatura): so os encargos (juros/IOF)
 * viram lancamento; o valor principal e dinheiro movido e entra so na conferencia do total.
 */
export const INVOICE_MODES = Object.freeze(['itens', 'total']);
export const MAX_INVOICE_ITEMS = 300;
const MAX_TEXT = 140;
const SUMMARY_CATEGORIES = 4;
const SUMMARY_LARGEST = 3;
// Teto de parcelas futuras numa importacao (cada compra ja vai no maximo ate 120x).
export const MAX_FUTURE_INSTALLMENTS = 1000;

// Pagamento da fatura anterior nao e compra: fica fora da importacao.
const PAYMENT_LINE = /\b(pagamento|pagto|pgto|pago)\b.*\b(recebido|efetuado|fatura|factura|tarjeta|cartao|obrigado|deb|debito|c\/c|conta)\b|\bpago de (la )?(factura|tarjeta)\b|\bpagamento (de )?fatura\b/;
const LINE_TYPES = new Set(['compra', 'parcela', 'tarifa', 'credito', 'pagamento', 'financiamento']);
// "BRANDAO COLCHOES 01/21", "LOJA X PARC 03/10": a parcela sai da descricao (vai para o sufixo "(1/21)").
const INSTALLMENT_IN_TEXT = /\s*\b(?:parc(?:ela)?\.?\s*)?(\d{1,3})\s*\/\s*(\d{1,3})\b\s*/i;
const CREDIT_LINE = /\b(estorno|credito|reembolso|devolucao|devolucion|abono|cashback|desconto|descuento)\b/;
const FINANCING_NAME = /\b(pix|saque|retirada|parcelamento|parcelado|emprestimo|prestamo|financiamento|financiacion|credito)\b/;
const FEE_LINE = /\b(anuidade|anualidad|cuota anual|juros|interes(es)?|iof|multa|encargo|encargos|tarifa|comision|seguro|mora)\b/;

function sanitizeText(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

function parseInstallment(value) {
  const match = /(\d{1,3})\s*(?:\/|de|of)\s*(\d{1,3})/i.exec(String(value ?? ''));
  if (!match) return null;
  const current = Number(match[1]);
  const total = Number(match[2]);
  if (!current || !total || current > total || total > 120) return null;
  return { current, total };
}

function formatDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** Separa compras, creditos e pagamentos; valida o basico sem depender do banco. */
export function normalizeInvoice(dados = {}) {
  const vencimento = String(dados.vencimento || '').trim();
  if (!isDate(vencimento)) throw badRequest('INVOICE_DUE_DATE_REQUIRED', 'Informe o vencimento da fatura (dados.vencimento em AAAA-MM-DD).');
  const modo = dados.modo === undefined || dados.modo === null || dados.modo === '' ? 'itens' : String(dados.modo);
  if (!INVOICE_MODES.includes(modo)) throw badRequest('INVALID_INVOICE_MODE', `modo deve ser ${INVOICE_MODES.join(' ou ')}.`);
  if (!Array.isArray(dados.itens) || !dados.itens.length) throw badRequest('INVOICE_ITEMS_REQUIRED', 'A fatura veio sem compras (dados.itens).');
  if (dados.itens.length > MAX_INVOICE_ITEMS) throw badRequest('TOO_MANY_INVOICE_ITEMS', `A fatura tem mais de ${MAX_INVOICE_ITEMS} itens.`);

  const charges = [];
  const credits = [];
  const paymentLines = [];
  const financings = [];
  dados.itens.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const descricao = sanitizeText(item.descricao);
    const amount = parseAmount(item.valor);
    if (!descricao || !Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 10_000_000) return;
    const key = normalizeKey(descricao);
    // Tipo da linha dito pela IA vale mais que as palavras da descricao.
    const lineType = LINE_TYPES.has(String(item.tipo || '')) ? String(item.tipo) : '';
    if (lineType === 'pagamento' || (!lineType && PAYMENT_LINE.test(key))) {
      paymentLines.push({ descricao, valor: round2(Math.abs(amount)) });
      return;
    }
    const lineDate = isDate(String(item.data || '')) && String(item.data) <= vencimento ? String(item.data) : vencimento;
    if (lineType === 'financiamento' && amount > 0) {
      const fees = parseAmount(item.encargos);
      const encargos = Number.isFinite(fees) && fees > 0 && fees < amount ? round2(fees) : 0;
      // A IA as vezes usa o nome de quem recebeu o Pix como descricao: troca por um nome do que e.
      const name = FINANCING_NAME.test(key) ? descricao : 'Pix/saque no crédito';
      financings.push({ descricao: name, valor: round2(amount), encargos, principal: round2(amount - encargos) });
      if (encargos) {
        charges.push({ descricao: `${name} (juros/IOF)`.slice(0, MAX_TEXT), valor: encargos, data: lineDate, parcela: null, categoria: sanitizeText(item.categoria), tarifa: true, financiamento: true });
      }
      return;
    }
    if (lineType === 'credito' || amount < 0 || item.credito === true || (!lineType && CREDIT_LINE.test(key) && !FEE_LINE.test(key))) {
      credits.push({ descricao, valor: round2(Math.abs(amount)) });
      return;
    }
    const data = lineDate;
    const inText = INSTALLMENT_IN_TEXT.exec(descricao);
    const parcela = parseInstallment(item.parcela) || (inText ? parseInstallment(`${inText[1]}/${inText[2]}`) : null);
    const cleanDescription = parcela && inText ? (descricao.replace(INSTALLMENT_IN_TEXT, ' ').trim() || descricao) : descricao;
    charges.push({
      descricao: cleanDescription,
      valor: round2(amount),
      data,
      parcela,
      categoria: sanitizeText(item.categoria),
      tarifa: lineType === 'tarifa' || FEE_LINE.test(key)
    });
  });
  if (!charges.length) throw badRequest('INVOICE_ITEMS_REQUIRED', 'Nenhuma compra valida encontrada na fatura.');

  const declaredTotal = parseAmount(dados.total);
  const previous = parseAmount(dados.fatura_anterior);
  return {
    moeda: sanitizeText(dados.moeda).toUpperCase().slice(0, 3),
    cartao: sanitizeText(dados.cartao).slice(0, 40),
    forma_pagamento: sanitizeText(dados.forma_pagamento),
    vencimento,
    modo,
    charges,
    credits,
    payments: paymentLines.length,
    paymentLines,
    financings,
    previousInvoice: Number.isFinite(previous) && previous > 0 ? round2(previous) : null,
    declaredTotal: Number.isFinite(declaredTotal) && declaredTotal > 0 ? round2(declaredTotal) : null,
    chargesTotal: round2(charges.reduce((sum, item) => sum + item.valor, 0)),
    creditsTotal: round2(credits.reduce((sum, item) => sum + item.valor, 0))
  };
}

/** Chave estavel da fatura: mandar o mesmo arquivo de novo nao duplica nada. */
export function invoiceKey(uid, invoice) {
  const lines = invoice.charges.map((item) => `${normalizeKey(item.descricao)}|${item.valor.toFixed(2)}|${item.data}`).sort();
  return createHash('sha256').update(JSON.stringify([uid, invoice.vencimento, normalizeKey(invoice.cartao), lines])).digest('hex').slice(0, 20);
}

/** Chave de uma nova importacao da mesma fatura, depois de a anterior ser desfeita. */
export function invoiceKeyGeneration(baseKey, generation) {
  return createHash('sha256').update(`${baseKey}:${generation}`).digest('hex').slice(0, 20);
}

function paymentMethodFor(invoice, paymentMethods) {
  const wanted = invoice.forma_pagamento || (invoice.cartao ? `Cartão ${invoice.cartao}` : 'Cartão de crédito');
  // Reaproveita a forma ja usada pelo usuario que cita o cartao ("Nubank" -> "Cartao Nubank").
  const cardKey = normalizeKey(invoice.cartao);
  const existing = cardKey ? paymentMethods.find((item) => normalizeKey(item).includes(cardKey)) : '';
  return existing || canonicalPaymentMethod(paymentMethods, wanted);
}

// "UBER *TRIP 123", "Uber" -> "uber"; "GERALDS BURGER LTDA" -> "geralds burger".
const MERCHANT_NOISE = new Set(['ltda', 'me', 'sa', 'eireli', 'epp', 'com', 'br', 'www', 'pag', 'pagseguro', 'mp', 'ifd', 'parc', 'parcela']);
export function merchantKey(text) {
  const words = normalizeKey(text).replace(/[^a-z0-9 ]+/g, ' ').split(' ')
    .filter((word) => word && !/^\d+$/.test(word) && !MERCHANT_NOISE.has(word) && word.length > 1);
  return words.slice(0, 2).join(' ');
}

/**
 * Categoria que o usuario ja usa para o mesmo estabelecimento (lancamentos dele, menos "Outros").
 * Chave pelas 2 primeiras palavras e tambem pela 1a (ex.: "uber trip" e "uber").
 */
export function buildCategoryHistory(records = []) {
  const counts = new Map();
  records.forEach((record) => {
    if (!record || record.type !== 'saida' || record.archived === true) return;
    const name = String(record.category_name || '').trim();
    if (!name || normalizeKey(name) === 'outros') return;
    const full = merchantKey(record.description || record.purchase_name);
    if (!full) return;
    [full, full.split(' ')[0]].forEach((key) => {
      if (!key || key.length < 3) return;
      const byCategory = counts.get(key) || new Map();
      const id = `${name}|${record.macro_category || ''}`;
      byCategory.set(id, (byCategory.get(id) || 0) + 1);
      counts.set(key, byCategory);
    });
  });
  const history = new Map();
  counts.forEach((byCategory, key) => {
    const [best] = [...byCategory.entries()].sort((a, b) => b[1] - a[1]);
    const [category_name, macro_category] = best[0].split('|');
    history.set(key, { category_name, macro_category: macro_category || undefined });
  });
  return history;
}

function categoryFor(item, lookups, history) {
  const full = merchantKey(item.descricao);
  const known = full && (history.get(full) || (full.split(' ')[0].length >= 4 ? history.get(full.split(' ')[0]) : null));
  if (known && lookups.catalog.categorias.some((entry) => entry.nome === known.category_name)) return known;
  // "Outros" vindo da IA nao e escolha de verdade: tenta antes as palavras da descricao.
  const generic = ['outros', 'otros', 'outro', 'otro'].includes(normalizeKey(item.categoria));
  return autoExpenseCategory(lookups.catalog, { descricao: item.descricao, categoria: generic ? '' : item.categoria });
}

/** Lancamentos (sem id) prontos para o contrato de dados. */
export function buildInvoiceRecords(invoice, { lookups, nowIso, base }) {
  const paymentMethod = paymentMethodFor(invoice, lookups.paymentMethods);
  const competence = invoice.vencimento.slice(0, 7);
  const common = {
    type: 'saida',
    payment_method: paymentMethod,
    due_date: invoice.vencimento,
    competence,
    status: 'Em aberto',
    archived: false,
    received_at: nowIso,
    ...base
  };
  if (invoice.modo === 'total') {
    const amount = invoice.declaredTotal || round2(invoice.chargesTotal - invoice.creditsTotal);
    if (!(amount > 0)) throw badRequest('INVALID_AMOUNT', 'Total da fatura invalido.');
    const descricao = invoice.cartao ? `Fatura ${invoice.cartao}` : 'Fatura do cartão';
    const category = autoExpenseCategory(lookups.catalog, { descricao, categoria: '' });
    return [{ ...common, description: descricao, amount, occurred_date: invoice.vencimento, category_name: category.category_name, macro_category: category.macro_category }];
  }
  const history = buildCategoryHistory(lookups.records || []);
  return invoice.charges.map((item) => {
    const suffix = item.parcela && !/\(\d+\/\d+\)\s*$/.test(item.descricao) ? ` (${item.parcela.current}/${item.parcela.total})` : '';
    const description = `${item.descricao}${suffix}`.slice(0, MAX_TEXT);
    const category = categoryFor(item, lookups, history);
    item.category_name = category.category_name;
    return { ...common, description, amount: item.valor, occurred_date: item.data, category_name: category.category_name, macro_category: category.macro_category };
  });
}

const MATCH_DAYS = 3;

function dayNumber(iso) {
  return isDate(String(iso || '')) ? Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) : NaN;
}

function closeDates(a, b, days = MATCH_DAYS) {
  const diff = Math.abs(dayNumber(a) - dayNumber(b));
  return Number.isFinite(diff) && diff <= days;
}

function looksInstallment(record) {
  return record.is_installment === true || Number(record.total_installments) > 1 || /\(\d+\/\d+\)\s*$/.test(String(record.description || ''));
}

/**
 * Compras da fatura que o usuario ja lancou no app (ou pelo WhatsApp) enquanto gastava.
 * Casamento: mesmo valor (centavos) e
 *   - data da compra a ate 3 dias, ou
 *   - lancamento ja no vencimento desta fatura, ou
 *   - parcela (n/t) com parcela lancada na mesma competencia.
 * Cada lancamento existente casa com uma compra so. Devolve { matched: Set<indice>, totalRecord }.
 */
export function matchExistingRecords(invoice, existing = []) {
  const competence = invoice.vencimento.slice(0, 7);
  // Lancamentos de uma importacao anterior da mesma fatura (lida um pouco diferente) tambem contam:
  // sem isso, reenviar a fatura duplicaria tudo.
  const pool = existing.filter((record) => record && record.type === 'saida' && record.archived !== true
    && Number.isFinite(Number(record.amount)));
  const used = new Set();
  const matched = new Map();
  const cents = (value) => Math.round(Number(value) * 100);
  // Parcela futura lancada antes (por fatura anterior ou na tela Parcelamentos) so casa com parcela.
  const sameKind = (item, record) => Boolean(item.parcela) || !looksInstallment(record);
  const rules = [
    (item, record) => sameKind(item, record) && item.data !== invoice.vencimento && closeDates(item.data, record.occurred_date),
    (item, record) => sameKind(item, record) && record.due_date === invoice.vencimento,
    (item, record) => Boolean(item.parcela) && looksInstallment(record) && (record.competence === competence || String(record.due_date || '').slice(0, 7) === competence),
    (item, record) => sameKind(item, record) && item.data === invoice.vencimento && String(record.competence || '') === competence && closeDates(record.occurred_date, invoice.vencimento, 40)
  ];
  // Regra mais forte primeiro para todas as compras, depois as mais fracas.
  for (const rule of rules) {
    invoice.charges.forEach((item, index) => {
      if (matched.has(index)) return;
      const found = pool.find((record) => !used.has(record.id) && cents(record.amount) === cents(item.valor) && rule(item, record));
      if (found) {
        used.add(found.id);
        matched.set(index, found);
      }
    });
  }
  // A fatura inteira ja lancada como um valor so ("Fatura Nubank")?
  const total = invoice.declaredTotal || round2(invoice.chargesTotal - invoice.creditsTotal);
  const totalRecord = pool.find((record) => !used.has(record.id) && !String(record.id || '').startsWith('fatura_')
    && Math.abs(Number(record.amount) - total) <= Math.max(1, total * 0.01)
    && (String(record.due_date || '').slice(0, 7) === competence || record.competence === competence)) || null;
  return { matched, totalRecord };
}

function monthOf(record) {
  return String(record.competence || '').slice(0, 7) || String(record.due_date || '').slice(0, 7);
}

/**
 * Compras parceladas da fatura (parcela n/t com n < t): marca a parcela desta fatura como parte de
 * uma serie (aparece em Parcelamentos) e monta as parcelas seguintes, uma por mes depois deste
 * vencimento, ate a ultima. Parcela futura que ja existe no app (mesmo valor, parcela, mesmo mes:
 * lancada na tela Parcelamentos, a mao ou por uma fatura anterior) fica de fora.
 * records: os lancamentos montados por buildInvoiceRecords, na ordem de invoice.charges (muda os
 * das compras parceladas). Devolve { futures: [{ id, data }], skipped, purchases, total, lastDue }.
 */
export function planInstallments(invoice, records, { key, existing = [] } = {}) {
  const empty = { futures: [], skipped: 0, purchases: 0, total: 0, lastDue: '' };
  if (invoice.modo === 'total') return empty;
  const pool = existing.filter((record) => record && record.type === 'saida' && record.archived !== true
    && Number.isFinite(Number(record.amount)) && looksInstallment(record));
  const used = new Set();
  const futures = [];
  let skipped = 0;
  let purchases = 0;
  invoice.charges.forEach((item, index) => {
    const record = records[index];
    if (!record || item.tarifa || !item.parcela) return;
    const { current, total } = item.parcela;
    const parentId = `p_fatura_${key}_${index + 1}`;
    Object.assign(record, { is_installment: true, installment_no: current, total_installments: total, parent_id: parentId, purchase_name: item.descricao });
    if (current >= total) return;
    purchases += 1;
    for (let number = current + 1; number <= total; number += 1) {
      const dueDate = addMonthsClamped(invoice.vencimento, number - current);
      const month = dueDate.slice(0, 7);
      const tolerance = Math.max(0.05, item.valor * 0.005);
      const found = pool.find((other) => !used.has(other.id) && monthOf(other) === month
        && Math.abs(Number(other.amount) - item.valor) <= tolerance);
      if (found) {
        used.add(found.id);
        skipped += 1;
        continue;
      }
      futures.push({
        id: `fatura_${key}_${index + 1}_${number}`,
        data: {
          ...record,
          description: `${item.descricao} (${number}/${total})`.slice(0, MAX_TEXT),
          due_date: dueDate,
          competence: month,
          installment_no: number
        }
      });
    }
  });
  if (futures.length > MAX_FUTURE_INSTALLMENTS) throw badRequest('TOO_MANY_INSTALLMENTS', `A fatura geraria mais de ${MAX_FUTURE_INSTALLMENTS} parcelas futuras.`);
  return {
    futures,
    skipped,
    purchases,
    total: round2(futures.reduce((sum, entry) => sum + entry.data.amount, 0)),
    lastDue: futures.reduce((last, entry) => (entry.data.due_date > last ? entry.data.due_date : last), '')
  };
}

function formatMonth(iso) {
  const match = /^(\d{4})-(\d{2})/.exec(String(iso || ''));
  return match ? `${match[2]}/${match[1]}` : '';
}

function categoryLabel(name, es) {
  if (!name) return es ? 'Otros' : 'Outros';
  return es ? ES_CATEGORIES[name] || name : name;
}

function closeMoney(a, b, total) {
  return Math.abs(a - b) <= Math.max(1, (total || 0) * 0.01);
}

/**
 * Explica a diferenca entre o total da fatura e a soma dos gastos: principal de financiamentos
 * (Pix no credito, saque) soma; pagamentos antecipados dentro do periodo abatem. O pagamento da
 * fatura anterior se anula com o saldo anterior e fica de fora.
 */
export function reconcileInvoice(invoice) {
  const computed = round2(invoice.chargesTotal - invoice.creditsTotal);
  const declared = invoice.declaredTotal;
  const financed = round2((invoice.financings || []).reduce((sum, item) => sum + item.principal, 0));
  const payments = (invoice.paymentLines || []).map((item) => item.valor);
  const sum = (list) => round2(list.reduce((acc, value) => acc + value, 0));
  let advance = [];
  if (payments.length) {
    const prevIndex = invoice.previousInvoice ? payments.findIndex((value) => Math.abs(value - invoice.previousInvoice) <= 0.01) : -1;
    if (prevIndex >= 0) {
      advance = payments.filter((_, index) => index !== prevIndex);
    } else {
      // Sem o saldo anterior: tenta sem nenhum pagamento, sem o maior (o da fatura anterior) e com todos.
      const sorted = [...payments].sort((a, b) => b - a);
      const candidates = [[], sorted.slice(1), sorted];
      advance = candidates.find((list) => declared && closeMoney(declared, computed + financed - sum(list), declared)) || [];
    }
  }
  const advanceTotal = sum(advance);
  const expected = round2(computed + financed - advanceTotal);
  return {
    computed,
    financed,
    advanceTotal,
    expected,
    matches: !declared || closeMoney(declared, computed, declared),
    explained: Boolean(declared) && closeMoney(declared, expected, declared)
  };
}

/**
 * Resumo da fatura para o usuario confirmar (curto: ate ~1000 caracteres para caber nos botoes).
 * records: os lancamentos ja montados (com categoria resolvida).
 */
export function invoiceSummary(invoice, records, locale = 'pt-BR', { matched = new Map(), totalRecord = null, currency = '', installments: plan = null } = {}) {
  const es = String(locale || '').toLowerCase().startsWith('es');
  const t = (pt, esText) => (es ? esText : pt);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const due = formatDate(invoice.vencimento);
  const card = invoice.cartao;
  const total = invoice.declaredTotal || round2(invoice.chargesTotal - invoice.creditsTotal);
  const purchases = invoice.charges.filter((item) => !item.tarifa);
  const blocks = [];

  // Cabecalho: cartao, vencimento, total e quantidade de compras (sem contar juros/tarifas).
  blocks.push([
    `🧾 *${t('Fatura', 'Factura')}${card ? ` ${card}` : ''}* · ${t('vence em', 'vence el')} ${due}`,
    `Total: *${formatMoney(total)}* · ${plural(purchases.length, 'compra', 'compras')}`
  ]);

  // Categorias calculadas pelos itens (mesmo no modo total, para a analise).
  const byCategory = new Map();
  invoice.charges.forEach((item) => {
    const label = categoryLabel(item.category_name || item.categoria, es);
    byCategory.set(label, round2((byCategory.get(label) || 0) + item.valor));
  });
  const categories = [...byCategory.entries()].sort((a, b) => b[1] - a[1]);
  const categoryLines = categories.slice(0, SUMMARY_CATEGORIES).map(([name, value]) => `• ${name}: ${formatMoney(value)}`);
  if (categories.length > SUMMARY_CATEGORIES) {
    const rest = round2(categories.slice(SUMMARY_CATEGORIES).reduce((sum, [, value]) => sum + value, 0));
    categoryLines.push(`• ${t('Outras', 'Otras')}: ${formatMoney(rest)}`);
  }
  blocks.push([`*${t('Por categoria', 'Por categoría')}*`, ...categoryLines]);

  const largest = [...purchases].sort((a, b) => b.valor - a.valor).slice(0, SUMMARY_LARGEST).map((item) => {
    const part = item.parcela ? ` (${t('parcela', 'cuota')} ${item.parcela.current}/${item.parcela.total})` : '';
    return `• ${item.descricao.slice(0, 24)}: ${formatMoney(item.valor)}${part}`;
  });
  if (largest.length) blocks.push([`*${t('Maiores', 'Mayores')}*`, ...largest]);

  // Outros lancamentos: parcelas, juros/tarifas, Pix no credito, creditos.
  const extra = [];
  const installments = purchases.filter((item) => item.parcela);
  if (installments.length) {
    const sum = round2(installments.reduce((acc, item) => acc + item.valor, 0));
    extra.push(`• ${t('Parcelas', 'Cuotas')}: ${plural(installments.length, t('compra parcelada', 'compra a plazos'), t('compras parceladas', 'compras a plazos'))}, ${formatMoney(sum)}`);
  }
  const fees = invoice.charges.filter((item) => item.tarifa && !item.financiamento);
  if (fees.length) {
    const sum = round2(fees.reduce((acc, item) => acc + item.valor, 0));
    extra.push(`• ${t('Juros/tarifas', 'Intereses/comisiones')}: ${formatMoney(sum)}`);
  }
  (invoice.financings || []).forEach((item) => {
    const name = item.descricao.slice(0, 30);
    extra.push(item.encargos
      ? t(`• ${name} ${formatMoney(item.valor)}: lanço só juros/IOF (${formatMoney(item.encargos)}); ${formatMoney(item.principal)} é dinheiro movido, não gasto`,
        `• ${name} ${formatMoney(item.valor)}: apunto solo intereses/impuestos (${formatMoney(item.encargos)}); ${formatMoney(item.principal)} es dinero movido, no un gasto`)
      : t(`• ${name} ${formatMoney(item.valor)}: não lanço (dinheiro movido)`, `• ${name} ${formatMoney(item.valor)}: no lo apunto (dinero movido)`));
  });
  if (invoice.credits.length) {
    extra.push(`• ${t('Créditos/estornos (não lançados)', 'Créditos/devoluciones (no se apuntan)')}: ${formatMoney(invoice.creditsTotal)}`);
  }
  if (extra.length) blocks.push([`*${t('Outros lançamentos', 'Otros cargos')}*`, ...extra]);

  // Conferencia do total e avisos.
  const notes = [];
  const check = reconcileInvoice(invoice);
  if (!check.matches) {
    if (check.explained) {
      const parts = [`${t('gastos', 'gastos')} ${formatMoney(check.computed)}`];
      if (check.financed) parts.push(`+ ${formatMoney(check.financed)} ${t('movido', 'movido')}`);
      if (check.advanceTotal) parts.push(`− ${formatMoney(check.advanceTotal)} ${t('pagos antes', 'pagado antes')}`);
      notes.push(`✅ ${t('Total conferido', 'Total comprobado')}: ${parts.join(' ')} = ${formatMoney(invoice.declaredTotal)}`);
    } else {
      const diff = formatMoney(Math.abs(round2(invoice.declaredTotal - check.expected)));
      notes.push(t(`⚠️ A soma lida (${formatMoney(check.computed)}) não bate com o total (diferença ${diff}). Pode ter faltado alguma linha; confira antes de confirmar.`,
        `⚠️ La suma leída (${formatMoney(check.computed)}) no cuadra con el total (diferencia ${diff}). Puede faltar alguna línea; revisa antes de confirmar.`));
    }
  }
  if (invoice.moeda && currency && invoice.moeda !== String(currency).toUpperCase()) {
    const acct = String(currency).toUpperCase();
    notes.push(t(`⚠️ Fatura em ${invoice.moeda} e conta em ${acct}: os valores entram sem conversão.`,
      `⚠️ Factura en ${invoice.moeda} y cuenta en ${acct}: los importes se apuntan sin convertir.`));
  }
  if (invoice.modo !== 'total' && matched.size) {
    const skipped = [...matched.keys()].map((index) => invoice.charges[index]);
    const sum = round2(skipped.reduce((acc, item) => acc + item.valor, 0));
    notes.push(t(`🔁 Já lançadas no app (não vou duplicar): ${plural(skipped.length, 'compra', 'compras')}, ${formatMoney(sum)}`,
      `🔁 Ya apuntadas en la app (no se duplican): ${plural(skipped.length, 'compra', 'compras')}, ${formatMoney(sum)}`));
  }
  const futures = plan?.futures || [];
  if (futures.length) {
    notes.push(t(`📅 Parcelas futuras: ${plural(futures.length, 'parcela', 'parcelas')} de ${plural(plan.purchases, 'compra parcelada', 'compras parceladas')}, ${formatMoney(plan.total)}, até ${formatMonth(plan.lastDue)}`,
      `📅 Cuotas futuras: ${plural(futures.length, 'cuota', 'cuotas')} de ${plural(plan.purchases, 'compra a plazos', 'compras a plazos')}, ${formatMoney(plan.total)}, hasta ${formatMonth(plan.lastDue)}`));
  }
  if (plan?.skipped) {
    notes.push(t(`🔁 ${plural(plan.skipped, 'parcela futura já estava', 'parcelas futuras já estavam')} no app (não vou duplicar)`,
      `🔁 ${plural(plan.skipped, 'cuota futura ya estaba', 'cuotas futuras ya estaban')} en la app (no se duplican)`));
  }
  if (totalRecord) {
    const what = String(totalRecord.description || '').slice(0, 30);
    notes.push(t(`⚠️ Já existe "${what}" de ${formatMoney(Number(totalRecord.amount))}, parecido com o total desta fatura; se lançar as compras, vai contar duas vezes.`,
      `⚠️ Ya existe "${what}" de ${formatMoney(Number(totalRecord.amount))}, parecido al total de esta factura; si apuntas las compras, contará dos veces.`));
  }
  if (notes.length) blocks.push(notes);

  // Pergunta final (o n8n transforma "(sim/não)" em botoes).
  const futureText = futures.length
    ? t(` e *${plural(futures.length, 'parcela futura', 'parcelas futuras')}* (${formatMoney(plan.total)}, até ${formatMonth(plan.lastDue)})`,
      ` y *${plural(futures.length, 'cuota futura', 'cuotas futuras')}* (${formatMoney(plan.total)}, hasta ${formatMonth(plan.lastDue)})`)
    : '';
  if (!records.length && futures.length) {
    blocks.push([t(`As compras desta fatura já estavam no app. Lanço só as *${plural(futures.length, 'parcela futura', 'parcelas futuras')}* (${formatMoney(plan.total)}, até ${formatMonth(plan.lastDue)})? Confirma? (sim/não)`,
      `Las compras de esta factura ya estaban en la app. ¿Apunto solo las *${plural(futures.length, 'cuota futura', 'cuotas futuras')}* (${formatMoney(plan.total)}, hasta ${formatMonth(plan.lastDue)})? ¿Confirmas? (sí/no)`)]);
  } else if (!records.length) {
    blocks.push([t('Todas as compras já estavam no app: não há nada novo para lançar.', 'Todas las compras ya estaban en la app: no hay nada nuevo que apuntar.')]);
  } else if (invoice.modo === 'total') {
    blocks.push([t(`Lanço um único gasto de ${formatMoney(records[0].amount)} com vencimento ${due}? Confirma? (sim/não)`,
      `¿Apunto un solo gasto de ${formatMoney(records[0].amount)} con vencimiento ${due}? ¿Confirmas? (sí/no)`)]);
  } else {
    const n = records.length;
    const sum = formatMoney(round2(records.reduce((acc, record) => acc + Number(record.amount || 0), 0)));
    const novos = matched.size ? t(n === 1 ? ' novo' : ' novos', n === 1 ? ' nuevo' : ' nuevos') : '';
    blocks.push([t(`Lanço *${plural(n, 'lançamento', 'lançamentos')}${novos}* (${sum}) no cartão${futureText}? Confirma? (sim/não)`,
      `¿Apunto *${plural(n, 'movimiento', 'movimientos')}${novos}* (${sum}) en la tarjeta${futureText}? ¿Confirmas? (sí/no)`)]);
  }
  return blocks.map((block) => block.join('\n')).join('\n\n');
}

/** Frase final depois do "sim". */
export function invoiceConfirmation(meta, locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  const due = formatDate(meta.vencimento);
  const card = meta.cartao ? ` ${meta.cartao}` : '';
  if (meta.modo === 'total') {
    return es
      ? `✅ Apuntado: factura${card} de ${formatMoney(meta.valor)}, vence el ${due}.`
      : `✅ Anotado: fatura${card} de ${formatMoney(meta.valor)}, vence em ${due}.`;
  }
  const n = meta.quantidade;
  const future = meta.futuras?.quantidade
    ? (es ? `\n📅 ${meta.futuras.quantidade} ${meta.futuras.quantidade === 1 ? 'cuota futura apuntada' : 'cuotas futuras apuntadas'} hasta ${formatMonth(meta.futuras.ate)} (${formatMoney(meta.futuras.valor)}).`
      : `\n📅 ${meta.futuras.quantidade} ${meta.futuras.quantidade === 1 ? 'parcela futura lançada' : 'parcelas futuras lançadas'} até ${formatMonth(meta.futuras.ate)} (${formatMoney(meta.futuras.valor)}).`)
    : '';
  const skipped = meta.ja_lancadas
    ? (es ? `\n🔁 ${meta.ja_lancadas} ya ${meta.ja_lancadas === 1 ? 'estaba' : 'estaban'} en la app y no se ${meta.ja_lancadas === 1 ? 'duplicó' : 'duplicaron'}.` : `\n🔁 ${meta.ja_lancadas} já ${meta.ja_lancadas === 1 ? 'estava' : 'estavam'} no app e não ${meta.ja_lancadas === 1 ? 'foi duplicada' : 'foram duplicadas'}.`)
    : '';
  return es
    ? `✅ Listo: ${n} ${n === 1 ? 'movimiento apuntado' : 'movimientos apuntados'} de la factura${card} (${formatMoney(meta.valor)}), vence el ${due}.${future}${skipped}\nPuedes verlo todo en la app.`
    : `✅ Pronto: ${n} ${n === 1 ? 'lançamento' : 'lançamentos'} da fatura${card} (${formatMoney(meta.valor)}), vencimento ${due}.${future}${skipped}\nDá para ver tudo no app.`;
}

export function invoiceAlreadyImported(locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  return new ApiError(409, 'INVOICE_ALREADY_IMPORTED', es
    ? 'Esta factura ya fue apuntada antes; no la duplico.'
    : 'Esta fatura já foi lançada antes; não vou duplicar.');
}

/**
 * Ultima importacao de fatura ainda ativa: lancamentos com id fatura_<chave>_<n> da chave
 * criada por ultimo. Devolve null se nao houver nenhuma.
 */
export function lastInvoiceImport(records = []) {
  const groups = new Map();
  records.forEach((record) => {
    const match = /^fatura_([0-9a-f]+)_(?:\d+(?:_\d+)?|t)$/.exec(String(record?.id || ''));
    if (!match || record.archived === true) return;
    const group = groups.get(match[1]) || { key: match[1], records: [], created_at: '' };
    group.records.push(record);
    const created = String(record.created_at || record.processed_at || '');
    if (created > group.created_at) group.created_at = created;
    groups.set(match[1], group);
  });
  const latest = [...groups.values()].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!latest) return null;
  const first = latest.records[0];
  return {
    key: latest.key,
    ids: latest.records.map((record) => record.id).sort(),
    quantidade: latest.records.length,
    valor: round2(latest.records.reduce((sum, record) => sum + Number(record.amount || 0), 0)),
    cartao: sanitizeText(first.payment_method).slice(0, 40),
    // A fatura e o vencimento mais cedo do grupo (as parcelas futuras vem depois).
    vencimento: latest.records.map((record) => String(record.due_date || '')).filter(Boolean).sort()[0] || String(first.due_date || ''),
    created_at: latest.created_at
  };
}

export function undoInvoiceSummary(meta, locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  const due = isDate(meta.vencimento) ? formatDate(meta.vencimento) : '';
  const n = meta.quantidade;
  const lines = [es ? '↩️ *Deshacer la última importación de factura*' : '↩️ *Desfazer a última importação de fatura*'];
  if (meta.cartao) lines.push(`• ${meta.cartao}`);
  if (due) lines.push(es ? `• Vence el ${due}` : `• Vencimento ${due}`);
  lines.push(es ? `• ${n} ${n === 1 ? 'movimiento' : 'movimientos'}, ${formatMoney(meta.valor)}` : `• ${n} ${n === 1 ? 'lançamento' : 'lançamentos'}, ${formatMoney(meta.valor)}`);
  lines.push('');
  lines.push(es
    ? 'Se archivan y dejan de contar en la app (se pueden restaurar). ¿Confirmas? (sí/no)'
    : 'Eles serão arquivados e deixam de contar no app (dá para restaurar). Confirma? (sim/não)');
  return lines.join('\n');
}

export function undoInvoiceConfirmation(meta, locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  const n = meta.quantidade;
  return es
    ? `✅ Hecho: importación deshecha (${n} ${n === 1 ? 'movimiento archivado' : 'movimientos archivados'}, ${formatMoney(meta.valor)}).\nSi quieres, envía la factura otra vez.`
    : `✅ Feito: importação desfeita (${n} ${n === 1 ? 'lançamento arquivado' : 'lançamentos arquivados'}, ${formatMoney(meta.valor)}).\nSe quiser, mande a fatura de novo.`;
}

export function nothingToUndo(locale = 'pt-BR') {
  const es = String(locale || '').toLowerCase().startsWith('es');
  return es ? 'No encontré ninguna factura importada para deshacer.' : 'Não encontrei nenhuma fatura importada para desfazer.';
}
