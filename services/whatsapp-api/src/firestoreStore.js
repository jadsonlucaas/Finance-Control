import { toMillis } from './links.js';
import { decideRedemption } from './betaInvites.js';
import { hashPhone } from './phoneLinks.js';
import { buildRecentRecordQueries, mergeRecordSets } from '../../../src/core/recordsHistoryWindow.js';

/**
 * Adaptador Firestore (Firebase Admin SDK). Mesma interface do memoryStore.
 * Tudo fica sob users/{uid}/..., entao um uid nunca enxerga dados de outro.
 */
export function createFirestoreStore(db) {
  const userDoc = (uid) => db.collection('users').doc(uid);
  const records = (uid) => userDoc(uid).collection('finance_records');
  const pending = (uid) => userDoc(uid).collection('whatsapp_pending_actions');
  const receipts = (uid) => userDoc(uid).collection('idempotency_receipts');
  const audits = (uid) => userDoc(uid).collection('audit_logs');
  const linkCodes = db.collection('whatsapp_link_codes');
  const links = db.collection('whatsapp_links');
  const linkAttempts = db.collection('whatsapp_link_attempts');
  const compAccess = db.collection('whatsapp_comp_access');
  const betaInvites = db.collection('beta_invites');
  const betaMembers = db.collection('beta_members');
  const accountTags = db.collection('account_tags');
  const feedbackCol = db.collection('feedback');
  const subscriptions = db.collection('billing_subscriptions');
  const billingEvents = db.collection('billing_webhook_events');
  const inboundMessages = db.collection('whatsapp_inbound_messages');
  const billingCustomers = db.collection('billing_customers');
  const stripeSubscriptions = db.collection('billing_stripe_subscriptions');
  const notificationState = db.collection('notification_state');
  const notificationDeliveries = db.collection('notification_deliveries');
  const notificationMessages = db.collection('notification_messages');
  // Reserva atomica com retomada: cria; se existe 'processing' com stampField < staleBeforeIso, assume.
  const reserveOrReclaim = (ref, data, staleBeforeIso, stampField) => db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) {
      tx.create(ref, data);
      return { created: true };
    }
    const existing = snapshot.data();
    const stamp = String(existing?.[stampField] || '');
    if (staleBeforeIso && existing?.status === 'processing' && stamp && stamp < staleBeforeIso) {
      tx.update(ref, { [stampField]: data[stampField], attempts: Number(existing.attempts || 1) + 1 });
      return { created: true, reclaimed: true };
    }
    return { created: false, existing };
  });
  const readData = async (ref) => {
    const snapshot = await ref.get();
    return snapshot.exists ? snapshot.data() : null;
  };

  const onboardingCol = db.collection('user_onboarding');
  const deletions = db.collection('account_deletions');
  const SHARED_REFERENCE_COLLECTIONS = ['shared_macros', 'shared_categories'];

  async function deleteRefs(refs) {
    for (let index = 0; index < refs.length; index += 400) {
      const batch = db.batch();
      refs.slice(index, index + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
    return refs.length;
  }

  // Logs de auditoria de admins que citam a conta (aprovacao, cortesia...).
  // Consulta por grupo de colecoes (indice em firestore.indexes.json); sem o indice,
  // varre os logs de cada admin/owner.
  async function auditMentions(uid) {
    try {
      const snapshot = await db.collectionGroup('audit_logs').where('details.target_uid', '==', uid).get();
      return snapshot.docs;
    } catch (error) {
      if (error?.code !== 9 && error?.code !== 'failed-precondition') throw error;
      const admins = await db.collection('users').where('role', 'in', ['admin', 'owner']).get();
      const perAdmin = await Promise.all(admins.docs.map((admin) => audits(admin.id).where('details.target_uid', '==', uid).get()));
      return perAdmin.flatMap((snapshot) => snapshot.docs);
    }
  }

  async function countUserTree(uid) {
    const counts = {};
    const [profile, subcollections] = await Promise.all([userDoc(uid).get(), userDoc(uid).listCollections()]);
    if (profile.exists) counts.users = 1;
    for (const sub of subcollections) {
      const snapshot = await sub.count().get();
      const total = snapshot.data().count;
      if (total) counts[`users/${sub.id}`] = total;
    }
    return counts;
  }

  return {
    // --- Saude (health.js): uma leitura de documento, mesmo que ele nao exista ---
    async ping() {
      await db.collection('_health').doc('ping').get();
      return true;
    },
    // --- Exclusao de conta (accountDeletion.js) ---
    async markAccountDeleting(uid, nowIso) {
      const snapshot = await userDoc(uid).get();
      if (snapshot.exists) await userDoc(uid).set({ status: 'inactive', deletion_started_at: nowIso, updated_at: nowIso }, { merge: true });
    },
    async getAccountFootprint(uid) {
      const [subscription, onboarding, customers, ownLinks] = await Promise.all([
        readData(subscriptions.doc(uid)),
        readData(onboardingCol.doc(uid)),
        billingCustomers.where('uid', '==', uid).get(),
        links.where('uid', '==', uid).get()
      ]);
      return {
        customerIds: [...customers.docs.map((doc) => doc.id), subscription?.customer_id || ''].filter(Boolean),
        phones: [...ownLinks.docs.flatMap((doc) => [doc.id, doc.data().telefone]), onboarding?.whatsapp_phone, subscription?.phone].filter(Boolean)
      };
    },
    async purgeAccountData(uid, { customerIds = [], phoneKeys = [], marker = 'conta-excluida' } = {}) {
      const counts = {};
      const add = (name, total) => { if (total) counts[name] = (counts[name] || 0) + total; };
      const deleteQuery = async (name, query) => add(name, await deleteRefs((await query.get()).docs.map((doc) => doc.ref)));
      const deleteDoc = async (name, ref) => {
        if ((await ref.get()).exists) {
          await ref.delete();
          add(name, 1);
        }
      };

      await deleteQuery('whatsapp_links', links.where('uid', '==', uid));
      await deleteQuery('whatsapp_link_codes', linkCodes.where('owner_uid', '==', uid));
      for (const key of phoneKeys) await deleteDoc('whatsapp_link_attempts', linkAttempts.doc(key));
      await deleteDoc('whatsapp_comp_access', compAccess.doc(uid));
      await deleteDoc('beta_members', betaMembers.doc(uid));
      await deleteQuery('feedback', feedbackCol.where('uid', '==', uid));
      await deleteDoc('account_tags', accountTags.doc(uid));
      await deleteDoc('user_onboarding', onboardingCol.doc(uid));
      // Preferencias de notificacao + historico de consentimento (subcolecao consent_events).
      const notificationRef = db.collection('notification_settings').doc(uid);
      const consentEvents = await notificationRef.collection('consent_events').get();
      if ((await notificationRef.get()).exists || consentEvents.size) {
        add('notification_settings', 1);
        add('notification_consent_events', consentEvents.size);
        await db.recursiveDelete(notificationRef);
      }
      // Aceites de Termos/Privacidade + historico (subcolecao events).
      const legalRef = db.collection('legal_consents').doc(uid);
      const legalEvents = await legalRef.collection('events').get();
      if ((await legalRef.get()).exists || legalEvents.size) {
        add('legal_consents', 1);
        add('legal_consent_events', legalEvents.size);
        await db.recursiveDelete(legalRef);
      }
      await deleteDoc('notification_state', notificationState.doc(uid));
      await deleteQuery('notification_deliveries', notificationDeliveries.where('uid', '==', uid));
      await deleteQuery('notification_messages', notificationMessages.where('uid', '==', uid));
      await deleteDoc('billing_subscriptions', subscriptions.doc(uid));
      await deleteQuery('billing_customers', billingCustomers.where('uid', '==', uid));
      for (const customerId of customerIds) {
        await deleteDoc('billing_customers', billingCustomers.doc(customerId));
        await deleteQuery('billing_stripe_subscriptions', stripeSubscriptions.where('customer_id', '==', customerId));
      }

      // Dados de terceiros que citam a conta: o registro fica, sem identificar a pessoa.
      const mentions = (await auditMentions(uid)).filter((doc) => !doc.ref.path.startsWith(`users/${uid}/`));
      for (const doc of mentions) {
        await doc.ref.update({ 'details.target_uid': marker, 'details.target_email': '', 'details.target_deleted': true });
      }
      add('audit_logs_anonimizados', mentions.length);
      for (const name of SHARED_REFERENCE_COLLECTIONS) {
        const owned = await db.collection(name).where('owner_uid', '==', uid).get();
        for (const doc of owned.docs) await doc.ref.update({ owner_uid: marker, owner_email: '' });
        add(`${name}_anonimizados`, owned.size);
      }

      // Perfil e TODAS as subcolecoes, inclusive as que surgirem no futuro.
      Object.entries(await countUserTree(uid)).forEach(([name, total]) => add(name, total));
      await db.recursiveDelete(userDoc(uid));
      return counts;
    },
    async findAccountLeftovers(uid, { customerIds = [], phoneKeys = [] } = {}) {
      const leftovers = [];
      const check = async (name, promise) => {
        const result = await promise;
        const found = typeof result?.exists === 'boolean' ? result.exists : (result?.size || 0) > 0;
        if (found) leftovers.push(name);
      };
      Object.keys(await countUserTree(uid)).forEach((name) => leftovers.push(name));
      await Promise.all([
        check('user_onboarding', onboardingCol.doc(uid).get()),
        check('notification_settings', db.collection('notification_settings').doc(uid).get()),
        check('notification_settings', db.collection('notification_settings').doc(uid).collection('consent_events').limit(1).get()),
        check('legal_consents', db.collection('legal_consents').doc(uid).get()),
        check('legal_consents', db.collection('legal_consents').doc(uid).collection('events').limit(1).get()),
        check('notification_state', notificationState.doc(uid).get()),
        check('notification_deliveries', notificationDeliveries.where('uid', '==', uid).limit(1).get()),
        check('notification_messages', notificationMessages.where('uid', '==', uid).limit(1).get()),
        check('whatsapp_comp_access', compAccess.doc(uid).get()),
        check('beta_members', betaMembers.doc(uid).get()),
        check('feedback', feedbackCol.where('uid', '==', uid).limit(1).get()),
        check('account_tags', accountTags.doc(uid).get()),
        check('billing_subscriptions', subscriptions.doc(uid).get()),
        check('whatsapp_links', links.where('uid', '==', uid).limit(1).get()),
        check('whatsapp_link_codes', linkCodes.where('owner_uid', '==', uid).limit(1).get()),
        check('billing_customers', billingCustomers.where('uid', '==', uid).limit(1).get()),
        ...phoneKeys.map((key) => check('whatsapp_link_attempts', linkAttempts.doc(key).get())),
        ...customerIds.flatMap((id) => [
          check('billing_customers', billingCustomers.doc(id).get()),
          check('billing_stripe_subscriptions', stripeSubscriptions.where('customer_id', '==', id).limit(1).get())
        ]),
        ...SHARED_REFERENCE_COLLECTIONS.map((name) => check(name, db.collection(name).where('owner_uid', '==', uid).limit(1).get()))
      ]);
      if ((await auditMentions(uid)).length) leftovers.push('audit_logs');
      return [...new Set(leftovers)];
    },
    // --- Exportacao de dados (dataExport.js): tudo que e da conta, legivel. ---
    // Fica de fora so o que e seguranca/controle interno: codigos de vinculo, tentativas e eventos do Stripe.
    async exportAccountData(uid) {
      const docs = (snapshot) => snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      const withSub = async (ref, sub) => {
        const [main, children] = await Promise.all([readData(ref), ref.collection(sub).get()]);
        return { atual: main, historico: docs(children) };
      };
      const [profile, subcollections] = await Promise.all([readData(userDoc(uid)), userDoc(uid).listCollections()]);
      const conta = {};
      for (const sub of subcollections) conta[sub.id] = docs(await sub.get());
      const [onboarding, notificacoes, aceites, estadoAlertas, entregas, mensagens, vinculos, cortesia, assinatura, beta, feedbacks] = await Promise.all([
        readData(onboardingCol.doc(uid)),
        withSub(db.collection('notification_settings').doc(uid), 'consent_events'),
        withSub(db.collection('legal_consents').doc(uid), 'events'),
        readData(notificationState.doc(uid)),
        notificationDeliveries.where('uid', '==', uid).get(),
        notificationMessages.where('uid', '==', uid).get(),
        links.where('uid', '==', uid).get(),
        readData(compAccess.doc(uid)),
        readData(subscriptions.doc(uid)),
        readData(betaMembers.doc(uid)),
        feedbackCol.where('uid', '==', uid).get()
      ]);
      return {
        perfil: profile,
        dados_da_conta: conta,
        cadastro: onboarding,
        preferencias_de_notificacao: notificacoes,
        aceites_de_termos: aceites,
        alertas: { estado: estadoAlertas, entregas: docs(entregas), mensagens: docs(mensagens) },
        whatsapp: { vinculos: docs(vinculos), cortesia },
        assinatura,
        beta: beta,
        feedback: docs(feedbacks)
      };
    },
    async recordAccountDeletion(id, data) {
      await deletions.doc(id).set(data);
    },

    // --- Metricas do beta (admin, sob demanda) ---
    async collectBetaMetricsRows({ months = [] } = {}) {
      const [usersSnap, tagsSnap, membersSnap, linksSnap] = await Promise.all([
        db.collection('users').get(),
        accountTags.get(),
        betaMembers.get(),
        links.where('status', '==', 'active').get()
      ]);
      const tags = new Map(tagsSnap.docs.map((doc) => [doc.id, doc.data()]));
      const members = new Map(membersSnap.docs.map((doc) => [doc.id, doc.data()]));
      const linked = new Set(linksSnap.docs.map((doc) => doc.data().uid));
      return Promise.all(usersSnap.docs.map(async (doc) => {
        const uid = doc.id;
        const profile = doc.data();
        const [count, usage] = await Promise.all([
          records(uid).where('type', 'in', ['saida', 'entrada']).count().get().then((agg) => agg.data().count).catch(() => 0),
          months.length ? db.getAll(...months.map((month) => userDoc(uid).collection('usage').doc(month))).then((snaps) => snaps.filter((snap) => snap.exists).map((snap) => ({ month: snap.id, ...snap.data() }))) : []
        ]);
        return {
          uid,
          email: profile.email || '',
          status: profile.status || '',
          created_at: profile.created_at || '',
          last_login_at: profile.last_login_at || '',
          internal_test: tags.get(uid)?.internal_test === true,
          beta: members.get(uid) || null,
          linked: linked.has(uid),
          records: count,
          usage
        };
      }));
    },

    // --- Feedback do beta ---
    async createFeedback(data) {
      const ref = feedbackCol.doc();
      await ref.set(data);
      return ref.id;
    },
    // Devolve os ainda nao avisados e ja marca como avisados (o e-mail sai uma vez so).
    async takePendingFeedback({ limit = 20, now = new Date() } = {}) {
      const snapshot = await feedbackCol.where('notified', '==', false).limit(limit).get();
      if (snapshot.empty) return [];
      const batch = db.batch();
      snapshot.docs.forEach((doc) => batch.update(doc.ref, { notified: true, notified_at: now }));
      await batch.commit();
      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    },

    // Convite do beta: resgate atomico (cortesia com prazo + membro + uso do convite).
    async redeemBetaInvite({ uid, code, now }) {
      return db.runTransaction(async (tx) => {
        const [invite, member, comp, subscription, profile] = await Promise.all([
          tx.get(betaInvites.doc(code)),
          tx.get(betaMembers.doc(uid)),
          tx.get(compAccess.doc(uid)),
          tx.get(subscriptions.doc(uid)),
          tx.get(userDoc(uid))
        ]);
        const inviteData = invite.exists ? invite.data() : null;
        const decision = decideRedemption({
          invite: inviteData,
          member: member.exists ? member.data() : null,
          comp: comp.exists ? comp.data() : null,
          subscription: subscription.exists ? subscription.data() : null,
          profile: profile.exists ? profile.data() : null,
          now
        });
        if (!decision.ok) return decision;
        const label = String(inviteData.label || '').slice(0, 60);
        tx.set(compAccess.doc(uid), {
          uid,
          status: 'active',
          granted_by: 'beta_invite',
          granted_at: now,
          expires_at: decision.premiumUntil,
          note: `Convite beta${label ? `: ${label}` : ''}`.slice(0, 200)
        });
        tx.set(betaMembers.doc(uid), {
          uid,
          invite_code: code,
          label,
          joined_at: now.toISOString(),
          premium_until: decision.premiumUntil.toISOString()
        });
        tx.update(betaInvites.doc(code), { uses: Number(inviteData.uses || 0) + 1, last_used_at: now.toISOString() });
        return decision;
      });
    },

    async getWhatsAppAccess(uid) {
      const [comp, subscription] = await Promise.all([compAccess.doc(uid).get(), subscriptions.doc(uid).get()]);
      return {
        comp: comp.exists ? comp.data() : null,
        subscription: subscription.exists ? subscription.data() : null
      };
    },

    // --- Cobranca (Stripe), gravada so pelo servidor ---
    /**
     * Reserva o evento. Se ja existe uma reserva 'processing' mais antiga que staleBeforeIso
     * (o processo caiu no meio), assume de novo. Resultado: { created, reclaimed?, existing? }.
     */
    async reserveBillingEvent(eventId, data, { staleBeforeIso = '' } = {}) {
      return reserveOrReclaim(billingEvents.doc(eventId), data, staleBeforeIso, 'received_at');
    },
    async finishBillingEvent(eventId, patch) {
      await billingEvents.doc(eventId).set(patch, { merge: true });
    },
    async releaseBillingEvent(eventId) {
      await billingEvents.doc(eventId).delete();
    },
    // --- Mensagens recebidas do WhatsApp (deduplicacao), gravadas so pelo servidor ---
    async reserveInboundMessage(messageKey, data) {
      try {
        await inboundMessages.doc(messageKey).create(data);
        return { created: true };
      } catch (error) {
        if (error?.code === 6 || error?.code === 'already-exists') return { created: false };
        throw error;
      }
    },
    // Limpeza feita pela API (sem TTL no plano gratuito): so os vencidos, em lote limitado.
    async purgeExpiredInboundMessages({ before, limit }) {
      const snapshot = await inboundMessages.where('expires_at', '<', before).limit(limit).get();
      if (snapshot.empty || !snapshot.docs.length) return 0;
      return deleteRefs(snapshot.docs.map((doc) => doc.ref));
    },
    getBillingCustomer: (customerId) => readData(billingCustomers.doc(customerId)),
    async setBillingCustomer(customerId, data) {
      await billingCustomers.doc(customerId).set(data, { merge: true });
    },
    getStripeSubscription: (subscriptionId) => readData(stripeSubscriptions.doc(subscriptionId)),
    async saveStripeSubscription(subscriptionId, data) {
      await stripeSubscriptions.doc(subscriptionId).set(data, { merge: true });
    },
    getBillingSubscription: (uid) => readData(subscriptions.doc(uid)),
    getOnboarding: (uid) => readData(db.collection('user_onboarding').doc(uid)),
    getNotificationSettings: (uid) => readData(db.collection('notification_settings').doc(uid)),
    // --- Alertas automaticos (notificationService.js), gravados so pelo servidor ---
    async listNotificationRecipients({ limit = 200 } = {}) {
      const snapshot = await db.collection('notification_settings').where('whatsapp_consent', '==', 'granted').limit(limit).get();
      return snapshot.docs.map((doc) => ({ uid: doc.id, settings: doc.data() }));
    },
    async getActiveLinkByUid(uid) {
      const snapshot = await links.where('uid', '==', uid).where('status', '==', 'active').limit(1).get();
      return snapshot.empty ? null : snapshot.docs[0].data();
    },
    // Horario da ultima mensagem recebida: define a janela de 24h do WhatsApp.
    async touchLinkInbound(phone, nowIso) {
      try {
        await links.doc(phone).update({ last_inbound_at: nowIso });
      } catch (error) {
        if (error?.code !== 5 && error?.code !== 'not-found') throw error;
      }
    },
    getNotificationState: (uid) => readData(notificationState.doc(uid)),
    async setNotificationState(uid, data) {
      await notificationState.doc(uid).set(data, { merge: true });
    },
    async getNotificationDeliveries(ids) {
      if (!ids.length) return new Map();
      const snapshots = await db.getAll(...ids.map((id) => notificationDeliveries.doc(id)));
      return new Map(snapshots.filter((doc) => doc.exists).map((doc) => [doc.id, doc.data()]));
    },
    /** Reserva todas as chaves ou nenhuma (outro disparo pode estar reservando as mesmas). */
    async reserveNotificationDeliveries(entries) {
      return db.runTransaction(async (tx) => {
        const refs = entries.map((entry) => notificationDeliveries.doc(entry.id));
        const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
        if (snapshots.some((doc) => doc.exists)) return false;
        refs.forEach((ref, index) => tx.create(ref, entries[index].data));
        return true;
      });
    },
    async saveNotificationMessage(id, data) {
      await notificationMessages.doc(id).set(data);
    },
    getNotificationMessage: (id) => readData(notificationMessages.doc(id)),
    async finishNotificationMessage(id, deliveryIds, patch) {
      const batch = db.batch();
      batch.update(notificationMessages.doc(id), patch);
      deliveryIds.forEach((deliveryId) => batch.update(notificationDeliveries.doc(deliveryId), { status: 'sent', sent_at: patch.finished_at }));
      await batch.commit();
    },
    async failNotificationMessage(id, deliveryIds, patch) {
      const batch = db.batch();
      batch.update(notificationMessages.doc(id), patch);
      deliveryIds.forEach((deliveryId) => batch.delete(notificationDeliveries.doc(deliveryId)));
      await batch.commit();
    },
    /** Revogacao pelo WhatsApp: estado + registro no historico, juntos. */
    async revokeNotificationConsent(uid, { at, eventId }) {
      const ref = db.collection('notification_settings').doc(uid);
      const batch = db.batch();
      batch.set(ref, {
        uid,
        schema_version: 1,
        updated_at: at,
        whatsapp_consent: 'revoked',
        whatsapp_consent_version: 'whatsapp-alerts-v1',
        whatsapp_consent_source: 'whatsapp',
        whatsapp_consent_at: at,
        whatsapp_consent_event_id: eventId
      }, { merge: true });
      batch.create(ref.collection('consent_events').doc(eventId), { uid, action: 'revoked', version: 'whatsapp-alerts-v1', source: 'whatsapp', at });
      await batch.commit();
    },
    async purgeExpiredNotificationData({ before, limit }) {
      let total = 0;
      for (const collection of [notificationDeliveries, notificationMessages]) {
        const snapshot = await collection.where('expires_at', '<', before).limit(limit).get();
        if (!snapshot.empty) total += await deleteRefs(snapshot.docs.map((doc) => doc.ref));
      }
      return total;
    },
    async mergeBillingSubscription(uid, patch) {
      await subscriptions.doc(uid).set(patch, { merge: true });
    },
    /**
     * Lancamentos (saidas e entradas). Com `from` ('AAAA-MM'), le so o que tem
     * competencia/vencimento/data a partir desse mes e as contas ainda em aberto,
     * em vez do historico inteiro. Consultas de campo unico: sem indice composto.
     */
    async listFinanceRecords(uid, { from = '' } = {}) {
      const specs = buildRecentRecordQueries(from);
      if (specs[0].key === 'all') {
        const snapshot = await records(uid).where('type', 'in', ['saida', 'entrada']).get();
        return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
      }
      const snapshots = await Promise.all(specs.map((spec) => records(uid).where(spec.field, spec.op, spec.value).get()));
      return mergeRecordSets(snapshots.map((snapshot) => snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }))))
        .filter((record) => record.type === 'saida' || record.type === 'entrada');
    },
    /** Consumo do mes (usage.js): incrementos atomicos, cria o documento se nao existir. */
    async incrementUsage(uid, month, fields, updatedAt) {
      // Import tardio: os testes de unidade carregam este arquivo sem o firebase-admin instalado.
      const { FieldValue } = await import('firebase-admin/firestore');
      const data = { uid, month, updated_at: updatedAt };
      Object.entries(fields).forEach(([path, value]) => {
        const parts = path.split('.');
        let node = data;
        parts.slice(0, -1).forEach((part) => { node = node[part] ||= {}; });
        node[parts.at(-1)] = FieldValue.increment(value);
      });
      await userDoc(uid).collection('usage').doc(month).set(data, { merge: true });
    },
    async getUsage(uid, month) {
      return readData(userDoc(uid).collection('usage').doc(month));
    },
    async listBudgets(uid) {
      const snapshot = await db.collection('users').doc(uid).collection('budgets').get();
      return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
    },
    /** Le e grava o orcamento numa transacao: o Dashboard pode estar mudando o mesmo documento. */
    async saveBudget(uid, id, update) {
      const ref = db.collection('users').doc(uid).collection('budgets').doc(id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const next = update(snap.exists ? { ...snap.data(), id } : null);
        tx.set(ref, next);
        return next;
      });
    },
    /** Resumos mensais gravados pelo Dashboard (planejamento), de `from` a `to` ('AAAA-MM'). */
    async listMonthlySnapshots(uid, { from, to }) {
      const snapshot = await userDoc(uid).collection('monthly_snapshots')
        .where('competence', '>=', from)
        .where('competence', '<=', to)
        .get();
      return snapshot.docs.map((doc) => ({ ...doc.data(), competence: doc.id }));
    },
    /** Holerite: pessoas, historico salarial e horas extras da competencia (calculo do Dashboard). */
    async listPayrollRecords(uid, competence) {
      const [people, hours] = await Promise.all([
        records(uid).where('type', 'in', ['pessoa', 'salario_historico']).get(),
        records(uid).where('type', '==', 'controle_horas').where('competence', '==', competence).get()
      ]);
      const toRecords = (snapshot) => snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
      return [...toRecords(people), ...toRecords(hours)];
    },
    async listReferenceRecords(uid) {
      // Referencias globais (shared_macros/shared_categories) + pessoais do proprio usuario.
      const [macros, categories, personal] = await Promise.all([
        db.collection('shared_macros').get(),
        db.collection('shared_categories').get(),
        records(uid).where('type', 'in', ['macro', 'categoria']).get()
      ]);
      const toRecords = (snapshot, type) => snapshot.docs.map((doc) => ({ type, ...doc.data(), id: doc.id }));
      return [...toRecords(macros, 'macro'), ...toRecords(categories, 'categoria'), ...toRecords(personal)];
    },
    async getRecord(uid, id) {
      const snapshot = await records(uid).doc(id).get();
      return snapshot.exists ? { ...snapshot.data(), id: snapshot.id } : null;
    },
    // Com id fixo, criar de novo (retomada depois de queda) nao duplica o lancamento.
    async createRecord(uid, data, { id = '' } = {}) {
      const ref = id ? records(uid).doc(id) : records(uid).doc();
      try {
        await ref.create({ ...data, owner_uid: uid });
      } catch (error) {
        if (!(id && (error?.code === 6 || error?.code === 'already-exists'))) throw error;
      }
      return ref.id;
    },
    // Parcelamento: todas as parcelas num lote so (tudo ou nada). Ids fixos: numa retomada
    // o lote ja gravado e reconhecido (already-exists) e nada e duplicado.
    async createRecords(uid, items) {
      // Lote do Firestore aceita ate 500 escritas: fatura com parcelas futuras pode passar disso.
      for (let start = 0; start < items.length; start += 400) {
        const batch = db.batch();
        items.slice(start, start + 400).forEach(({ id, data }) => batch.create(records(uid).doc(id), { ...data, owner_uid: uid }));
        try {
          await batch.commit();
        } catch (error) {
          if (!(error?.code === 6 || error?.code === 'already-exists')) throw error;
        }
      }
      return items.map((item) => item.id);
    },
    async updateRecord(uid, id, patch) {
      await records(uid).doc(id).update(patch);
    },
    async savePendingAction(uid, id, data) {
      await pending(uid).doc(id).create(data);
    },
    async getPendingAction(uid, id) {
      const snapshot = await pending(uid).doc(id).get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async cancelPendingActions(uid, nowIso) {
      const snapshot = await pending(uid).where('status', '==', 'pending').get();
      await Promise.all(snapshot.docs.map((doc) => doc.ref.set({ status: 'cancelled', cancelled_at: nowIso }, { merge: true })));
    },
    async getLatestPendingAction(uid) {
      // Filtro simples por status (sem indice composto); poucas acoes pendentes por usuario.
      const snapshot = await pending(uid).where('status', '==', 'pending').get();
      const list = snapshot.docs.map((doc) => doc.data());
      list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return list[0] || null;
    },
    async updatePendingAction(uid, id, patch) {
      await pending(uid).doc(id).set(patch, { merge: true });
    },
    async reserveReceipt(uid, id, data, { staleBeforeIso = '' } = {}) {
      return reserveOrReclaim(receipts(uid).doc(id), data, staleBeforeIso, 'created_at');
    },
    async completeReceipt(uid, id, patch) {
      await receipts(uid).doc(id).set(patch, { merge: true });
    },
    async writeAudit(uid, entry) {
      await audits(uid).add(entry);
    },

    // --- Vinculo conta <-> WhatsApp (colecoes de topo, gravadas so pelo servidor) ---
    async getUserProfile(uid) {
      const snapshot = await userDoc(uid).get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async getActiveLinkByPhone(phone) {
      const snapshot = await links.doc(phone).get();
      if (!snapshot.exists) return null;
      const data = snapshot.data();
      return data.status === 'active' ? data : null;
    },
    async getLinkCode(codeId) {
      const snapshot = await linkCodes.doc(codeId).get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async getLinkAttempts(phoneKey) {
      const snapshot = await linkAttempts.doc(phoneKey).get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async saveLinkAttempts(phoneKey, data) {
      await linkAttempts.doc(phoneKey).set(data, { merge: true });
    },
    async clearLinkAttempts(phoneKey) {
      await linkAttempts.doc(phoneKey).delete();
    },
    /**
     * Consome o codigo e grava o vinculo numa transacao. Resultado:
     * 'linked' | 'already_linked' | 'code_invalid' | 'phone_taken'.
     */
    async completeLink({ codeId, phone, uid, chatwootAccountId, nowIso, nowMs }) {
      return db.runTransaction(async (tx) => {
        const codeRef = linkCodes.doc(codeId);
        const linkRef = links.doc(phone);
        const [codeSnap, linkSnap, ownLinks] = await Promise.all([
          tx.get(codeRef),
          tx.get(linkRef),
          tx.get(links.where('uid', '==', uid).where('status', '==', 'active'))
        ]);
        const code = codeSnap.exists ? codeSnap.data() : null;
        if (!code || code.status !== 'pending' || code.owner_uid !== uid || !(toMillis(code.expires_at) > nowMs)) return 'code_invalid';
        const existing = linkSnap.exists ? linkSnap.data() : null;
        if (existing && existing.status === 'active' && existing.uid !== uid) return 'phone_taken';

        tx.update(codeRef, { status: 'used', used_at: nowIso, used_by_phone_hash: hashPhone(phone) });
        if (existing && existing.status === 'active' && existing.uid === uid) {
          if (String(existing.chatwoot_account_id || '') !== chatwootAccountId) {
            tx.update(linkRef, { chatwoot_account_id: chatwootAccountId, updated_at: nowIso });
          }
          return 'already_linked';
        }
        ownLinks.docs
          .filter((doc) => doc.id !== phone)
          .forEach((doc) => tx.update(doc.ref, { status: 'revoked', revoked_at: nowIso, revoked_by: 'relink' }));
        tx.set(linkRef, {
          uid,
          telefone: phone,
          chatwoot_account_id: chatwootAccountId,
          status: 'active',
          linked_at: nowIso,
          link_method: 'whatsapp_code',
          schema_version: 1
        });
        return 'linked';
      });
    }
  };
}
