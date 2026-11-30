import { describe, expect, it, vi } from 'vitest';
import { BETA_PROJECT_ID, resolveChannel } from '../../../services/whatsapp-api/src/channel.js';
import { createApp } from '../../../services/whatsapp-api/src/app.js';
import { createMemoryStore } from '../../../services/whatsapp-api/src/memoryStore.js';
import { createPhoneResolver, parsePhoneLinks } from '../../../services/whatsapp-api/src/phoneLinks.js';

describe('whatsapp-api: canal beta/dev', () => {
  it('sem APP_CHANNEL a stack atual continua como beta', () => {
    expect(resolveChannel({ projectId: BETA_PROJECT_ID })).toEqual({ ok: true, canal: 'beta' });
  });

  it('sem APP_CHANNEL e com banco em memoria vale dev', () => {
    expect(resolveChannel({ storeMode: 'memory' })).toEqual({ ok: true, canal: 'dev' });
  });

  it('dev apontando para o Firebase do beta nao sobe', () => {
    expect(resolveChannel({ channel: 'dev', projectId: BETA_PROJECT_ID })).toMatchObject({ ok: false, erro: 'DEV_APONTANDO_PARA_BETA' });
    expect(resolveChannel({ channel: 'dev', projectId: 'finance-control-staging-260919' })).toEqual({ ok: true, canal: 'dev' });
  });

  it('beta ou producao nao rodam com banco em memoria', () => {
    expect(resolveChannel({ channel: 'beta', storeMode: 'memory' })).toMatchObject({ ok: false, erro: 'MEMORIA_FORA_DO_DEV' });
  });

  it('canal desconhecido e recusado', () => {
    expect(resolveChannel({ channel: 'homolog' })).toMatchObject({ ok: false, erro: 'APP_CHANNEL_INVALIDO' });
    expect(resolveChannel({ channel: ' BETA ' })).toEqual({ ok: true, canal: 'beta' });
  });

  it('/internal/health informa o canal', async () => {
    const store = createMemoryStore({});
    store.ping = async () => true;
    const app = createApp({
      store,
      resolver: createPhoneResolver(parsePhoneLinks('[]')),
      apiKey: 'k',
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
      channel: 'beta'
    });
    const res = await app.handle({ method: 'GET', path: '/internal/health', headers: { 'x-api-key': 'k' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, banco: 'ok', canal: 'beta' });
  });
});

describe('whatsapp-api: projeto do Firebase para a trava de canal', async () => {
  const { detectProjectId } = await import('../../../services/whatsapp-api/src/channel.js');

  it('usa FIREBASE_PROJECT_ID quando existe', () => {
    expect(detectProjectId({ env: { FIREBASE_PROJECT_ID: 'x' }, serviceAccountJson: '{"project_id":"y"}' })).toBe('x');
  });

  it('le o project_id da service account (JSON ou arquivo)', () => {
    expect(detectProjectId({ serviceAccountJson: JSON.stringify({ project_id: BETA_PROJECT_ID }) })).toBe(BETA_PROJECT_ID);
    const readFile = vi.fn(() => JSON.stringify({ project_id: 'staging' }));
    expect(detectProjectId({ env: { GOOGLE_APPLICATION_CREDENTIALS: '/run/secrets/sa' }, readFile })).toBe('staging');
    expect(readFile).toHaveBeenCalledWith('/run/secrets/sa');
  });

  it('nunca quebra com arquivo ausente ou JSON invalido', () => {
    expect(detectProjectId({ serviceAccountJson: '{oops' })).toBe('');
    expect(detectProjectId({ env: { GOOGLE_APPLICATION_CREDENTIALS: '/nada' }, readFile: () => { throw new Error('ENOENT'); } })).toBe('');
    expect(detectProjectId()).toBe('');
  });
});
