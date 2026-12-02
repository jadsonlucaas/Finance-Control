import '../styles/app.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/sora/500.css';
import { endAppBoot, holdViewWhileLoading, installAppBoot } from './ui/shell/appBoot.js';
import '@fontsource/sora/600.css';
import '../styles/style.css';
import '../styles/shell.css';
import { installSignupSuggestions } from './ui/auth/signupSuggestions.js';
import { installLocale } from './ui/i18n/installLocale.js';
import { installHistoryWindowUi } from './ui/history/historyWindowUi.js';
import { installFinancialSelectorGlobals } from './application/selectors/financialSelectors.js';
import { createApplicationDependencies } from './application/dependencies/createApplicationDependencies.js';
import { createDefaultApplicationGateway } from './application/gateway/defaultApplicationGateway.js';
import { installImportPipelineGlobals } from './application/imports/importPipelineRuntime.js';
import {
  createCustomHolidayStore,
  createPlannerLocalEventStore
} from './application/planner/plannerLocalEventStore.js';
import { executeWithResilience } from './application/resilience/executeWithResilience.js';
import { normalizeLazyLoadError } from './application/resilience/errorNormalization.js';
import { installStaleBuildRecovery, recoverFromStaleBuild } from './application/resilience/staleBuildRecovery.js';
import { InMemoryErrorReporter } from './application/resilience/errorReporter.js';
import {
  createMutationAttemptContext,
  MUTATION_OUTCOME_STATE,
  payloadMatchesMutationAttempt,
  safeAttemptForStorage
} from './application/resilience/mutationAttemptContext.js';
import { ReconcileMutationAttempt } from './application/resilience/reconcileMutationAttempt.js';
import { createRetryPolicy } from './application/resilience/retryPolicy.js';
import { createPercentageRuleMaterializationRunner } from './application/useCases/percentageRuleMaterializationUseCases.js';
import { installMonthlyDetailSelectorGlobals } from './application/selectors/monthlyDetailSelectors.js';
import { loadLegacyClassicScripts } from './legacy/classicScripts.js';
import { installLooseEntriesSection } from './ui/entries/looseEntriesSection.js';
import { installGlobalBridge } from './legacy/globalBridge.js';
import { installLucideIconScheduler } from './legacy/iconScheduler.js';
import { installRecordHelperGlobals } from './legacy/recordHelpers.js';
import { installCloudMemoryStorage } from './legacy/storageSync.js';
import { installThemeGlobals } from './legacy/theme.js';
import { FinanceRepository } from './domain/FinanceRepository.js';
import { installAccountLifecycleGlobals } from './domain/accountLifecycle.js';
import { installRecordPayloadBuilderGlobals } from './domain/recordPayloads.js';
import { createTaxEngine, legacyTaxParameterRepository } from './domain/taxes.js';
import { createWorkSessionEngine } from './domain/hours.js';
import { createFirebaseDataProvider } from './services/data/providers/firebaseDataProvider.js';
import { installFinanceRecordMutationGlobals } from './services/financeRecordMutations.js';
import { installLocalVisualLibraries } from './services/localVisualLibraries.js';
import {
  captureError,
  getObservabilityState,
  initializeObservability,
  startTrace
} from './services/observability/index.js';
import { appState, installAppStateGlobals } from './state/appState.js';
import { installFinanceRecordIndexGlobals } from './state/financeRecordIndex.js';
import { installActionButtonGlobals } from './ui/components/actionButton.js';
import { installMetricCardGlobals } from './ui/components/metricCard.js';
import { installModalGlobals } from './ui/components/modal.js';
import { installCreateElementGlobals } from './ui/dom/createElement.js';
import { installLegacyEventBindings } from './ui/legacy-events.js';
import { installModalKeyboard } from './ui/modalKeyboard.js';
import { installSettingsPanelCards } from './ui/settings/settingsPanelCards.js';
import { installRecordFormReaderGlobals } from './ui/records/recordFormReader.js';
import { installRecordFormValidationGlobals } from './ui/records/recordFormValidation.js';
import { installRecordListRendererGlobals } from './ui/records/recordListRenderer.js';
import { installFinancialCrudControllers } from './ui/records/financialCrudControllerInstaller.js';
import { createResilienceViewPilots } from './ui/resilience/resiliencePilots.js';
import { installInitialTemplates } from './ui/templates/installInitialTemplates.js';
import { installAppShell } from './ui/shell/appShell.js';
import { installAppName } from './core/brand.js';
import { installAdvancedModules } from './ui/shell/advancedModules.js';
import { installLedgerSwitch } from './ui/shell/ledgerSwitch.js';
import { installEmptyStateActions } from './ui/components/emptyState.js';
import { installListFilters } from './ui/shell/listFilters.js';

function markBootstrap(name, target = globalThis) {
  try {
    if (!target.performance?.getEntriesByName?.(name, 'mark')?.length) target.performance?.mark?.(name);
  } catch {}
}

function scheduleFirstScreenReadyMark(target = globalThis) {
  const mark = () => markBootstrap('finance-first-screen-ready', target);
  target.requestAnimationFrame ? target.requestAnimationFrame(() => target.requestAnimationFrame(mark)) : mark();
}

markBootstrap('finance-app-entry-start');
initializeObservability();

// Application composition entry point for the modular migration.
// The current production app still runs from index.html. Keep bootstrap free of
// automatic side effects until the inline handlers are migrated safely.
export function bootstrapApp() {
  installAppBoot(globalThis);
  const bootstrapTrace = startTrace('app.bootstrap', { operation: 'app.bootstrap' });
  markBootstrap('finance-bridge-install-start');
  installInitialTemplates(document);
  installSignupSuggestions(globalThis);
  installLocale(globalThis);
  installLocalVisualLibraries(globalThis);
  globalThis.financeI18n?.registerChart?.(globalThis.Chart);
  installAppStateGlobals(globalThis, appState);
  FinanceRepository.setTarget(globalThis);
  installGlobalBridge(globalThis);
  installCloudMemoryStorage(globalThis);
  installPlannerStorageRuntime(globalThis);
  installLucideIconScheduler(globalThis);
  installThemeGlobals(globalThis);
  installAccountLifecycleGlobals(globalThis);
  installRecordHelperGlobals(globalThis);
  installFinanceRecordIndexGlobals(globalThis);
  installCreateElementGlobals(globalThis);
  installActionButtonGlobals(globalThis);
  installMetricCardGlobals(globalThis);
  installModalGlobals(globalThis);
  installRecordPayloadBuilderGlobals(globalThis);
  installFinanceRecordMutationGlobals(globalThis);
  installImportPipelineGlobals(globalThis);
  installLegacyEventBindings(globalThis);
  installModalKeyboard(globalThis);
  installSettingsPanelCards(globalThis);
  installAppShell(globalThis);
  installAppName(globalThis);
  installLedgerSwitch(globalThis);
  installEmptyStateActions(globalThis);
  installListFilters(globalThis);
  installAdvancedModules(globalThis);
  installHistoryWindowUi(globalThis);
  installRecordFormReaderGlobals(globalThis);
  installRecordFormValidationGlobals(globalThis);
  installRecordListRendererGlobals(globalThis);
  installImportacaoLazyLoader(globalThis);
  installStaleBuildRecovery(globalThis);
  installFinancialSelectorGlobals(globalThis);
  installMonthlyDetailSelectorGlobals(globalThis);
  globalThis.lucide?.createIcons?.();

  globalThis.financeRepository = FinanceRepository;
  loadLegacyClassicScripts(globalThis)
    .then(() => {
      installHourControlLazyLoader(globalThis);
      installParcelamentosLazyLoader(globalThis);
      installBudgetsLazyLoader(globalThis);
      installPlannerLazyLoader(globalThis);
      installSettingsLazyLoader(globalThis);
      installReportExportLazyLoader(globalThis);
      installLooseEntriesSection(globalThis);
      markBootstrap('finance-shell-ready');
      scheduleFirstScreenReadyMark(globalThis);
      return installFirebaseServicesWhenReady(globalThis)
        .then((services) => {
          markBootstrap('finance-bootstrap-complete');
          bootstrapTrace.finish('ok', { observability_provider: getObservabilityState().provider });
          return services;
        });
    })
    .catch((error) => {
      endAppBoot(globalThis);
      bootstrapTrace.finish('error', { stage: 'legacy_or_firebase' });
      recoverFromStaleBuild(error, globalThis);
      const normalized = normalizeLazyLoadError(error, { operation: 'bootstrap_legacy' });
      globalThis.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'bootstrap_legacy' });
      console.error('Falha ao inicializar legado', normalized.code);
    });

  return {
    status: 'legacy-compatible-build-ready'
  };
}

function normalizeTabName(tab = '') {
  return String(tab || '').replace(/^#?\//, '');
}

function isHourControlRoute(target = globalThis) {
  return normalizeTabName(target.location?.hash || '') === 'controle-horas'
    || normalizeTabName(target.currentTab || '') === 'controle-horas';
}

export function installHourControlLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.hourControlActiveUi?.installed) return target.financeApp?.hourControlActiveUi;

  const app = target.financeApp || {};
  target.financeApp = app;
  const state = app.hourControlActiveUi || {};
  app.hourControlActiveUi = state;
  state.installed = true;
  app.hourControlActiveUiLoader = app.hourControlActiveUiLoader || (() => import('./ui/hours/loadHourControlActiveUi.js'));

  const loadActiveUi = async () => {
    if (target.saveHourControlRecord?.__financeModernHourControl === true) {
      return { installed: true, alreadyInstalled: true };
    }
    if (state.promise) return state.promise;

    state.promise = app.hourControlActiveUiLoader()
      .then((module) => module.loadAndInstallHourControlActiveUi(target))
      .then((result) => {
        target.dispatchEvent?.(new CustomEvent('financeHourControlActiveUiReady', { detail: { installed: Boolean(result) } }));
        return result;
      })
      .catch((error) => {
        state.promise = null;
        recoverFromStaleBuild(error, target);
        const normalized = normalizeLazyLoadError(error, { operation: 'hour_control_active_ui' });
        target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'hour_control_active_ui' });
        target.showToast?.('Nao foi possivel carregar Controle de Horas. Tente novamente.', true);
        throw normalized;
      });

    return state.promise;
  };

  app.loadHourControlActiveUi = loadActiveUi;

  const renderAfterLoad = () => loadActiveUi()
    .then(() => {
      if (isHourControlRoute(target)) target.renderControleHoras?.();
    })
    .catch(() => {});

  const previousSwitchTab = target.switchTab;
  if (typeof previousSwitchTab === 'function') {
    target.switchTab = function switchTabWithHourControlLazyLoad(tab, options = {}) {
      const result = previousSwitchTab.call(this, tab, options);
      if (normalizeTabName(tab) === 'controle-horas' && options.fromRouter) renderAfterLoad();
      return result;
    };
  }

  if (isHourControlRoute(target)) renderAfterLoad();
  return state;
}

function isParcelamentosRoute(target = globalThis) {
  return normalizeTabName(target.location?.hash || '') === 'parcelamentos'
    || normalizeTabName(target.currentTab || '') === 'parcelamentos';
}

function isImportacaoRoute(target = globalThis) {
  return normalizeTabName(target.location?.hash || '') === 'importacao'
    || normalizeTabName(target.currentTab || '') === 'importacao';
}

export function installReportExportLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.reportExportActiveUi?.loaderInstalled) return target.financeApp?.reportExportActiveUi;

  const app = target.financeApp || {};
  target.financeApp = app;
  const state = app.reportExportActiveUi || {};
  app.reportExportActiveUi = state;
  state.loaderInstalled = true;
  app.reportExportActiveUiLoader = app.reportExportActiveUiLoader || (() => import('./ui/reports/loadReportExportActiveUi.js'));

  const previousExportPDF = target.exportPDF;
  const loadActiveUi = () => {
    state.promise = state.promise || app.reportExportActiveUiLoader()
      .then((module) => module.loadAndInstallReportExportActiveUi(target))
      .then((result) => {
        state.controller = result?.controller || state.controller;
        state.installed = true;
        return result;
      })
      .catch((error) => {
        state.promise = null;
        recoverFromStaleBuild(error, target);
        const normalized = normalizeLazyLoadError(error, { operation: 'report_export_active_ui' });
        target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'report_export_active_ui' });
        target.showToast?.('Nao foi possivel carregar Relatorio PDF. Tente novamente.', true);
        throw normalized;
      });
    return state.promise;
  };

  app.loadReportExportActiveUi = loadActiveUi;

  target.exportPDF = function exportPDFLazyBridge(...args) {
    return loadActiveUi()
      .then(() => target.exportPDF?.(...args))
      .catch(() => (typeof previousExportPDF === 'function' ? previousExportPDF.apply(this, args) : null));
  };
  Object.defineProperty(target.exportPDF, '__financeReportExportLazyPlaceholder', { value: true });
  return state;
}

export function installImportacaoLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.importActiveUi?.loaderInstalled) return target.financeApp?.importActiveUi;

  const app = target.financeApp || {};
  target.financeApp = app;
  const state = app.importActiveUi || {};
  app.importActiveUi = state;
  state.loaderInstalled = true;
  app.importActiveUiLoader = app.importActiveUiLoader || (() => import('./ui/imports/loadImportActiveUi.js'));

  const loadActiveUi = () => {
    state.promise = state.promise || app.importActiveUiLoader()
      .then((module) => module.loadAndInstallImportActiveUi(target))
      .then((result) => {
        state.controller = result?.controller || state.controller;
        state.installed = true;
        return result;
      })
      .catch((error) => {
        state.promise = null;
        recoverFromStaleBuild(error, target);
        const normalized = normalizeLazyLoadError(error, { operation: 'import_active_ui' });
        target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'import_active_ui' });
        target.showToast?.('Nao foi possivel carregar Importacao. Tente novamente.', true);
        throw normalized;
      });
    return state.promise;
  };

  app.loadImportActiveUi = loadActiveUi;

  target.renderImportacao = function renderImportacaoLazyPlaceholder(...args) {
    return loadActiveUi()
      .then(() => target.renderImportacao?.(...args))
      .catch(() => null);
  };
  Object.defineProperty(target.renderImportacao, '__financeImportLazyPlaceholder', { value: true });

  if (isImportacaoRoute(target)) loadActiveUi().then(() => target.renderImportacao?.()).catch(() => {});
  return state;
}

function isSettingsRoute(target = globalThis) {
  return normalizeTabName(target.location?.hash || '') === 'configuracoes'
    || normalizeTabName(target.currentTab || '') === 'configuracoes';
}

// Secoes de canais (vinculo de WhatsApp) ficam fora dos modulos centrais de
// Configuracoes, como exige `settings-modernization:check`, e sao instaladas logo
// depois deles. Falha aqui nunca derruba o restante de Configuracoes.
async function loadChannelSettings(target = globalThis) {
  const app = target.financeApp || {};
  const loader = app.channelSettingsLoader
    || (() => import('./ui/whatsapp/loadWhatsAppLinkActiveUi.js')
      .then((module) => module.loadAndInstallWhatsAppLinkActiveUi(target)));
  let accountDeletion;
  try {
    const module = await (app.accountDeletionUiLoader || (() => import('./ui/account/accountDeletionUi.js')))();
    accountDeletion = module.installAccountDeletionUi(target);
  } catch (error) {
    target.financeApp?.resilience?.errorReporter?.report?.({ error, operation: 'account_deletion_ui' });
    accountDeletion = { installed: false, reason: 'ACCOUNT_DELETION_LOAD_FAILED' };
  }
  let userPreferences;
  try {
    const module = await (app.userPreferencesUiLoader || (() => import('./ui/account/userPreferencesUi.js')))();
    userPreferences = module.installUserPreferencesUi(target);
  } catch (error) {
    target.financeApp?.resilience?.errorReporter?.report?.({ error, operation: 'user_preferences_ui' });
    userPreferences = { installed: false, reason: 'USER_PREFERENCES_LOAD_FAILED' };
  }
  let notificationSettings;
  try {
    const module = await (app.notificationSettingsUiLoader || (() => import('./ui/account/notificationSettingsUi.js')))();
    notificationSettings = module.installNotificationSettingsUi(target);
  } catch (error) {
    target.financeApp?.resilience?.errorReporter?.report?.({ error, operation: 'notification_settings_ui' });
    notificationSettings = { installed: false, reason: 'NOTIFICATION_SETTINGS_LOAD_FAILED' };
  }
  let privacy;
  try {
    const module = await (app.privacyUiLoader || (() => import('./ui/account/privacyUi.js')))();
    privacy = module.installPrivacyUi(target);
  } catch (error) {
    target.financeApp?.resilience?.errorReporter?.report?.({ error, operation: 'privacy_ui' });
    privacy = { installed: false, reason: 'PRIVACY_LOAD_FAILED' };
  }
  try {
    return { whatsappLink: await loader(), accountDeletion, userPreferences, notificationSettings, privacy };
  } catch (error) {
    target.financeApp?.resilience?.errorReporter?.report?.({ error, operation: 'channel_settings_ui' });
    return { whatsappLink: { installed: false, reason: 'CHANNEL_SETTINGS_LOAD_FAILED' }, accountDeletion, userPreferences, notificationSettings, privacy };
  }
}

export function installSettingsLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.settingsActiveUi?.loaderInstalled) return target.financeApp?.settingsActiveUi;

  const app = target.financeApp || {};
  target.financeApp = app;
  const state = app.settingsActiveUi || {};
  app.settingsActiveUi = state;
  state.loaderInstalled = true;
  app.settingsActiveUiLoader = app.settingsActiveUiLoader || (() => import('./ui/settings/loadSettingsActiveUi.js'));

  const previousRenderConfiguracoes = target.renderConfiguracoes;
  const loadActiveUi = () => {
    state.promise = state.promise || app.settingsActiveUiLoader()
      .then((module) => module.loadAndInstallSettingsActiveUi(target))
      .then(async (result) => {
        state.controller = result?.controller || state.controller;
        state.installed = true;
        const channelSettings = await loadChannelSettings(target);
        return { ...result, ...channelSettings };
      })
      .catch((error) => {
        state.promise = null;
        recoverFromStaleBuild(error, target);
        const normalized = normalizeLazyLoadError(error, { operation: 'settings_active_ui' });
        target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'settings_active_ui' });
        target.showToast?.('Nao foi possivel carregar Configuracoes. Tente novamente.', true);
        throw normalized;
      });
    return state.promise;
  };

  app.loadSettingsActiveUi = loadActiveUi;

  target.renderConfiguracoes = function renderConfiguracoesLazyPlaceholder(...args) {
    // Na primeira abertura a tela espera o modulo e o painel de INSS/IRRF (que entra no topo),
    // em vez de aparecer pela metade e "pular" quando ele chega.
    const release = holdViewWhileLoading(target, 'view-configuracoes');
    return loadActiveUi()
      .then(() => target.renderConfiguracoes?.(...args))
      .catch(() => (typeof previousRenderConfiguracoes === 'function' ? previousRenderConfiguracoes.apply(this, args) : null))
      .finally(release);
  };
  Object.defineProperty(target.renderConfiguracoes, '__financeSettingsLazyPlaceholder', { value: true });

  if (isSettingsRoute(target)) loadActiveUi().then(() => target.renderConfiguracoes?.()).catch(() => {});
  return state;
}

function isBudgetsRoute(target = globalThis) {
  return normalizeTabName(target.location?.hash || '') === 'orcamentos'
    || normalizeTabName(target.currentTab || '') === 'orcamentos';
}

// Tela de Orcamentos: o modulo so e baixado quando a aba e aberta.
export function installBudgetsLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.budgetsLoader?.installed) return target.financeApp?.budgetsLoader;
  const app = target.financeApp || {};
  target.financeApp = app;
  const state = { installed: true, promise: null };
  app.budgetsLoader = state;
  const loader = app.budgetsUiLoader || (() => import('./ui/budgets/budgetsUi.js'));

  const load = () => {
    if (!state.promise) {
      state.promise = loader()
        .then((module) => module.installBudgetsUi(target))
        .catch((error) => {
          state.promise = null;
          recoverFromStaleBuild(error, target);
          const normalized = normalizeLazyLoadError(error, { operation: 'budgets_ui' });
          target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'budgets_ui' });
          target.showToast?.('Nao foi possivel carregar Orcamentos. Tente novamente.', true);
          throw normalized;
        });
    }
    return state.promise;
  };

  const placeholder = function renderOrcamentosLazyPlaceholder() {
    load().then(() => {
      if (target.renderOrcamentos !== placeholder && isBudgetsRoute(target)) target.renderOrcamentos?.();
    }).catch(() => {});
  };
  if (typeof target.renderOrcamentos !== 'function') target.renderOrcamentos = placeholder;
  state.load = load;
  if (isBudgetsRoute(target)) placeholder();
  return state;
}

export function installParcelamentosRenderer(target = globalThis) {
  return import('./ui/records/parcelamentosRenderer.js')
    .then((module) => module.installParcelamentosRenderer(target));
}

export function installParcelamentosLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.parcelamentosRenderer?.installed) return target.financeApp?.parcelamentosRenderer;

  const app = target.financeApp || {};
  target.financeApp = app;
  const state = app.parcelamentosRenderer || {};
  app.parcelamentosRenderer = state;
  state.installed = true;
  app.parcelamentosRendererLoader = app.parcelamentosRendererLoader || (() => import('./ui/records/parcelamentosRenderer.js'));

  const loadRenderer = async () => {
    if (typeof target.renderParcelamentos === 'function' && target.renderParcelamentos.__financeLazyPlaceholder !== true) {
      return { installed: true, alreadyInstalled: true };
    }
    if (state.promise) return state.promise;

    state.promise = app.parcelamentosRendererLoader()
      .then((module) => module.installParcelamentosRenderer(target))
      .catch((error) => {
        state.promise = null;
        recoverFromStaleBuild(error, target);
        const normalized = normalizeLazyLoadError(error, { operation: 'parcelamentos_renderer' });
        target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'parcelamentos_renderer' });
        target.showToast?.('Nao foi possivel carregar Parcelamentos. Tente novamente.', true);
        throw normalized;
      });
    return state.promise;
  };

  app.loadParcelamentosRenderer = loadRenderer;

  const renderAfterLoad = () => loadRenderer()
    .then(() => {
      if (isParcelamentosRoute(target)) target.renderParcelamentos?.();
    })
    .catch(() => {});

  if (typeof target.renderParcelamentos !== 'function') {
    target.renderParcelamentos = function renderParcelamentosLazyPlaceholder() {
      renderAfterLoad();
    };
    Object.defineProperty(target.renderParcelamentos, '__financeLazyPlaceholder', { value: true });
  }

  const previousSwitchTab = target.switchTab;
  if (typeof previousSwitchTab === 'function') {
    target.switchTab = function switchTabWithParcelamentosLazyLoad(tab, options = {}) {
      const result = previousSwitchTab.call(this, tab, options);
      if (normalizeTabName(tab) === 'parcelamentos' && options.fromRouter) renderAfterLoad();
      return result;
    };
  }

  if (isParcelamentosRoute(target)) renderAfterLoad();
  return state;
}

export function installPlannerLazyLoader(target = globalThis) {
  if (!target || target.financeApp?.plannerActiveUi?.loaderInstalled) return target.financeApp?.plannerActiveUi;

  const app = target.financeApp || {};
  target.financeApp = app;
  const state = app.plannerActiveUi || {};
  app.plannerActiveUi = state;
  state.loaderInstalled = true;
  app.plannerActiveUiLoader = app.plannerActiveUiLoader || (() => import('./ui/planner/loadPlannerActiveUi.js'));

  const loadActiveUi = async () => {
    if (target.openPlannerModal?.__financeModernPlanner === true && state.controller) {
      return { installed: true, alreadyInstalled: true };
    }
    if (state.promise) return state.promise;

    state.promise = app.plannerActiveUiLoader()
      .then((module) => module.loadAndInstallPlannerActiveUi(target, {
        ownerProvider: createPlannerOwnerProvider(target),
        localEventStore: target.financeApp?.plannerStorage?.localEventStore,
        financialActions: createPlannerFinancialActions(target),
        readSource: createPlannerReadSource(target),
        // Resumo do mes no Planner usa as mesmas regras do Dashboard (entradas consolidadas).
        monthSummary: async (month) => (await import('./ui/dashboard/dashboardData.js')).getDashboardMonthTotals(month)
      }))
      .then((result) => {
        state.controller = result?.controller || state.controller;
        state.installed = true;
        return result;
      })
      .catch((error) => {
        state.promise = null;
        recoverFromStaleBuild(error, target);
        const normalized = normalizeLazyLoadError(error, { operation: 'planner_active_ui' });
        target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'planner_active_ui' });
        target.showToast?.('Nao foi possivel carregar o Planner. Tente novamente.', true);
        throw normalized;
      });
    return state.promise;
  };

  app.loadPlannerActiveUi = loadActiveUi;

  const previousOpenPlannerModal = target.openPlannerModal;
  target.openPlannerModal = function openPlannerModalLazyPlaceholder(...args) {
    return loadActiveUi()
      .then(() => target.openPlannerModal?.(...args))
      .catch(() => {
        if (typeof previousOpenPlannerModal === 'function') return previousOpenPlannerModal.apply(this, args);
        return null;
      });
  };
  Object.defineProperty(target.openPlannerModal, '__financePlannerLazyPlaceholder', { value: true });

  return state;
}

function createPlannerOwnerProvider(target = globalThis) {
  return () => target.currentUser?.uid
    || target.auth?.currentUser?.uid
    || target.authSdk?.getCurrentUser?.()?.uid
    || target.currentUserProfile?.uid
    || '';
}

function createPlannerAuthContext(target = globalThis) {
  const uid = createPlannerOwnerProvider(target)();
  const profile = target.currentUserProfile || {};
  const role = target.currentUserRole || profile.role || 'user';
  return {
    actorUid: uid,
    uid,
    actorType: role === 'admin' ? 'admin' : 'user',
    role,
    accountStatus: target.currentAccountStatus || profile.status || 'active',
    ownerUid: uid,
    permissions: target.currentUserPermissions || profile.permissions || []
  };
}

function createPlannerReadSource(target = globalThis) {
  const repository = target.financeApp?.applicationDependencies?.repositories?.financeRecords;
  return {
    read: async () => {
      if (repository?.list) {
        const result = await repository.list({}, createPlannerAuthContext(target));
        return { records: result.items || result.data || [] };
      }
      return { records: Array.isArray(target.allRecords) ? target.allRecords : [] };
    },
    subscribe: repository?.subscribe
      ? (query, onChange) => repository.subscribe(query || {}, (payload = {}) => onChange({ records: payload.items || payload.records || [] }))
      : null
  };
}

function createPlannerFinancialActions(target = globalThis) {
  // Mesmo caminho do resto do app: tenta o gateway e, se ele nao estiver disponivel,
  // grava direto pelo financeRecordMutations com o registro original (options.record).
  const mutations = () => target.financeRecordMutations;
  const quiet = { successMessage: '', errorMessage: '', uncertainMessage: '' };
  const withFallback = (options = {}, buildFallback) => ({
    ...options,
    ...quiet,
    fallback: options.record && mutations() ? () => buildFallback(options.record) : undefined
  });
  return {
    updateExpense: (input, options) => target.financeApp?.financialCrud?.updateExpense?.(input, options),
    markExpenseAsPaid: (input, options = {}) => target.financeApp?.financialCrud?.markExpenseAsPaid?.(input, withFallback(options,
      (record) => mutations().updateRecord(mutations().buildPaidToggleRecord(record)))),
    archiveExpense: (input, options = {}) => target.financeApp?.financialCrud?.archiveExpense?.(input, withFallback(options,
      (record) => mutations().updateRecord(mutations().buildArchiveToggleRecord(record, { isArchivedRecord: target.isArchivedRecord })))),
    deleteExpense: (input, options = {}) => target.financeApp?.financialCrud?.deleteExpense?.(input, withFallback(options,
      (record) => mutations().deleteRecord(record)))
  };
}

function installPlannerStorageRuntime(target = globalThis) {
  if (!target?.localStorage || target.financeApp?.plannerStorage?.installed) return target.financeApp?.plannerStorage;
  const holidayStore = createCustomHolidayStore({ storage: target.localStorage });
  const localEventStore = createPlannerLocalEventStore({ storage: target.localStorage, holidayStore });
  const ownerProvider = createPlannerOwnerProvider(target);
  target.financeApp = target.financeApp || {};
  target.financeApp.plannerStorage = {
    installed: true,
    holidayStore,
    localEventStore,
    ownerProvider,
    listOwnerEvents: () => {
      try {
        return localEventStore.list({ ownerUid: ownerProvider() });
      } catch {
        return [];
      }
    },
    listOwnerHolidayDates: () => {
      try {
        return holidayStore.list({ ownerUid: ownerProvider() });
      } catch {
        return [];
      }
    },
    resetPlannerView: () => {
      target.financeApp?.plannerActiveUi?.controller?.destroy?.();
      const modal = target.document?.getElementById?.('planner-modal');
      modal?.classList?.add?.('hidden');
    }
  };
  return target.financeApp.plannerStorage;
}

// Escolha de plano (apos o cadastro) e volta do Stripe. Falha aqui nao derruba o app.
function installPlanChooserLater(target = globalThis) {
  Promise.all([import('./ui/billing/planChooserUi.js'), import('./ui/billing/planGate.js'), import('./ui/legal/legalConsentGate.js'), import('./ui/dashboard/gettingStarted.js'), import('./ui/feedback/feedbackUi.js')])
    .then(([chooser, gate, legal, gettingStarted, feedback]) => {
      legal.installLegalConsentGate(target);
      chooser.installPlanChooser(target);
      gate.installPlanGate(target);
      gettingStarted.installGettingStarted(target);
      feedback.installFeedbackUi(target);
    })
    .catch((error) => {
      target.financeApp?.resilience?.errorReporter?.report?.({ error, operation: 'plan_chooser_ui' });
    });
}

export async function installFirebaseServicesWhenReady(target = globalThis) {
  if (target.__financeFirebaseServicesInstalled) return target.__financeFirebaseServicesPromise;

  target.__financeFirebaseServicesInstalled = true;
  const firebaseTrace = startTrace('firebase.initialize', { operation: 'firebase.initialize' });
  markBootstrap('finance-auth-init-start', target);
  target.__financeFirebaseServicesPromise = (target.__financeFirebaseServicesModulePromise || import('./services/installFirebaseServices.js'))
    .then(({ installFirebaseServices }) => {
      const services = installFirebaseServices({ target });
      installPlanChooserLater(target);
      const rawDataSdk = target.__financeRawDataSdk || target.dataSdk;
      FinanceRepository.setTarget(target);
      FinanceRepository.setDataProvider(createFirebaseDataProvider(rawDataSdk));
      target.__financeRawDataSdk = rawDataSdk;
      target.dataSdk = FinanceRepository.createLegacySdkProxy(target);
      target.financeRepository = FinanceRepository;
      markBootstrap('finance-auth-init-end', target);
      firebaseTrace.finish('ok', {
        environment: target.__financeFirebaseRuntime?.environment || 'unknown',
        use_emulators: Boolean(target.__financeFirebaseRuntime?.useEmulators)
      });
      return services;
    })
    .catch((error) => {
      target.__financeFirebaseServicesInstalled = false;
      firebaseTrace.finish('error', { stage: 'install_services' });
      markBootstrap('finance-auth-init-end', target);
      recoverFromStaleBuild(error, target);
      const normalized = normalizeLazyLoadError(error, { operation: 'install_firebase_services' });
      target.financeApp?.resilience?.errorReporter?.report?.({ error: normalized, operation: 'install_firebase_services' });
      console.error('Erro ao carregar servicos Firebase', normalized.code);
      throw normalized;
    });

  return target.__financeFirebaseServicesPromise;
}

export function installCoreGlobals(target = globalThis) {
  return installGlobalBridge(target);
}

export { installLocalVisualLibraries };

if (typeof window !== 'undefined') {
  const taxEngine = createTaxEngine(legacyTaxParameterRepository);
  const workSessionEngine = createWorkSessionEngine();
  const resilienceErrorReporter = new InMemoryErrorReporter({
    onReport(event) {
      captureError(new Error(event.error?.message || event.code || 'APPLICATION_ERROR'), {
        operation: event.operation || 'application',
        correlation_id: event.correlationId || '',
        error_code: event.code || '',
        category: event.category || '',
        severity: event.severity || ''
      });
    }
  });
  const resilienceViewPilots = createResilienceViewPilots();
  const applicationDependencies = createApplicationDependencies({
    mode: 'web',
    target: window,
    financeRecordDataSdk: FinanceRepository,
    errorReporter: resilienceErrorReporter
  });
  const applicationGateway = createDefaultApplicationGateway({ dependencies: applicationDependencies });
  const percentageRuleMaterializationRunner = createPercentageRuleMaterializationRunner(applicationDependencies);
  window.financeApp = {
    bootstrapApp,
    appState,
    applicationDependencies,
    applicationGateway,
    percentageRuleMaterializationRunner,
    taxEngine,
    workSessionEngine,
    legacyTaxParameterRepository,
    resilience: {
      errorReporter: resilienceErrorReporter,
      observability: {
        captureError,
        getState: getObservabilityState,
        startTrace
      },
      connectivity: applicationDependencies.services.connectivity,
      viewStates: resilienceViewPilots,
      executeWithResilience,
      createRetryPolicy,
      createMutationAttemptContext,
      payloadMatchesMutationAttempt,
      safeAttemptForStorage,
      ReconcileMutationAttempt,
      MUTATION_OUTCOME_STATE
    },
    installInitialTemplates,
    loadLegacyClassicScripts,
    installLocalVisualLibraries,
    installAppStateGlobals,
    installGlobalBridge,
    installCloudMemoryStorage,
    installLucideIconScheduler,
    installRecordHelperGlobals,
    installFinanceRecordIndexGlobals,
    installRecordPayloadBuilderGlobals,
    installFinanceRecordMutationGlobals,
    installImportPipelineGlobals,
    installRecordFormReaderGlobals,
    installRecordFormValidationGlobals,
    installRecordListRendererGlobals,
    installImportacaoLazyLoader,
    installReportExportLazyLoader,
    installFinancialSelectorGlobals,
    installMonthlyDetailSelectorGlobals,
    createApplicationDependencies,
    createDefaultApplicationGateway,
    installThemeGlobals,
    installAccountLifecycleGlobals,
    installCreateElementGlobals,
    installActionButtonGlobals,
    installMetricCardGlobals,
    installModalGlobals,
    createFirebaseDataProvider,
    FinanceRepository,
    installFirebaseServicesWhenReady,
    installCoreGlobals
  };
  installFinancialCrudControllers(window);
  bootstrapApp();
}
