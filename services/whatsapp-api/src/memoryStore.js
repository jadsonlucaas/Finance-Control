import { decideRedemption } from './betaInvites.js';
import { randomUUID } from 'node:crypto';
import { matchesRecentRecordQueries } from '../../../src/core/recordsHistoryWindow.js';

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

/** Store em memoria com a mesma interface do Firestore; usado em testes e em desenvolvimento local. */
export function createMemoryStore(seed = {}, { shared = [], profiles = {} } = {}) {
  const users = new Map();
  const bucket = (uid) => {
    if (!users.has(uid)) users.set(uid, { records: new Map(), pending: new Map(), receipts: new Map(), audit: [], budgets: new Map() });
    return users.get(uid);
  };
  const userProfiles = new Map(Object.entries(profiles).map(([uid, profile]) => [uid, clone(profile)]));
  const linkCodes = new Map();
  const links = new Map();
  const linkAttempts = new Map();
  const compAccess = new Map();
  const betaInvites = new Map();
  const betaMembers = new Map();
  const accountTags = new Map();
  const feedbackItems = new Map();
  const subscriptions = new Map();
  const billingEvents = new Map();
  const inboundMessages = new Map();
  const billingCustomers = new Map();
  const stripeSubscriptions = new Map();
  const onboarding = new Map();
  const notificationSettings = new Map();
  const consentEvents = [];
  const notificationState = new Map();
  const notificationDeliveries = new Map();
  const notificationMessages = new Map();
  const accountDeletions = new Map();
  Object.entries(seed).forEach(([uid, records]) => {
    records.forEach((record) => bucket(uid).records.set(record.id, clone(record)));
  });

  function reserveOrReclaim(map, key, data, staleBeforeIso, stampField) {
    if (!map.has(key)) {
      map.set(key, clone(data));
      return { created: true };
    }
    const existing = map.get(key);
    const stamp = String(existing?.[stampField] || '');
    if (staleBeforeIso && existing?.status === 'processing' && stamp && stamp < staleBeforeIso) {
      map.set(key, { ...existing, [stampField]: data[stampField], attempts: Number(existing.attempts || 1) + 1 });
      return { created: true, reclaimed: true };
    }
    return { created: false, existing: clone(existing) };
  }

  return {
    async ping() {
      return true;
    },
    async getWhatsAppAccess(uid) {
      return { comp: clone(compAccess.get(uid)) || null, subscription: clone(subscriptions.get(uid)) || null };
    },
    async collectBetaMetricsRows({ months = [] } = {}) {
      const linkedUids = new Set([...links.values()].filter((link) => link.status === 'active').map((link) => link.uid));
      return [...userProfiles.entries()].map(([uid, profile]) => {
        const data = users.get(uid);
        const recordsCount = data ? [...data.records.values()].filter((record) => ['saida', 'entrada'].includes(record.type)).length : 0;
        const usage = months.map((month) => data?.usage?.get(month)).filter(Boolean).map((doc) => clone(doc));
        return {
          uid,
          email: profile.email || '',
          status: profile.status || '',
          created_at: profile.created_at || '',
          last_login_at: profile.last_login_at || '',
          internal_test: accountTags.get(uid)?.internal_test === true,
          beta: clone(betaMembers.get(uid)) || null,
          linked: linkedUids.has(uid),
          records: recordsCount,
          usage
        };
      });
    },
    async createFeedback(data) {
      const id = randomUUID();
      feedbackItems.set(id, clone(data));
      return id;
    },
    async takePendingFeedback({ limit = 20, now = new Date() } = {}) {
      const pending = [...feedbackItems.entries()].filter(([, item]) => item.notified === false).slice(0, limit);
      pending.forEach(([id, item]) => feedbackItems.set(id, { ...item, notified: true, notified_at: now.toISOString() }));
      return pending.map(([id, item]) => ({ id, ...clone(item) }));
    },
    _listFeedback() {
      return [...feedbackItems.entries()].map(([id, item]) => ({ id, ...clone(item) }));
    },
    async redeemBetaInvite({ uid, code, now }) {
      const invite = betaInvites.get(code) || null;
      const decision = decideRedemption({
        invite,
        member: betaMembers.get(uid) || null,
        comp: compAccess.get(uid) || null,
        subscription: subscriptions.get(uid) || null,
        profile: userProfiles.get(uid) || null,
        now
      });
      if (!decision.ok) return decision;
      const label = String(invite.label || '').slice(0, 60);
      compAccess.set(uid, { uid, status: 'active', granted_by: 'beta_invite', granted_at: now.toISOString(), expires_at: decision.premiumUntil.toISOString(), note: `Convite beta${label ? `: ${label}` : ''}` });
      betaMembers.set(uid, { uid, invite_code: code, label, joined_at: now.toISOString(), premium_until: decision.premiumUntil.toISOString() });
      betaInvites.set(code, { ...invite, uses: Number(invite.uses || 0) + 1, last_used_at: now.toISOString() });
      return decision;
    },
    _setBetaInvite(code, data) {
      if (data) betaInvites.set(code, clone(data));
      else betaInvites.delete(code);
    },
    _getBetaInvite(code) {
      return clone(betaInvites.get(code)) || null;
    },
    _getBetaMember(uid) {
      return clone(betaMembers.get(uid)) || null;
    },
    _setAccountTag(uid, data) {
      if (data) accountTags.set(uid, clone(data));
      else accountTags.delete(uid);
    },
    _setComp(uid, data) {
      if (data) compAccess.set(uid, clone(data));
      else compAccess.delete(uid);
    },
    _setSubscription(uid, data) {
      if (data) subscriptions.set(uid, clone(data));
      else subscriptions.delete(uid);
    },
    async reserveBillingEvent(eventId, data, { staleBeforeIso = '' } = {}) {
      return reserveOrReclaim(billingEvents, eventId, data, staleBeforeIso, 'received_at');
    },
    async finishBillingEvent(eventId, patch) {
      if (billingEvents.has(eventId)) billingEvents.set(eventId, { ...billingEvents.get(eventId), ...clone(patch) });
    },
    _getBillingEvent(eventId) {
      return clone(billingEvents.get(eventId)) || null;
    },
    async releaseBillingEvent(eventId) {
      billingEvents.delete(eventId);
    },
    async reserveInboundMessage(messageKey, data) {
      if (inboundMessages.has(messageKey)) return { created: false };
      inboundMessages.set(messageKey, clone(data));
      return { created: true };
    },
    async purgeExpiredInboundMessages({ before, limit }) {
      const cutoff = new Date(before).getTime();
      let deleted = 0;
      for (const [key, value] of inboundMessages) {
        if (deleted >= limit) break;
        if (new Date(value.expires_at).getTime() < cutoff) {
          inboundMessages.delete(key);
          deleted += 1;
        }
      }
      return deleted;
    },
    _getInboundMessage(messageKey) {
      return clone(inboundMessages.get(messageKey)) || null;
    },
    async getBillingCustomer(customerId) {
      return clone(billingCustomers.get(customerId)) || null;
    },
    async setBillingCustomer(customerId, data) {
      billingCustomers.set(customerId, { ...(billingCustomers.get(customerId) || {}), ...clone(data) });
    },
    async getStripeSubscription(subscriptionId) {
      return clone(stripeSubscriptions.get(subscriptionId)) || null;
    },
    async saveStripeSubscription(subscriptionId, data) {
      stripeSubscriptions.set(subscriptionId, { ...(stripeSubscriptions.get(subscriptionId) || {}), ...clone(data) });
    },
    async getOnboarding(uid) {
      return clone(onboarding.get(uid)) || null;
    },
    _setOnboarding(uid, data) {
      onboarding.set(uid, clone(data));
    },
    async getNotificationSettings(uid) {
      return clone(notificationSettings.get(uid)) || null;
    },
    _setNotificationSettings(uid, data) {
      notificationSettings.set(uid, clone(data));
    },
    async listNotificationRecipients({ limit = 200 } = {}) {
      return [...notificationSettings.entries()]
        .filter(([, data]) => data.whatsapp_consent === 'granted')
        .slice(0, limit)
        .map(([uid, data]) => ({ uid, settings: clone(data) }));
    },
    async getActiveLinkByUid(uid) {
      const link = [...links.values()].find((item) => item.uid === uid && item.status === 'active');
      return link ? clone(link) : null;
    },
    async touchLinkInbound(phone, nowIso) {
      const link = links.get(phone);
      if (link) links.set(phone, { ...link, last_inbound_at: nowIso });
    },
    async getNotificationState(uid) {
      return clone(notificationState.get(uid)) || null;
    },
    async setNotificationState(uid, data) {
      notificationState.set(uid, { ...(notificationState.get(uid) || {}), ...clone(data) });
    },
    async getNotificationDeliveries(ids) {
      return new Map(ids.filter((id) => notificationDeliveries.has(id)).map((id) => [id, clone(notificationDeliveries.get(id))]));
    },
    async reserveNotificationDeliveries(entries) {
      if (entries.some((entry) => notificationDeliveries.has(entry.id))) return false;
      entries.forEach((entry) => notificationDeliveries.set(entry.id, clone(entry.data)));
      return true;
    },
    async saveNotificationMessage(id, data) {
      notificationMessages.set(id, clone(data));
    },
    async getNotificationMessage(id) {
      return clone(notificationMessages.get(id)) || null;
    },
    async finishNotificationMessage(id, deliveryIds, patch) {
      notificationMessages.set(id, { ...notificationMessages.get(id), ...clone(patch) });
      deliveryIds.forEach((deliveryId) => {
        const current = notificationDeliveries.get(deliveryId);
        if (current) notificationDeliveries.set(deliveryId, { ...current, status: 'sent', sent_at: patch.finished_at });
      });
    },
    async failNotificationMessage(id, deliveryIds, patch) {
      notificationMessages.set(id, { ...notificationMessages.get(id), ...clone(patch) });
      deliveryIds.forEach((deliveryId) => notificationDeliveries.delete(deliveryId));
    },
    async revokeNotificationConsent(uid, { at, eventId }) {
      const iso = at instanceof Date ? at.toISOString() : String(at);
      notificationSettings.set(uid, {
        ...(notificationSettings.get(uid) || { uid, schema_version: 1 }),
        updated_at: iso,
        whatsapp_consent: 'revoked',
        whatsapp_consent_version: 'whatsapp-alerts-v1',
        whatsapp_consent_source: 'whatsapp',
        whatsapp_consent_at: iso,
        whatsapp_consent_event_id: eventId
      });
      consentEvents.push({ uid, id: eventId, action: 'revoked', version: 'whatsapp-alerts-v1', source: 'whatsapp', at: iso });
    },
    async purgeExpiredNotificationData({ before, limit }) {
      let total = 0;
      for (const map of [notificationDeliveries, notificationMessages]) {
        for (const [key, value] of map) {
          if (total >= limit) break;
          if (value.expires_at && new Date(value.expires_at) < before) { map.delete(key); total += 1; }
        }
      }
      return total;
    },
    _consentEvents: () => clone(consentEvents),
    _notificationDeliveries: () => clone([...notificationDeliveries.entries()]),
    async getBillingSubscription(uid) {
      return clone(subscriptions.get(uid)) || null;
    },
    async mergeBillingSubscription(uid, patch) {
      subscriptions.set(uid, { ...(subscriptions.get(uid) || {}), ...clone(patch) });
    },
    async listFinanceRecords(uid, { from = '' } = {}) {
      return [...bucket(uid).records.values()]
        .filter((record) => record.type === 'saida' || record.type === 'entrada')
        .filter((record) => matchesRecentRecordQueries(record, from))
        .map(clone);
    },
    async incrementUsage(uid, month, fields, updatedAt) {
      const store = bucket(uid).usage ||= new Map();
      const doc = store.get(month) || { uid, month };
      Object.entries(fields).forEach(([path, value]) => {
        const parts = path.split('.');
        let node = doc;
        parts.slice(0, -1).forEach((part) => { node = node[part] ||= {}; });
        node[parts.at(-1)] = (node[parts.at(-1)] || 0) + value;
      });
      doc.updated_at = updatedAt;
      store.set(month, doc);
    },
    async getUsage(uid, month) {
      return clone(bucket(uid).usage?.get(month)) || null;
    },
    async listBudgets(uid) {
      return [...bucket(uid).budgets.entries()].map(([id, budget]) => ({ ...clone(budget), id }));
    },
    async saveBudget(uid, id, update) {
      const budgets = bucket(uid).budgets;
      const current = budgets.has(id) ? { ...clone(budgets.get(id)), id } : null;
      const next = update(current);
      budgets.set(id, clone(next));
      return clone(next);
    },
    _setBudget(uid, id, data) {
      if (data) bucket(uid).budgets.set(id, clone(data));
      else bucket(uid).budgets.delete(id);
    },
    async listMonthlySnapshots(uid, { from, to }) {
      const snapshots = bucket(uid).snapshots || new Map();
      return [...snapshots.entries()]
        .filter(([competence]) => competence >= from && competence <= to)
        .map(([competence, data]) => ({ ...clone(data), competence }));
    },
    _setMonthlySnapshot(uid, competence, data) {
      const snapshots = bucket(uid).snapshots ||= new Map();
      if (data) snapshots.set(competence, clone(data));
      else snapshots.delete(competence);
    },
    async listPayrollRecords(uid, competence) {
      return [...bucket(uid).records.values()]
        .filter((record) => record.type === 'pessoa' || record.type === 'salario_historico' ||
          (record.type === 'controle_horas' && record.competence === competence))
        .map(clone);
    },
    async listReferenceRecords(uid) {
      const personal = [...bucket(uid).records.values()].filter((record) => record.type === 'macro' || record.type === 'categoria');
      return [...shared, ...personal].map(clone);
    },
    async getRecord(uid, id) {
      return clone(bucket(uid).records.get(id)) || null;
    },
    async createRecord(uid, data, { id: fixedId = '' } = {}) {
      const id = fixedId || randomUUID();
      if (!bucket(uid).records.has(id)) bucket(uid).records.set(id, { ...clone(data), id, owner_uid: uid });
      return id;
    },
    async createRecords(uid, items) {
      items.forEach(({ id, data }) => {
        if (!bucket(uid).records.has(id)) bucket(uid).records.set(id, { ...clone(data), id, owner_uid: uid });
      });
      return items.map((item) => item.id);
    },
    async updateRecord(uid, id, patch) {
      const current = bucket(uid).records.get(id);
      if (!current) throw new Error('record not found');
      bucket(uid).records.set(id, { ...current, ...clone(patch) });
    },
    async savePendingAction(uid, id, data) {
      bucket(uid).pending.set(id, clone(data));
    },
    async getPendingAction(uid, id) {
      return clone(bucket(uid).pending.get(id)) || null;
    },
    async cancelPendingActions(uid, nowIso) {
      bucket(uid).pending.forEach((item, id) => {
        if (item.status === 'pending') bucket(uid).pending.set(id, { ...item, status: 'cancelled', cancelled_at: nowIso });
      });
    },
    async getLatestPendingAction(uid) {
      const list = [...bucket(uid).pending.values()].filter((item) => item.status === 'pending');
      list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return clone(list[0]) || null;
    },
    async updatePendingAction(uid, id, patch) {
      const current = bucket(uid).pending.get(id);
      if (current) bucket(uid).pending.set(id, { ...current, ...clone(patch) });
    },
    async reserveReceipt(uid, id, data, { staleBeforeIso = '' } = {}) {
      return reserveOrReclaim(bucket(uid).receipts, id, data, staleBeforeIso, 'created_at');
    },
    async completeReceipt(uid, id, patch) {
      const current = bucket(uid).receipts.get(id);
      if (current) bucket(uid).receipts.set(id, { ...current, ...clone(patch) });
    },
    async writeAudit(uid, entry) {
      bucket(uid).audit.push(clone(entry));
    },
    async getUserProfile(uid) {
      return clone(userProfiles.get(uid)) || null;
    },
    async getActiveLinkByPhone(phone) {
      const link = links.get(phone);
      return link && link.status === 'active' ? clone(link) : null;
    },
    async getLinkCode(codeId) {
      return clone(linkCodes.get(codeId)) || null;
    },
    async getLinkAttempts(phoneKey) {
      return clone(linkAttempts.get(phoneKey)) || null;
    },
    async saveLinkAttempts(phoneKey, data) {
      linkAttempts.set(phoneKey, { ...(linkAttempts.get(phoneKey) || {}), ...clone(data) });
    },
    async clearLinkAttempts(phoneKey) {
      linkAttempts.delete(phoneKey);
    },
    async completeLink({ codeId, phone, uid, chatwootAccountId, nowIso, nowMs }) {
      const code = linkCodes.get(codeId);
      if (!code || code.status !== 'pending' || code.owner_uid !== uid || !(Date.parse(code.expires_at) > nowMs)) return 'code_invalid';
      const existing = links.get(phone);
      if (existing && existing.status === 'active' && existing.uid !== uid) return 'phone_taken';
      linkCodes.set(codeId, { ...code, status: 'used', used_at: nowIso });
      if (existing && existing.status === 'active') {
        links.set(phone, { ...existing, chatwoot_account_id: chatwootAccountId });
        return 'already_linked';
      }
      links.forEach((link, key) => {
        if (link.uid === uid && link.status === 'active' && key !== phone) {
          links.set(key, { ...link, status: 'revoked', revoked_at: nowIso, revoked_by: 'relink' });
        }
      });
      links.set(phone, { uid, telefone: phone, chatwoot_account_id: chatwootAccountId, status: 'active', linked_at: nowIso, link_method: 'whatsapp_code', schema_version: 1 });
      return 'linked';
    },
    // --- Exclusao de conta (mesma interface do firestoreStore) ---
    async markAccountDeleting(uid, nowIso) {
      const profile = userProfiles.get(uid);
      if (profile) userProfiles.set(uid, { ...profile, status: 'inactive', deletion_started_at: nowIso, updated_at: nowIso });
    },
    async getAccountFootprint(uid) {
      const subscription = subscriptions.get(uid);
      const ownLinks = [...links.entries()].filter(([, link]) => link.uid === uid);
      return {
        customerIds: [...[...billingCustomers.entries()].filter(([, data]) => data.uid === uid).map(([id]) => id), subscription?.customer_id || ''].filter(Boolean),
        phones: [...ownLinks.flatMap(([phone, link]) => [phone, link.telefone]), onboarding.get(uid)?.whatsapp_phone, subscription?.phone].filter(Boolean)
      };
    },
    async purgeAccountData(uid, { customerIds = [], phoneKeys = [] } = {}) {
      const counts = {};
      const add = (name, total) => { if (total) counts[name] = (counts[name] || 0) + total; };
      const dropWhere = (name, map, predicate) => {
        [...map.entries()].filter(([, value]) => predicate(value)).forEach(([key]) => { map.delete(key); add(name, 1); });
      };
      const dropKey = (name, map, key) => { if (map.delete(key)) add(name, 1); };
      dropWhere('whatsapp_links', links, (link) => link.uid === uid);
      dropWhere('whatsapp_link_codes', linkCodes, (code) => code.owner_uid === uid);
      phoneKeys.forEach((key) => dropKey('whatsapp_link_attempts', linkAttempts, key));
      dropKey('whatsapp_comp_access', compAccess, uid);
      dropKey('beta_members', betaMembers, uid);
      dropWhere('feedback', feedbackItems, (item) => item.uid === uid);
      dropKey('account_tags', accountTags, uid);
      dropKey('user_onboarding', onboarding, uid);
      dropKey('notification_settings', notificationSettings, uid);
      dropKey('notification_state', notificationState, uid);
      dropWhere('notification_deliveries', notificationDeliveries, (data) => data.uid === uid);
      dropWhere('notification_messages', notificationMessages, (data) => data.uid === uid);
      for (let index = consentEvents.length - 1; index >= 0; index -= 1) if (consentEvents[index].uid === uid) consentEvents.splice(index, 1);
      dropKey('billing_subscriptions', subscriptions, uid);
      dropWhere('billing_customers', billingCustomers, (data) => data.uid === uid);
      customerIds.forEach((id) => {
        dropKey('billing_customers', billingCustomers, id);
        dropWhere('billing_stripe_subscriptions', stripeSubscriptions, (data) => data.customer_id === id);
      });
      const data = users.get(uid);
      if (data) {
        add('users/finance_records', data.records.size);
        add('users/whatsapp_pending_actions', data.pending.size);
        add('users/idempotency_receipts', data.receipts.size);
        add('users/audit_logs', data.audit.length);
        users.delete(uid);
      }
      dropKey('users', userProfiles, uid);
      return counts;
    },
    async findAccountLeftovers(uid, { customerIds = [], phoneKeys = [] } = {}) {
      const leftovers = [];
      if (userProfiles.has(uid)) leftovers.push('users');
      const data = users.get(uid);
      if (data && (data.records.size || data.pending.size || data.receipts.size || data.audit.length)) leftovers.push('users/subcolecoes');
      if (onboarding.has(uid)) leftovers.push('user_onboarding');
      if (notificationSettings.has(uid)) leftovers.push('notification_settings');
      if (notificationState.has(uid) || [...notificationDeliveries.values(), ...notificationMessages.values()].some((value) => value.uid === uid)) leftovers.push('notification_data');
      if (compAccess.has(uid)) leftovers.push('whatsapp_comp_access');
      if (betaMembers.has(uid)) leftovers.push('beta_members');
      if ([...feedbackItems.values()].some((item) => item.uid === uid)) leftovers.push('feedback');
      if (accountTags.has(uid)) leftovers.push('account_tags');
      if (subscriptions.has(uid)) leftovers.push('billing_subscriptions');
      if ([...links.values()].some((link) => link.uid === uid)) leftovers.push('whatsapp_links');
      if ([...linkCodes.values()].some((code) => code.owner_uid === uid)) leftovers.push('whatsapp_link_codes');
      if (phoneKeys.some((key) => linkAttempts.has(key))) leftovers.push('whatsapp_link_attempts');
      if ([...billingCustomers.entries()].some(([id, value]) => value.uid === uid || customerIds.includes(id))) leftovers.push('billing_customers');
      if ([...stripeSubscriptions.values()].some((value) => customerIds.includes(value.customer_id))) leftovers.push('billing_stripe_subscriptions');
      return leftovers;
    },
    async exportAccountData(uid) {
      const data = users.get(uid);
      const entries = (map) => [...map.entries()].map(([id, value]) => ({ id, ...clone(value) }));
      const conta = {};
      if (data) {
        if (data.records.size) conta.finance_records = entries(data.records);
        if (data.budgets.size) conta.budgets = entries(data.budgets);
        if (data.pending.size) conta.whatsapp_pending_actions = entries(data.pending);
        if (data.receipts.size) conta.idempotency_receipts = entries(data.receipts);
        if (data.audit.length) conta.audit_logs = clone(data.audit);
      }
      const byUid = (map) => [...map.entries()].filter(([, value]) => value?.uid === uid).map(([id, value]) => ({ id, ...clone(value) }));
      return {
        perfil: clone(userProfiles.get(uid)) || null,
        dados_da_conta: conta,
        cadastro: clone(onboarding.get(uid)) || null,
        preferencias_de_notificacao: { atual: clone(notificationSettings.get(uid)) || null, historico: clone(consentEvents.filter((event) => event.uid === uid)) },
        aceites_de_termos: { atual: null, historico: [] },
        alertas: { estado: clone(notificationState.get(uid)) || null, entregas: byUid(notificationDeliveries), mensagens: byUid(notificationMessages) },
        whatsapp: { vinculos: byUid(links), cortesia: clone(compAccess.get(uid)) || null },
        assinatura: clone(subscriptions.get(uid)) || null,
        beta: clone(betaMembers.get(uid)) || null,
        feedback: [...feedbackItems.entries()].filter(([, item]) => item.uid === uid).map(([id, item]) => ({ id, ...clone(item) }))
      };
    },
    async recordAccountDeletion(id, data) {
      accountDeletions.set(id, clone(data));
    },
    _accountDeletion(id) {
      return clone(accountDeletions.get(id)) || null;
    },
    _putLink(phone, data) {
      links.set(phone, clone(data));
    },
    _putLinkAttempts(phoneKey, data) {
      linkAttempts.set(phoneKey, clone(data));
    },
    _hasUserData(uid) {
      return users.has(uid);
    },
    // Apenas para testes: simula o Dashboard e o estado das colecoes de vinculo.
    _setProfile(uid, profile) {
      userProfiles.set(uid, clone(profile));
    },
    _putLinkCode(codeId, data) {
      linkCodes.set(codeId, clone(data));
    },
    _revokeLink(phone) {
      const link = links.get(phone);
      if (link) links.set(phone, { ...link, status: 'revoked', revoked_by: 'user' });
    },
    _links() {
      return [...links.values()].map(clone);
    },
    _linkCode(codeId) {
      return clone(linkCodes.get(codeId)) || null;
    },
    // Apenas para testes.
    _dump(uid) {
      const data = bucket(uid);
      return {
        records: [...data.records.values()].map(clone),
        pending: [...data.pending.values()].map(clone),
        receipts: [...data.receipts.values()].map(clone),
        audit: data.audit.map(clone)
      };
    }
  };
}
