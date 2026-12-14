import { createAuthService, persistAuthSession, reauthenticateWithPassword, subscribeAuthState } from './auth.js';
import { createAccountDeletionService } from './accountDeletion.js';
import { createAuditService, installAuditGlobals } from './audit.js';
import { createDataSdkService } from './dataSdk.js';
import { normalizeHistoryWindowMonths } from '../core/recordsHistoryWindow.js';
import { createFirebaseService } from './firebase.js';
import { createUserAdminService } from './userAdmin.js';
import { createWhatsAppLinkService } from './whatsappLink.js';
import { createWhatsAppAccessService } from './whatsappAccess.js';
import { createAccountTagsService } from './accountTags.js';
import { createBetaInvitesService } from './betaInvites.js';
import { createFeedbackService } from './feedback.js';
import { installUserPreferencesRuntime } from './userPreferencesRuntime.js';
import { browserLocaleContext, suggestPreferences } from '../core/userPreferences.js';
import { createAccountOnboardingService, PLAN_CHOICE_STORAGE_KEY, validateSignupDetails } from './accountOnboarding.js';
import { createBillingCheckoutService } from './billingCheckout.js';
import { createBudgetService } from './budgets.js';
import { createMonthlySnapshotService } from './monthlySnapshots.js';
import { createNotificationSettingsService } from './notificationSettings.js';
import { createLegalConsentService } from './legalConsent.js';
import { createDataExportService } from './dataExport.js';
import { getLocale } from '../core/i18n.js';
import { createProfileAccessService } from './profileAccess.js';
import { getProfileAccessErrorMessage } from './profileAccessErrors.js';
import { captureError, captureMessage, clearUserContext, setUserContext } from './observability/index.js';

function setPlanChoicePending(target, pending) {
  try {
    if (pending) target.sessionStorage?.setItem(PLAN_CHOICE_STORAGE_KEY, '1');
    else target.sessionStorage?.removeItem(PLAN_CHOICE_STORAGE_KEY);
  } catch {
    // Sem sessionStorage a escolha de plano continua em Configuracoes.
  }
}

export function installFirebaseServices({ target = window, config } = {}) {
  const { auth, db, runtime } = createFirebaseService(config);
  const auditService = createAuditService({ auth, db, target });
  const dataServices = createDataSdkService({
    auth,
    db,
    target,
    auditService,
    // Meses de historico carregados ao abrir o app (0 = historico completo, modo antigo).
    historyWindowMonths: normalizeHistoryWindowMonths(import.meta.env?.VITE_FINANCE_HISTORY_WINDOW_MONTHS)
  });

  target.__financeDataServices = dataServices;
  target.__financeFirestoreDb = db;
  target.__financeFirebaseRuntime = Object.freeze({
    environment: runtime.environment,
    projectId: runtime.config.projectId,
    useEmulators: runtime.useEmulators,
    authEmulatorUrl: runtime.useEmulators ? String(import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_URL || '') : '',
    firestoreEmulatorHost: runtime.useEmulators ? String(import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || '') : '',
    firestoreEmulatorPort: runtime.useEmulators ? Number(import.meta.env.VITE_FIRESTORE_EMULATOR_PORT || 0) : 0
  });
  target.__financeRawDataSdk = dataServices.dataSdk;
  target.dataSdk = dataServices.dataSdk;
  target.financeHistoryWindow = dataServices.historyWindow;
  const authService = createAuthService(auth, auditService);
  target.userAdminSdk = createUserAdminService(db, auditService);
  target.whatsappLinkSdk = createWhatsAppLinkService(db);
  target.whatsappAccessSdk = createWhatsAppAccessService(db, auditService);
  // Alias neutro de canal para o painel de usuarios.
  target.assistantAccessSdk = target.whatsappAccessSdk;
  // Contas internas de teste (ficam fora das metricas do beta).
  target.accountTagsSdk = createAccountTagsService(db, auditService);
  target.__financeWhatsAppConfig = Object.freeze({
    botNumber: String(import.meta.env?.VITE_WHATSAPP_BOT_NUMBER || '').trim()
  });
  // Checkout/portal do Stripe criados pelo servidor (webhook publico do n8n -> whatsapp-api).
  target.billingCheckoutSdk = createBillingCheckoutService({
    endpoint: String(import.meta.env?.VITE_BILLING_API_URL || '').trim(),
    getIdToken: () => (auth.currentUser ? auth.currentUser.getIdToken() : Promise.reject(Object.assign(new Error('AUTH_INVALID'), { code: 'AUTH_INVALID' })))
  });
  // Convites do beta: admin cria/desativa; resgate vai pelo mesmo endpoint do checkout.
  target.betaInvitesSdk = createBetaInvitesService(db, { billing: target.billingCheckoutSdk, auditService });
  // Feedback/suporte do beta: gravado direto no Firestore (regras), aviso por e-mail via n8n.
  target.feedbackSdk = createFeedbackService(db, {
    getUser: () => auth.currentUser,
    context: () => target.financeApp?.feedbackContext?.() || {
      page: String(target.location?.hash || '').slice(0, 100),
      userAgent: String(target.navigator?.userAgent || '')
    }
  });
  // Exclusao definitiva de conta: mesmo endpoint do checkout, feita pelo servidor.
  target.accountDeletionSdk = createAccountDeletionService({
    endpoint: String(import.meta.env?.VITE_BILLING_API_URL || '').trim(),
    getIdToken: (forceRefresh = false) => (auth.currentUser ? auth.currentUser.getIdToken(forceRefresh) : Promise.reject(Object.assign(new Error('AUTH_INVALID'), { code: 'AUTH_INVALID' }))),
    reauthenticate: (password) => reauthenticateWithPassword(auth, password)
  });
  target.dataExportSdk = createDataExportService({
    endpoint: String(import.meta.env?.VITE_BILLING_API_URL || '').trim(),
    getIdToken: () => (auth.currentUser ? auth.currentUser.getIdToken() : Promise.reject(Object.assign(new Error('AUTH_INVALID'), { code: 'AUTH_INVALID' }))),
    getLocale,
    documentRef: target.document
  });
  const profileAccessService = createProfileAccessService({
    authService,
    userAdminService: target.userAdminSdk
  });
  target.accountOnboardingSdk = createAccountOnboardingService(db);
  target.budgetsSdk = createBudgetService(db);
  target.monthlySnapshotsSdk = createMonthlySnapshotService(db);
  target.notificationSettingsSdk = createNotificationSettingsService(db);
  target.legalConsentSdk = createLegalConsentService(db);
  // Moeda (e depois idioma/fuso) do usuario: aplicada a cada login, antes do primeiro render.
  installUserPreferencesRuntime(target);
  target.authSdk = {
    ...authService,
    validateSignupDetails,
    // Cria a conta e guarda pais/WhatsApp. Se essa gravacao falhar, a conta continua criada
    // e os dados podem ser completados depois (antes do checkout).
    signUp: (email, password, details = null) => {
      // Marca antes de criar a conta: o login pode liberar o acesso antes desta promessa terminar.
      setPlanChoicePending(target, true);
      const flow = (async () => {
        let credential;
        try {
          credential = await authService.signUp(email, password);
        } catch (error) {
          setPlanChoicePending(target, false);
          throw error;
        }
        if (details && credential?.user?.uid) {
          try {
            // Idioma e fuso sugeridos pelo navegador (o pais e o que a pessoa escolheu).
            // Ela pode trocar tudo depois em Configuracoes.
            const suggested = suggestPreferences({ ...browserLocaleContext(target), country: details.country, phone: details.whatsapp_phone });
            await target.accountOnboardingSdk.saveSignupDetails(credential.user.uid, { ...suggested, ...details });
          } catch (error) {
            captureError(error, { operation: 'auth.sign_up.onboarding_details' });
          }
        }
        if (details?.legal_accepted && credential?.user?.uid) {
          try {
            // Aceite dos Termos/Privacidade marcado no cadastro. Se falhar, o app pede de novo ao entrar.
            const { locale } = suggestPreferences({ ...browserLocaleContext(target), country: details.country, phone: details.whatsapp_phone });
            await target.legalConsentSdk.accept(credential.user.uid, { source: 'signup', locale });
          } catch (error) {
            captureError(error, { operation: 'auth.sign_up.legal_consent' });
          }
        }
        return credential;
      })();
      target.__financeSignupInFlight = flow;
      return flow;
    },
    loadProfileAccess: profileAccessService.load,
    getProfileAccessErrorMessage
  };
  installAuditGlobals(target, auditService);
  target.cloudLocalStorageSync = dataServices.cloudLocalStorageSync;
  target.firebaseBatchDeleteRecords = dataServices.batchDeleteRecords;

  persistAuthSession(auth).catch((error) => {
    captureError(error, { operation: 'auth.persist_session' });
    console.error('Erro ao persistir sessão', error?.code || error?.name || 'AUTH_SESSION_ERROR');
  });

  subscribeAuthState(auth, (user) => {
    if (!user) {
      clearUserContext();
      dataServices.cleanupOnSignOut();
    } else {
      setUserContext(user);
    }
    captureMessage(user ? 'auth.state.authenticated' : 'auth.state.signed_out', {
      operation: 'auth.state_change',
      authenticated: Boolean(user)
    });

    target.dispatchEvent(new CustomEvent('authStateChanged', {
      detail: user ? { uid: user.uid, email: user.email || '' } : null
    }));
  });

  target.dispatchEvent(new Event('firebasePronto'));

  return {
    auth,
    db,
    auditService,
    dataServices
  };
}
