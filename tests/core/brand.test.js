import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
vi.mock('../../src/core/i18n.js', () => ({
  onLocaleChange: () => () => {},
  translateText: (text) => (text === 'Controle Financeiro' ? 'Control Financiero' : text)
}));
import { DEFAULT_APP_NAME, applyAppName, resolveAppName } from '../../src/core/brand.js';

describe('brand', () => {
  it('usa o nome provisório quando VITE_APP_NAME não existe', () => {
    expect(resolveAppName({})).toBe(DEFAULT_APP_NAME);
    expect(resolveAppName({ VITE_APP_NAME: '   ' })).toBe(DEFAULT_APP_NAME);
  });

  it('usa VITE_APP_NAME quando definido', () => {
    expect(resolveAppName({ VITE_APP_NAME: '  Nova   Marca ' })).toBe('Nova Marca');
  });

  it('aplica o nome traduzido no título e nos elementos marcados', () => {
    const marked = [{ textContent: '' }];
    const appTitle = { textContent: '' };
    const target = {
      document: {
        title: '',
        querySelectorAll: () => marked,
        getElementById: (id) => (id === 'app-title' ? appTitle : null)
      }
    };
    expect(applyAppName(target, 'Controle Financeiro')).toBe('Control Financiero');
    expect(target.document.title).toBe('Control Financiero');
    expect(marked[0].textContent).toBe('Control Financiero');
    expect(appTitle.textContent).toBe('Control Financiero');
  });
});

describe('brand: selo do canal (beta/dev)', async () => {
  const { applyAppChannel, resolveAppChannel } = await import('../../src/core/brand.js');

  it('VITE_APP_CHANNEL manda; local-e2e e staging viram dev; produção sem canal não tem selo', () => {
    expect(resolveAppChannel({ VITE_APP_CHANNEL: ' Beta ' })).toBe('beta');
    expect(resolveAppChannel({ VITE_APP_CHANNEL: 'dev', VITE_FINANCE_ENV: 'production' })).toBe('dev');
    expect(resolveAppChannel({ VITE_FINANCE_ENV: 'local-e2e' })).toBe('dev');
    expect(resolveAppChannel({ VITE_FINANCE_ENV: 'staging' })).toBe('dev');
    expect(resolveAppChannel({ VITE_FINANCE_ENV: 'production' })).toBe('');
    expect(resolveAppChannel({ VITE_APP_CHANNEL: 'qualquer' })).toBe('');
  });

  it('coloca um selo único ao lado do título e tira quando não há canal', () => {
    let badge = null;
    const title = {
      insertAdjacentElement: vi.fn((where, element) => { badge = element; })
    };
    const target = {
      document: {
        documentElement: { dataset: {} },
        getElementById: (id) => (id === 'app-title' ? title : null),
        querySelector: () => badge,
        createElement: () => ({
          setAttribute(name, value) { this[name] = value; },
          remove: vi.fn(() => { badge = null; })
        })
      }
    };
    applyAppChannel(target, 'beta');
    applyAppChannel(target, 'beta');
    expect(title.insertAdjacentElement).toHaveBeenCalledTimes(1);
    expect(title.insertAdjacentElement.mock.calls[0][0]).toBe('afterend');
    expect(badge.textContent).toBe('Beta');
    expect(badge['data-app-channel-badge']).toBe('beta');
    expect(target.document.documentElement.dataset.appChannel).toBe('beta');

    applyAppChannel(target, '');
    expect(badge).toBeNull();
    expect(target.document.documentElement.dataset.appChannel).toBeUndefined();
  });
});
