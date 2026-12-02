import { describe, expect, it, vi } from 'vitest';
import {
  STALE_BUILD_RELOAD_INTERVAL_MS,
  installStaleBuildRecovery,
  isStaleBuildError,
  recoverFromStaleBuild
} from '../../src/application/resilience/staleBuildRecovery.js';

function fakeWindow({ storage = new Map(), storageThrows = false } = {}) {
  const listeners = {};
  return {
    location: { reload: vi.fn() },
    sessionStorage: {
      getItem: (key) => { if (storageThrows) throw new Error('blocked'); return storage.has(key) ? storage.get(key) : null; },
      setItem: (key, value) => { if (storageThrows) throw new Error('blocked'); storage.set(key, value); }
    },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    listeners
  };
}

const chromeError = new TypeError('Failed to fetch dynamically imported module: https://app.example/assets/budgetsUi-abc123.js');

describe('isStaleBuildError', () => {
  it('reconhece falhas de import dos navegadores', () => {
    expect(isStaleBuildError(chromeError)).toBe(true);
    expect(isStaleBuildError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isStaleBuildError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleBuildError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true);
  });

  it('olha a causa de erros ja normalizados', () => {
    expect(isStaleBuildError({ message: 'LAZY_LOAD_FAILED', cause: chromeError })).toBe(true);
  });

  it('ignora outros erros', () => {
    expect(isStaleBuildError(new Error('permission-denied'))).toBe(false);
    expect(isStaleBuildError(null)).toBe(false);
  });
});

describe('recoverFromStaleBuild', () => {
  it('recarrega uma vez e nao entra em loop', () => {
    const target = fakeWindow();
    let now = 1_000_000;
    expect(recoverFromStaleBuild(chromeError, target, { now: () => now })).toBe(true);
    expect(target.location.reload).toHaveBeenCalledTimes(1);
    now += 5_000;
    expect(recoverFromStaleBuild(chromeError, target, { now: () => now })).toBe(false);
    now += STALE_BUILD_RELOAD_INTERVAL_MS;
    expect(recoverFromStaleBuild(chromeError, target, { now: () => now })).toBe(true);
    expect(target.location.reload).toHaveBeenCalledTimes(2);
  });

  it('nao recarrega por outros erros nem sem sessionStorage', () => {
    const target = fakeWindow();
    expect(recoverFromStaleBuild(new Error('boom'), target)).toBe(false);
    const blocked = fakeWindow({ storageThrows: true });
    expect(recoverFromStaleBuild(chromeError, blocked)).toBe(false);
    expect(target.location.reload).not.toHaveBeenCalled();
    expect(blocked.location.reload).not.toHaveBeenCalled();
  });
});

describe('installStaleBuildRecovery', () => {
  it('trata vite:preloadError e import sem tratamento', () => {
    const target = fakeWindow();
    expect(installStaleBuildRecovery(target, { now: () => 5_000_000 })).toBe(true);
    expect(installStaleBuildRecovery(target)).toBe(false);
    const event = { payload: chromeError, preventDefault: vi.fn() };
    target.listeners['vite:preloadError'](event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(target.location.reload).toHaveBeenCalledTimes(1);
    const rejection = { reason: new Error('outra coisa'), preventDefault: vi.fn() };
    target.listeners.unhandledrejection(rejection);
    expect(rejection.preventDefault).not.toHaveBeenCalled();
  });
});
