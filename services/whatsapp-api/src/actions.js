import { createHash, randomUUID } from 'node:crypto';
import { validateFinanceRecord, FINANCE_RECORD_SCHEMA_VERSION } from '../../../src/domain/records/index.js';
import { summarizeFinanceRecord } from '../../../src/domain/audit/financeRecordAudit.js';
import { ApiError, badRequest } from './errors.js';
import { DEFAULT_TIME_ZONE, isCompetence, isDate, todayIn } from './dates.js';
import { formatMoney, parseAmount } from './money.js';
import { actionConfirmation, actionQuestion, batchPayConfirmation, batchPayQuestion, installmentConfirmation, nothingToPay, registrationConfirmation } from './confirmationText.js';
import { addMonthsClamped, createInstallmentSeries } from '../../../src/domain/installmentSeries.js';
import { toPublicRecord } from './queries.js';
import { shiftCompetence } from '../../../src/core/recordsHistoryWindow.js';
import { buildInvoiceRecords, invoiceAlreadyImported, invoiceConfirmation, invoiceKey, invoiceKeyGeneration, invoiceSummary, lastInvoiceImport, matchExistingRecords, normalizeInvoice, planInstallments, nothingToUndo, undoInvoiceConfirmation, undoInvoiceSummary } from './invoiceImport.js';
import { assertPayslipComplete, buildPayslipPlan, lastPayslipImport, normalizePayslip, nothingToUndoPayslip, payslipAlreadyImported, payslipConfirmation, payslipKey, payslipKeyGeneration, payslipSummary, resolvePayslipPerson, undoPayslipConfirmation, undoPayslipSummary } from './payslipImport.js';
import { autoExpenseCategory, autoPaymentMethod, buildPaymentMethods, buildReferenceCatalog, canonicalPaymentMethod, resolveExpenseCategory } from './references.js';

export const PENDING_ACTION_TTL_MS = 10 * 60 * 1000;
// Uma confirmacao parada em processing por mais que isso (queda do processo) pode ser retomada.
export const STALE_PROCESSING_MS = 2 * 60 * 1000;
export const ACTIONS = Object.freeze(['registrar_despesa', 'registrar_receita', 'marcar_pago', 'editar', 'excluir', 'importar_fatura', 'desfazer_fatura', 'importar_holerite', 'desfazer_holerite']);
const SOURCE_CHANNEL = 'future_integration';
const CREATED_BY_ID = 'whatsapp-api';
const MAX_TEXT = 140;
export const MAX_INSTALLMENTS = 120;
/** Pagamento em lote: no maximo esta quantidade de lancamentos num unico "sim". */
export const MAX_BATCH_PAY = 50;

function cleanText(value, field) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (text.length > MAX_TEXT) throw badRequest('TEXT_TOO_LONG', `Campo ${field} excede ${MAX_TEXT} caracteres.`);
  return text;
}

function requireAmount(value, field = 'valor') {
  const amount = parseAmount(value);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('INVALID_AMOUNT', `Campo ${field} deve ser um valor positivo (ex.: 150,90).`);
  if (amount > 10_000_000) throw badRequest('INVALID_AMOUNT', `Campo ${field} acima do limite permitido.`);
  return amount;
}

function optionalDate(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isDate(value)) throw badRequest('INVALID_DATE', `Campo ${field} deve usar YYYY-MM-DD.`);
  return String(value);
}

function optionalCompetence(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isCompetence(value)) throw badRequest('INVALID_COMPETENCE', 'Competencia deve usar YYYY-MM.');
  return String(value);
}

function stripUndefined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function assertValidRecord(record) {
  const result = validateFinanceRecord(record);
  if (!result.isValid) {
    throw new ApiError(422, 'FINANCE_RECORD_CONTRACT_INVALID', 'Lancamento nao respeita o contrato de dados.',
      result.errors.map((issue) => ({ campo: issue.field, codigo: issue.code })));
  }
}

export function compactRegistration(result) {
  return {
    status: result.status === 'ja_executado' ? 'ja_executado' : 'registrado',
    ...(result.replay ? { replay: true } : {}),
    lancamento_id: result.lancamento?.id || '',
    resposta_usuario: result.resposta_usuario,
    instrucao: 'Ja foi registrado. Responda ao usuario somente com o texto de resposta_usuario, sem acrescentar nada.'
  };
}

function describe(record) {
  const publicRecord = toPublicRecord(record);
  const parts = [
    publicRecord.tipo === 'receita' ? 'Receita' : 'Despesa',
    publicRecord.descricao ? `"${publicRecord.descricao}"` : '',
    publicRecord.valor_formatado,
    publicRecord.categoria ? `categoria ${publicRecord.categoria}${publicRecord.macro_categoria ? ` (${publicRecord.macro_categoria})` : ''}` : '',
    publicRecord.forma_pagamento ? `pagamento ${publicRecord.forma_pagamento}` : '',
    publicRecord.vencimento ? `vencimento ${publicRecord.vencimento}` : '',
    publicRecord.competencia ? `competencia ${publicRecord.competencia}` : '',
    publicRecord.status ? `status ${publicRecord.status}` : ''
  ];
  return parts.filter(Boolean).join(', ');
}

function buildNewRecord(action, dados, today, nowIso, lookups = null) {
  const type = action === 'registrar_receita' ? 'entrada' : 'saida';
  const descricao = cleanText(dados.descricao, 'descricao');
  if (!descricao) throw badRequest('DESCRIPTION_REQUIRED', 'Informe a descricao do lancamento.');
  const amount = requireAmount(dados.valor);
  const occurredDate = optionalDate(dados.data, 'data') || today;
  const dueDate = optionalDate(dados.vencimento, 'vencimento');
  const competence = optionalCompetence(dados.competencia) || (dueDate || occurredDate).slice(0, 7);

  let status = dados.status ? String(dados.status) : (type === 'saida' ? 'Em aberto' : 'Pago');
  if (type === 'entrada' && /^recebid/i.test(status)) status = 'Pago';
  const allowed = type === 'saida' ? ['Em aberto', 'Pago'] : ['Pago', 'Pendente'];
  if (!allowed.includes(status)) throw badRequest('INVALID_STATUS', `Status permitido: ${allowed.join(' ou ')}.`);

  let categoryName = cleanText(dados.categoria, 'categoria') || undefined;
  let macroCategory = cleanText(dados.macro_categoria, 'macro_categoria') || undefined;
  let paymentMethod = type === 'saida' ? (cleanText(dados.forma_pagamento, 'forma_pagamento') || undefined) : undefined;
  if (type === 'saida' && lookups) {
    // Cadastro automatico: categoria, macro e pagamento deduzidos, sem perguntas ao usuario.
    ({ category_name: categoryName, macro_category: macroCategory } = autoExpenseCategory(lookups.catalog, { descricao, categoria: categoryName, macro: macroCategory }));
    paymentMethod = autoPaymentMethod(lookups.paymentMethods, { descricao, forma_pagamento: paymentMethod });
  }

  const record = stripUndefined({
    type,
    description: descricao,
    amount,
    liquido: type === 'entrada' ? amount : undefined,
    category_name: categoryName,
    macro_category: macroCategory,
    person: cleanText(dados.pessoa, 'pessoa') || undefined,
    payment_method: paymentMethod,
    occurred_date: occurredDate,
    due_date: dueDate,
    competence,
    status,
    paid_at: type === 'saida' && status === 'Pago' ? today : undefined,
    archived: false,
    source_mode: 'manual',
    schema_version: FINANCE_RECORD_SCHEMA_VERSION,
    source_channel: SOURCE_CHANNEL,
    created_by_type: 'integration',
    created_by_id: CREATED_BY_ID,
    received_at: nowIso
  });
  assertValidRecord(record);
  return record;
}

function parseInstallmentCount(value) {
  const match = /^\s*(\d{1,4})\s*x?\s*$/i.exec(String(value ?? ''));
  const count = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(count) || count < 2 || count > MAX_INSTALLMENTS) {
    throw badRequest('INVALID_INSTALLMENTS', `parcelas deve ser um numero inteiro entre 2 e ${MAX_INSTALLMENTS}.`);
  }
  return count;
}

// Primeiro vencimento: data exata, ou o proximo "dia X" a partir de hoje, ou um mes depois da compra.
function firstInstallmentDueDate(dados, today) {
  const exact = optionalDate(dados.vencimento, 'vencimento');
  if (exact) return exact;
  if (dados.dia_vencimento !== undefined && dados.dia_vencimento !== null && dados.dia_vencimento !== '') {
    const day = Number(String(dados.dia_vencimento).trim());
    if (!Number.isInteger(day) || day < 1 || day > 31) throw badRequest('INVALID_DUE_DAY', 'dia_vencimento deve ser um dia entre 1 e 31.');
    const [year, month, todayDay] = today.split('-').map(Number);
    const base = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    // Dia ainda por vir neste mes -> este mes; senao, mes que vem (ajustado ao ultimo dia do mes).
    if (day > todayDay && day <= lastDay) return `${base.slice(0, 8)}${String(day).padStart(2, '0')}`;
    const next = addMonthsClamped(base, 1);
    const nextLast = new Date(Date.UTC(Number(next.slice(0, 4)), Number(next.slice(5, 7)), 0)).getUTCDate();
    return `${next.slice(0, 8)}${String(Math.min(day, nextLast)).padStart(2, '0')}`;
  }
  return addMonthsClamped(today, 1);
}

// Compra parcelada: N lancamentos no mesmo formato da tela Parcelamentos do Dashboard.
function buildInstallmentRecords(dados, today, nowIso, lookups, seriesId) {
  const descricao = cleanText(dados.descricao, 'descricao');
  if (!descricao) throw badRequest('DESCRIPTION_REQUIRED', 'Informe a descricao da compra.');
  const count = parseInstallmentCount(dados.parcelas);
  const hasPart = dados.valor_parcela !== undefined && dados.valor_parcela !== null && dados.valor_parcela !== '';
  const hasTotal = dados.valor_total !== undefined && dados.valor_total !== null && dados.valor_total !== '';
  if (hasPart === hasTotal) {
    throw badRequest('INSTALLMENT_AMOUNT_REQUIRED', 'Compra parcelada: informe valor_parcela (valor de cada parcela) OU valor_total (valor da compra inteira), nunca os dois nem so valor.');
  }
  const totalAmount = hasPart
    ? Math.round(requireAmount(dados.valor_parcela, 'valor_parcela') * 100) * count / 100
    : requireAmount(dados.valor_total, 'valor_total');
  const firstDueDate = firstInstallmentDueDate(dados, today);

  let categoryName = cleanText(dados.categoria, 'categoria') || undefined;
  let macroCategory = cleanText(dados.macro_categoria, 'macro_categoria') || undefined;
  let paymentMethod = cleanText(dados.forma_pagamento, 'forma_pagamento') || undefined;
  if (lookups) {
    ({ category_name: categoryName, macro_category: macroCategory } = autoExpenseCategory(lookups.catalog, { descricao, categoria: categoryName, macro: macroCategory }));
    paymentMethod = autoPaymentMethod(lookups.paymentMethods, { descricao, forma_pagamento: paymentMethod });
  }

  const series = createInstallmentSeries({
    description: descricao,
    purchase_name: descricao,
    totalAmount,
    totalInstallments: count,
    firstDueDate,
    occurred_date: optionalDate(dados.data, 'data') || today,
    category_name: categoryName || '',
    macro_category: macroCategory || '',
    payment_method: paymentMethod || '',
    person: cleanText(dados.pessoa, 'pessoa') || '',
    initialStatus: 'Em aberto',
    parentId: seriesId,
    source_channel: SOURCE_CHANNEL,
    created_by_type: 'integration',
    created_by_id: CREATED_BY_ID,
    received_at: nowIso
  }, { now: new Date(nowIso) });
  if (!series.isValid) {
    throw new ApiError(422, 'INSTALLMENT_SERIES_INVALID', 'Parcelamento invalido.',
      series.errors.map((issue) => ({ campo: issue.field, codigo: issue.code })));
  }
  const installments = series.installments.map((record) => {
    const clean = stripUndefined(record);
    assertValidRecord(clean);
    return clean;
  });
  return { installments, totalAmount, count, firstDueDate };
}

const EDITABLE_FIELDS = Object.freeze({
  descricao: 'description',
  valor: 'amount',
  categoria: 'category_name',
  macro_categoria: 'macro_category',
  vencimento: 'due_date',
  data: 'occurred_date',
  competencia: 'competence',
  status: 'status',
  forma_pagamento: 'payment_method',
  pessoa: 'person'
});

function buildEditPatch(record, alteracoes, today, lookups = null) {
  if (!alteracoes || typeof alteracoes !== 'object' || Array.isArray(alteracoes)) {
    throw badRequest('CHANGES_REQUIRED', 'Informe as alteracoes em dados.alteracoes.');
  }
  const unknown = Object.keys(alteracoes).filter((key) => !(key in EDITABLE_FIELDS));
  if (unknown.length) throw badRequest('FIELD_NOT_EDITABLE', `Campos nao editaveis: ${unknown.join(', ')}.`);
  const patch = {};
  Object.entries(alteracoes).forEach(([key, value]) => {
    const field = EDITABLE_FIELDS[key];
    if (key === 'valor') {
      patch.amount = requireAmount(value);
      if (record.type === 'entrada') patch.liquido = patch.amount;
    } else if (key === 'vencimento' || key === 'data') {
      patch[field] = optionalDate(value, key);
    } else if (key === 'competencia') {
      patch[field] = optionalCompetence(value);
    } else {
      patch[field] = cleanText(value, key);
    }
  });
  if (record.type === 'saida' && lookups && (patch.category_name !== undefined || patch.macro_category !== undefined)) {
    const resolved = resolveExpenseCategory(lookups.catalog, patch.category_name ?? record.category_name, patch.macro_category);
    patch.category_name = resolved.category_name;
    patch.macro_category = resolved.macro_category;
  }
  if (record.type === 'saida' && lookups && patch.payment_method) {
    patch.payment_method = canonicalPaymentMethod(lookups.paymentMethods, patch.payment_method);
  }
  if (patch.status === 'Pago' && record.type === 'saida' && record.status !== 'Pago') patch.paid_at = today;
  if (patch.status && patch.status !== 'Pago' && record.type === 'saida' && record.paid_at) patch.paid_at = '';
  const cleaned = stripUndefined(patch);
  if (!Object.keys(cleaned).length) throw badRequest('CHANGES_REQUIRED', 'Nenhuma alteracao valida informada.');
  return cleaned;
}

function isBatchPay(dados = {}) {
  return Array.isArray(dados.lancamento_ids) || (dados.vencimento !== undefined && dados.vencimento !== null && dados.vencimento !== '' && !dados.lancamento_id);
}

async function loadEditableRecord(store, uid, recordId) {
  const id = String(recordId || '').trim();
  if (!id || id.length > 128 || id.includes('/')) throw badRequest('RECORD_ID_REQUIRED', 'Informe lancamento_id valido.');
  const record = await store.getRecord(uid, id);
  if (!record || record.archived === true || !['saida', 'entrada'].includes(record.type)) {
    throw new ApiError(404, 'RECORD_NOT_FOUND', 'Lancamento nao encontrado.');
  }
  return record;
}

export function createActionService({ store, now = () => new Date(), newId = () => randomUUID() }) {
  async function audit(uid, { pending, operation, recordId, before, after, resultStatus, resultCode, correlationId }) {
    try {
      await store.writeAudit(uid, {
        event_id: newId(),
        event_type: `whatsapp.${pending.acao}`,
        event_version: 1,
        occurred_at: now().toISOString(),
        actor_uid: uid,
        actor_type: 'integration',
        owner_uid: uid,
        source_channel: SOURCE_CHANNEL,
        operation,
        entity_type: 'finance_record',
        ...(recordId ? { entity_id: recordId } : {}),
        correlation_id: correlationId,
        idempotency_key_hash: fingerprint(`whatsapp:${pending.id}`).slice(0, 32),
        command_name: `whatsapp.${pending.acao}`,
        result_status: resultStatus,
        result_code: resultCode,
        before: before ? summarizeFinanceRecord(before) : null,
        after: after ? summarizeFinanceRecord(after) : null,
        schema_version: 1,
        source: CREATED_BY_ID
      });
    } catch {
      // Auditoria nao pode derrubar a operacao ja concluida; a falha aparece no log do servidor.
      console.warn(JSON.stringify({ level: 'warn', event: 'audit_write_failed', action: pending.acao }));
    }
  }

  async function loadLookups(uid) {
    // Formas de pagamento usadas nos ultimos 12 meses bastam; nao precisa do historico inteiro.
    const from = shiftCompetence(now().toISOString().slice(0, 7), -11);
    const [references, records] = await Promise.all([store.listReferenceRecords(uid), store.listFinanceRecords(uid, { from })]);
    return { catalog: buildReferenceCatalog(references), paymentMethods: buildPaymentMethods(records), records };
  }

  // Lote de pagamento: ids explicitos ou todos os lancamentos em aberto de um vencimento.
  async function loadPayBatch(uid, dados) {
    let records;
    if (Array.isArray(dados.lancamento_ids)) {
      const ids = [...new Set(dados.lancamento_ids.map((id) => String(id || '').trim()).filter(Boolean))];
      if (!ids.length) throw badRequest('RECORD_ID_REQUIRED', 'Informe lancamento_ids com pelo menos um id.');
      if (ids.length > MAX_BATCH_PAY) throw badRequest('BATCH_TOO_LARGE', `No maximo ${MAX_BATCH_PAY} lancamentos por vez.`);
      records = [];
      for (const id of ids) records.push(await loadEditableRecord(store, uid, id));
    } else {
      const due = optionalDate(dados.vencimento, 'vencimento');
      const all = await store.listFinanceRecords(uid, { from: due.slice(0, 7) });
      records = all
        .filter((record) => record.archived !== true && ['saida', 'entrada'].includes(record.type))
        .filter((record) => (record.due_date || record.occurred_date || '') === due)
        .sort((a, b) => String(a.description || '').localeCompare(String(b.description || '')));
      if (records.length > MAX_BATCH_PAY) throw badRequest('BATCH_TOO_LARGE', `Ha ${records.length} lancamentos nesse vencimento; o limite por vez e ${MAX_BATCH_PAY}.`);
    }
    const payable = records.filter((record) => record.status !== 'Pago' && record.status !== 'Cancelado');
    const skipped = records.filter((record) => record.status === 'Pago');
    return { payable, skipped };
  }

  // timeZone: fuso do usuario; define a data de "hoje" do lancamento e do pagamento.
  async function prepare(uid, body = {}, prefs = {}) {
    const timeZone = prefs.timeZone || prefs.time_zone || DEFAULT_TIME_ZONE;
    const acao = String(body.acao || '');
    if (!ACTIONS.includes(acao)) throw badRequest('INVALID_ACTION', `Acao deve ser uma de: ${ACTIONS.join(', ')}.`);
    const dados = body.dados && typeof body.dados === 'object' ? body.dados : {};
    const current = now();
    const today = todayIn(current, timeZone);
    const nowIso = current.toISOString();
    const pending = {
      id: newId(),
      owner_uid: uid,
      acao,
      status: 'pending',
      created_at: nowIso,
      expires_at: new Date(current.getTime() + PENDING_ACTION_TTL_MS).toISOString(),
      correlation_id: String(body.correlation_id || newId())
    };

    let resumo;
    const isInstallmentPurchase = acao === 'registrar_despesa' && dados.parcelas !== undefined && dados.parcelas !== null && dados.parcelas !== '';
    if (acao === 'registrar_receita' && dados.parcelas !== undefined && dados.parcelas !== null && dados.parcelas !== '') {
      throw badRequest('INSTALLMENTS_ONLY_FOR_EXPENSES', 'Parcelamento so vale para despesas.');
    }
    if (acao === 'desfazer_holerite') {
      const { records: existing } = await loadLookups(uid);
      const last = lastPayslipImport(existing);
      if (!last) {
        const texto = nothingToUndoPayslip(prefs.locale);
        return { status: 'nada_a_desfazer', acao, resumo: texto, resposta_usuario: texto };
      }
      pending.undo = last;
      resumo = undoPayslipSummary(last, prefs.locale);
    } else if (acao === 'importar_holerite') {
      // Holerite lido pelo n8n: confere com o calculo do app e lanca so o que falta, apos o "sim".
      const payslip = normalizePayslip(dados);
      assertPayslipComplete(payslip, prefs.locale);
      const [lookups, payrollRecords] = await Promise.all([loadLookups(uid), store.listPayrollRecords(uid, payslip.competencia)]);
      const person = resolvePayslipPerson(payslip, payrollRecords, prefs.locale);
      const plan = buildPayslipPlan(payslip, {
        person,
        payrollRecords,
        records: lookups.records,
        nowIso,
        base: { source_mode: 'manual', schema_version: FINANCE_RECORD_SCHEMA_VERSION, source_channel: SOURCE_CHANNEL, created_by_type: 'integration', created_by_id: CREATED_BY_ID }
      });
      const records = plan.items.map((item) => {
        const clean = stripUndefined(item.record);
        assertValidRecord(clean);
        return clean;
      });
      resumo = payslipSummary(payslip, plan, prefs.locale);
      const conferencia = plan.checks;
      if (!records.length) {
        return { status: 'nada_a_lancar', acao, resumo, resposta_usuario: resumo, itens: 0, conferencia };
      }
      // Mesmo holerite de novo: nao duplica. Depois de "desfazer", entra com outra chave.
      const baseKey = payslipKey(uid, payslip, person);
      const prefixOf = (candidate) => `holerite_${candidate}_`;
      let key = baseKey;
      for (let generation = 1; ; generation += 1) {
        const found = lookups.records.filter((record) => String(record.id || '').startsWith(prefixOf(key)));
        const first = found.length ? null : await store.getRecord(uid, `${prefixOf(key)}1`);
        const existing = first ? [first] : found;
        if (!existing.length) break;
        if (existing.some((record) => record.archived !== true) || generation > 20) throw payslipAlreadyImported(prefs.locale);
        key = payslipKeyGeneration(baseKey, generation);
      }
      pending.records = records;
      pending.record_ids = records.map((_, index) => `${prefixOf(key)}${index + 1}`);
      pending.holerite = {
        pessoa: person,
        referencia: payslip.referencia,
        competencia: payslip.competencia,
        quantidade: records.length,
        conferencia
      };
    } else if (acao === 'desfazer_fatura') {
      // Arquiva os lancamentos da ultima importacao de fatura (so apos o "sim").
      const { records: existing } = await loadLookups(uid);
      const last = lastInvoiceImport(existing);
      if (!last) {
        const texto = nothingToUndo(prefs.locale);
        return { status: 'nada_a_desfazer', acao, resumo: texto, resposta_usuario: texto };
      }
      pending.undo = last;
      resumo = undoInvoiceSummary(last, prefs.locale);
    } else if (acao === 'importar_fatura') {
      // Fatura lida pelo n8n: varios lancamentos (ou um so com o total), gravados so apos o "sim".
      const invoice = normalizeInvoice(dados);
      const baseKey = invoiceKey(uid, invoice);
      const lookups = await loadLookups(uid);
      const allRecords = buildInvoiceRecords(invoice, {
        lookups,
        nowIso,
        base: { source_mode: 'manual', schema_version: FINANCE_RECORD_SCHEMA_VERSION, source_channel: SOURCE_CHANNEL, created_by_type: 'integration', created_by_id: CREATED_BY_ID }
      }).map((record) => {
        const clean = stripUndefined(record);
        assertValidRecord(clean);
        return clean;
      });
      // Mesma fatura mandada de novo: nao duplica. Se a importacao anterior foi desfeita (lancamentos
      // arquivados), a fatura pode entrar de novo com outra chave.
      const known = new Map(lookups.records.map((record) => [record.id, record]));
      const idsFor = (candidate) => allRecords.map((_, index) => `fatura_${candidate}_${invoice.modo === 'total' ? 't' : index + 1}`);
      let key = baseKey;
      for (let generation = 1; ; generation += 1) {
        const ids = idsFor(key);
        const found = ids.map((id) => known.get(id)).filter(Boolean);
        const first = found.length ? null : await store.getRecord(uid, ids[0]);
        const existing = first ? [first] : found;
        if (!existing.length) break;
        if (existing.some((record) => record.archived !== true)) throw invoiceAlreadyImported(prefs.locale);
        if (generation > 20) throw invoiceAlreadyImported(prefs.locale);
        key = invoiceKeyGeneration(baseKey, generation);
      }
      const allIds = idsFor(key);
      // Compras que o usuario ja lancou enquanto gastava ficam de fora (so no modo itens).
      const matches = matchExistingRecords(invoice, lookups.records);
      const keep = (_, index) => invoice.modo === 'total' || !matches.matched.has(index);
      // Compras parceladas: as parcelas seguintes ate a ultima (sem duplicar as que ja existem).
      const invoiceInstallments = planInstallments(invoice, allRecords, { key, existing: lookups.records });
      invoiceInstallments.futures.forEach((entry) => assertValidRecord(entry.data));
      allRecords.filter((record) => record.is_installment).forEach((record) => assertValidRecord(record));
      const records = allRecords.filter(keep);
      const recordIds = allIds.filter(keep);
      resumo = invoiceSummary(invoice, records, prefs.locale, { ...matches, currency: prefs.currency, installments: invoiceInstallments });
      if (!records.length && !invoiceInstallments.futures.length) {
        return { status: 'nada_a_lancar', acao, resumo, resposta_usuario: resumo, itens: 0, ja_lancadas: matches.matched.size };
      }
      pending.records = [...records, ...invoiceInstallments.futures.map((entry) => entry.data)];
      pending.record_ids = [...recordIds, ...invoiceInstallments.futures.map((entry) => entry.id)];
      pending.fatura = {
        modo: invoice.modo,
        cartao: invoice.cartao,
        vencimento: invoice.vencimento,
        quantidade: records.length,
        valor: Math.round(records.reduce((sum, record) => sum + record.amount, 0) * 100) / 100,
        ja_lancadas: invoice.modo === 'total' ? 0 : matches.matched.size,
        ...(invoiceInstallments.futures.length ? { futuras: { quantidade: invoiceInstallments.futures.length, valor: invoiceInstallments.total, ate: invoiceInstallments.lastDue } } : {})
      };
    } else if (isInstallmentPurchase) {
      const series = buildInstallmentRecords(dados, today, nowIso, await loadLookups(uid), `p_whatsapp_${pending.id}`);
      pending.records = series.installments;
      pending.series = { parent_id: `p_whatsapp_${pending.id}`, total: series.totalAmount, parcelas: series.count };
      const first = series.installments[0];
      const last = series.installments[series.installments.length - 1];
      resumo = `Registrar compra parcelada "${first.purchase_name}" em ${series.count}x de ${formatMoney(first.amount)} (total ${formatMoney(series.totalAmount)}), de ${first.due_date} a ${last.due_date}.`;
    } else if (acao === 'registrar_despesa' || acao === 'registrar_receita') {
      const lookups = acao === 'registrar_despesa' ? await loadLookups(uid) : null;
      pending.record = buildNewRecord(acao, dados, today, nowIso, lookups);
      resumo = `Registrar ${describe(pending.record)}.`;
    } else if (acao === 'marcar_pago' && isBatchPay(dados)) {
      // Varios lancamentos num unico "sim" (lista de ids ou todos de um vencimento).
      // Antes o agente preparava um por um e cada preparar cancelava o anterior.
      const { payable, skipped } = await loadPayBatch(uid, dados);
      if (!payable.length) {
        return { status: 'nada_a_pagar', ignorados: skipped.length, resposta_usuario: nothingToPay(skipped.map(toPublicRecord), prefs.locale) };
      }
      const patchFor = (record) => (record.type === 'saida' ? { status: 'Pago', paid_at: today } : { status: 'Pago' });
      pending.batch = payable.map((record) => {
        const patch = patchFor(record);
        const { id: _id, ...rest } = record;
        assertValidRecord({ ...rest, ...patch, updated_at: nowIso });
        return { record_id: record.id, base_updated_at: record.updated_at || '', patch };
      });
      const total = payable.reduce((sum, record) => sum + Math.abs(Number(record.amount) || 0), 0);
      resumo = `Marcar como pagos ${payable.length} lancamentos (total ${formatMoney(total)}).`;
      pending.pergunta = batchPayQuestion(payable.map(toPublicRecord), skipped.map(toPublicRecord), total, prefs.locale);
    } else {
      const record = await loadEditableRecord(store, uid, dados.lancamento_id);
      pending.base_record = record;
      pending.record_id = record.id;
      pending.base_updated_at = record.updated_at || '';
      if (acao === 'marcar_pago') {
        if (record.status === 'Pago') throw new ApiError(409, 'ALREADY_PAID', 'Lancamento ja esta pago.');
        if (record.status === 'Cancelado') throw new ApiError(409, 'CANCELLED', 'Lancamento cancelado nao pode ser pago.');
        pending.patch = record.type === 'saida' ? { status: 'Pago', paid_at: today } : { status: 'Pago' };
        resumo = `Marcar como pago: ${describe(record)}.`;
      } else if (acao === 'editar') {
        const touchesReferences = dados.alteracoes && typeof dados.alteracoes === 'object' &&
          ['categoria', 'macro_categoria', 'forma_pagamento'].some((key) => key in dados.alteracoes);
        const lookups = record.type === 'saida' && touchesReferences ? await loadLookups(uid) : null;
        pending.patch = buildEditPatch(record, dados.alteracoes, today, lookups);
        const changes = Object.entries(pending.patch)
          .filter(([field]) => field !== 'paid_at' && field !== 'liquido')
          .map(([field, value]) => `${field}: ${field === 'amount' ? formatMoney(value) : value || '(vazio)'}`);
        resumo = `Editar ${describe(record)} -> ${changes.join(', ')}.`;
      } else {
        pending.patch = { archived: true, archived_at: nowIso };
        resumo = `Excluir (arquivar) ${describe(record)}.`;
      }
      const { id: _id, ...rest } = record;
      assertValidRecord({ ...rest, ...pending.patch, updated_at: nowIso });
    }

    pending.resumo = resumo;
    if (['marcar_pago', 'editar', 'excluir'].includes(acao) && !pending.batch) {
      pending.pergunta = actionQuestion(acao, toPublicRecord(pending.base_record), prefs.locale, pending.patch);
      delete pending.base_record;
    }
    pending.request_fingerprint = fingerprint({ acao, record: pending.record, records: pending.records, record_id: pending.record_id, patch: pending.patch, batch: pending.batch ? pending.batch.map((item) => item.record_id) : undefined, undo: pending.undo ? pending.undo.ids : undefined });
    // Uma acao pendente por vez: a nova substitui as anteriores, entao o "sim" do usuario
    // so pode confirmar o ultimo resumo que ele viu.
    await store.cancelPendingActions(uid, nowIso);
    await store.savePendingAction(uid, pending.id, pending);
    // Cadastro automatico: grava na hora, numa chamada so, e devolve apenas a frase pronta.
    // Sem detalhes do lancamento para o agente nao montar lista nem pedir confirmacao.
    // duas_etapas: true mantem preparar + confirmar (usado nos testes do motor de confirmacao).
    if (acao.startsWith('registrar_') && body.duas_etapas !== true) {
      return compactRegistration(await confirm(uid, { confirmation_id: pending.id }, prefs));
    }
    return {
      status: 'aguardando_confirmacao',
      confirmation_id: pending.id,
      acao,
      resumo,
      ...(pending.fatura ? { resposta_usuario: resumo, itens: pending.fatura.quantidade, ja_lancadas: pending.fatura.ja_lancadas } : {}),
      ...(pending.holerite ? { resposta_usuario: resumo, itens: pending.holerite.quantidade, conferencia: pending.holerite.conferencia } : {}),
      ...(pending.undo ? { resposta_usuario: resumo, itens: pending.undo.quantidade } : {}),
      ...(pending.pergunta ? { resposta_usuario: pending.pergunta } : {}),
      expira_em: pending.expires_at,
      // Cadastro e automatico (o usuario corrige depois, se quiser); pagar/editar/excluir pedem "sim".
      instrucao: pending.pergunta || pending.fatura || pending.holerite || pending.undo
        ? 'Envie ao usuario exatamente o texto de resposta_usuario (ja esta no idioma dele) e so chame confirmar apos um "sim" explicito.'
        : 'Mostre o resumo ao usuario e so chame confirmar apos um "sim" explicito.'
    };
  }

  async function loadPending(uid, body) {
    const id = String(body.confirmation_id || '').trim();
    // Sem id (ou "ultima"): usa a acao pendente mais recente do proprio usuario.
    // Permite ao agente confirmar sem guardar o id entre mensagens.
    if (!id || id === 'ultima') {
      const latest = await store.getLatestPendingAction(uid);
      if (!latest || latest.owner_uid !== uid) throw new ApiError(404, 'PENDING_ACTION_NOT_FOUND', 'Nenhuma acao aguardando confirmacao. Cadastros ja sao gravados direto pelo preparar.');
      return latest;
    }
    if (id.length > 128 || id.includes('/')) throw badRequest('CONFIRMATION_ID_REQUIRED', 'Informe confirmation_id valido.');
    const pending = await store.getPendingAction(uid, id);
    if (!pending || pending.owner_uid !== uid) throw new ApiError(404, 'PENDING_ACTION_NOT_FOUND', 'Confirmacao nao encontrada.');
    return pending;
  }

  async function confirm(uid, body = {}, prefs = {}) {
    const pending = await loadPending(uid, body).catch((error) => {
      // O agente as vezes chama confirmar depois de um cadastro, que ja foi gravado: nao e erro.
      const latestRequested = !String(body.confirmation_id || '').trim() || String(body.confirmation_id).trim() === 'ultima';
      if (latestRequested && error?.code === 'PENDING_ACTION_NOT_FOUND') return null;
      throw error;
    });
    if (!pending) {
      return { status: 'sem_acao_pendente', instrucao: 'Nada aguardando confirmacao. Se o usuario acabou de cadastrar algo, ja esta gravado: responda so com a resposta_usuario do preparar_acao.' };
    }
    if (pending.status === 'executed') return { status: 'ja_executado', replay: true, ...pending.result };
    if (pending.status === 'cancelled') throw new ApiError(409, 'PENDING_ACTION_CANCELLED', 'Esta acao foi cancelada.');
    if (pending.status === 'failed') throw new ApiError(409, 'PENDING_ACTION_FAILED', 'Esta acao falhou; prepare novamente.');
    const current = now();
    if (pending.expires_at <= current.toISOString()) {
      await store.updatePendingAction(uid, pending.id, { status: 'expired' });
      throw new ApiError(410, 'PENDING_ACTION_EXPIRED', 'A confirmacao expirou; prepare a acao novamente.');
    }

    const nowIso = current.toISOString();
    const idempotencyKey = `whatsapp:${pending.id}`;
    const receiptId = `whatsapp_${pending.id}`;
    // Uma reserva 'processing' antiga indica que o processo caiu no meio: pode ser retomada.
    const staleBeforeIso = new Date(current.getTime() - STALE_PROCESSING_MS).toISOString();
    const reservation = await store.reserveReceipt(uid, receiptId, {
      owner_uid: uid,
      command_name: `whatsapp.${pending.acao}`,
      source_channel: SOURCE_CHANNEL,
      idempotency_key: idempotencyKey,
      request_fingerprint: pending.request_fingerprint,
      status: 'processing',
      correlation_id: pending.correlation_id,
      created_at: nowIso,
      schema_version: 1
    }, { staleBeforeIso });
    if (!reservation.created) {
      if (reservation.existing?.status === 'completed') {
        const latest = await store.getPendingAction(uid, pending.id);
        return { status: 'ja_executado', replay: true, ...(latest?.result || {}) };
      }
      throw new ApiError(409, 'ACTION_IN_PROGRESS', 'Esta acao ja esta sendo processada.');
    }

    let recordId = pending.record_id;
    let batchResult = null;
    let before = null;
    let after = null;
    const isCreate = Boolean(pending.record || pending.records);
    const operation = isCreate ? 'create' : (pending.acao === 'excluir' || pending.undo ? 'archive' : 'update');
    try {
      if (pending.undo) {
        // Arquiva cada lancamento da importacao; os ja arquivados (retomada) ficam como estao.
        const patch = { archived: true, archived_at: nowIso, updated_at: nowIso, processed_at: nowIso, correlation_id: pending.correlation_id };
        for (const id of pending.undo.ids) {
          const record = await store.getRecord(uid, id);
          if (!record || record.archived === true) continue;
          await store.updateRecord(uid, id, patch);
          if (!before) before = { ...record, id };
        }
        recordId = pending.undo.ids[0];
        after = before ? { ...before, ...patch } : { id: recordId, archived: true };
      } else if (pending.records) {
        const stamp = { idempotency_key: idempotencyKey, correlation_id: pending.correlation_id, created_at: nowIso, updated_at: nowIso, processed_at: nowIso };
        const items = pending.records.map((record, index) => ({ id: pending.record_ids?.[index] || `${receiptId}_${index + 1}`, data: { ...record, ...stamp } }));
        await store.createRecords(uid, items);
        recordId = items[0].id;
        after = { ...items[0].data, id: recordId };
      } else if (pending.record) {
        after = {
          ...pending.record,
          idempotency_key: idempotencyKey,
          correlation_id: pending.correlation_id,
          created_at: nowIso,
          updated_at: nowIso,
          processed_at: nowIso
        };
        // Id fixo: numa retomada o lancamento ja criado e reaproveitado, nunca duplicado.
        recordId = await store.createRecord(uid, after, { id: receiptId });
        const stored = reservation.reclaimed ? await store.getRecord(uid, recordId) : null;
        after = { ...(stored || after), id: recordId };
      } else if (pending.batch) {
        // Cada lancamento e conferido de novo: mudou depois do resumo, sumiu ou ja foi pago
        // = fica de fora e aparece na resposta, sem derrubar os outros.
        batchResult = { paid: [], skipped: [] };
        for (const item of pending.batch) {
          const current = await store.getRecord(uid, item.record_id);
          if (reservation.reclaimed && current && current.correlation_id === pending.correlation_id) {
            batchResult.paid.push({ ...current, id: item.record_id });
            continue;
          }
          if (!current || current.archived === true || current.status === 'Pago' || (current.updated_at || '') !== item.base_updated_at) {
            if (current) batchResult.skipped.push({ ...current, id: item.record_id });
            continue;
          }
          const patch = { ...item.patch, updated_at: nowIso, processed_at: nowIso, correlation_id: pending.correlation_id };
          await store.updateRecord(uid, item.record_id, patch);
          const updated = { ...current, ...patch, id: item.record_id };
          batchResult.paid.push(updated);
          await audit(uid, { pending, operation: 'update', recordId: item.record_id, before: { ...current, id: item.record_id }, after: updated, resultStatus: 'success', resultCode: 'OK', correlationId: pending.correlation_id });
        }
        recordId = pending.batch[0].record_id;
        after = batchResult.paid[0] || batchResult.skipped[0] || { id: recordId };
      } else {
        before = await store.getRecord(uid, pending.record_id);
        const alreadyApplied = reservation.reclaimed && before && before.correlation_id === pending.correlation_id;
        if (alreadyApplied) {
          // Retomada: a alteracao ja foi gravada antes da queda.
          after = before;
        } else {
          if (!before || before.archived === true) throw new ApiError(409, 'RECORD_CHANGED', 'O lancamento nao existe mais.');
          if ((before.updated_at || '') !== (pending.base_updated_at || '')) {
            throw new ApiError(409, 'RECORD_CHANGED', 'O lancamento mudou depois do resumo; prepare novamente.');
          }
          const patch = { ...pending.patch, updated_at: nowIso, processed_at: nowIso, correlation_id: pending.correlation_id };
          const { id: _id, ...rest } = before;
          assertValidRecord({ ...rest, ...patch });
          await store.updateRecord(uid, pending.record_id, patch);
          after = { ...before, ...patch };
        }
      }
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'INTERNAL_ERROR';
      await store.completeReceipt(uid, receiptId, { status: 'failed', failed_at: now().toISOString(), result_code: code });
      await store.updatePendingAction(uid, pending.id, { status: 'failed', failed_code: code });
      await audit(uid, { pending, operation, recordId, before, after: null, resultStatus: error?.status === 409 ? 'conflict' : 'failure', resultCode: code, correlationId: pending.correlation_id });
      throw error;
    }

    const lancamento = toPublicRecord(after);
    const result = {
      acao: pending.acao,
      lancamento,
      mensagem: pending.acao === 'excluir' ? 'Lancamento arquivado.' : 'Acao concluida.'
    };
    // Cadastro automatico: frase pronta no idioma do numero; o agente so repassa.
    if (pending.undo) {
      result.desfeito = { quantidade: pending.undo.quantidade, valor: pending.undo.valor };
      result.resposta_usuario = pending.undo.tipo === 'holerite'
        ? undoPayslipConfirmation(pending.undo, prefs.locale)
        : undoInvoiceConfirmation(pending.undo, prefs.locale);
    } else if (pending.holerite) {
      const { conferencia: _checks, ...meta } = pending.holerite;
      result.holerite = meta;
      result.resposta_usuario = payslipConfirmation(pending.holerite, prefs.locale);
    } else if (pending.fatura) {
      result.fatura = pending.fatura;
      result.resposta_usuario = invoiceConfirmation(pending.fatura, prefs.locale);
    } else if (pending.records) {
      const lastRecord = pending.records[pending.records.length - 1];
      result.parcelamento = {
        parent_id: pending.series.parent_id,
        parcelas: pending.series.parcelas,
        valor_total: pending.series.total,
        valor_parcela: pending.records[0].amount,
        ultima_parcela: lastRecord.amount,
        primeiro_vencimento: pending.records[0].due_date,
        ultimo_vencimento: lastRecord.due_date
      };
      result.resposta_usuario = installmentConfirmation(lancamento, result.parcelamento, prefs.locale);
    } else if (batchResult) {
      result.pagos = batchResult.paid.length;
      result.ignorados = batchResult.skipped.length;
      result.resposta_usuario = batchPayConfirmation(batchResult.paid.map(toPublicRecord), batchResult.skipped.map(toPublicRecord), prefs.locale);
      result.instrucao = 'Responda ao usuario somente com o texto de resposta_usuario, sem acrescentar nada.';
    } else if (pending.record) result.resposta_usuario = registrationConfirmation(lancamento, prefs.locale);
    else if (['marcar_pago', 'editar', 'excluir'].includes(pending.acao)) {
      result.resposta_usuario = actionConfirmation(pending.acao, lancamento, prefs.locale);
      result.instrucao = 'Responda ao usuario somente com o texto de resposta_usuario, sem acrescentar nada.';
    }
    await store.completeReceipt(uid, receiptId, {
      status: 'completed',
      completed_at: now().toISOString(),
      entity_id: recordId,
      result_code: 'OK'
    });
    await store.updatePendingAction(uid, pending.id, { status: 'executed', executed_at: nowIso, result });
    if (!batchResult) await audit(uid, { pending, operation, recordId, before, after, resultStatus: 'success', resultCode: 'OK', correlationId: pending.correlation_id });
    return { status: 'executado', replay: false, ...result };
  }

  async function cancel(uid, body = {}) {
    const pending = await loadPending(uid, body);
    if (pending.status !== 'pending') {
      return { status: pending.status === 'cancelled' ? 'cancelado' : pending.status, confirmation_id: pending.id };
    }
    await store.updatePendingAction(uid, pending.id, { status: 'cancelled', cancelled_at: now().toISOString() });
    return { status: 'cancelado', confirmation_id: pending.id };
  }

  return { prepare, confirm, cancel };
}
