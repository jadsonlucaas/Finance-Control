import { describe, expect, it, vi } from 'vitest';
import { createMonthlySnapshotSync } from '../../../src/ui/dashboard/monthlySnapshotSync.js';

function memoryStorage() {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
}

function setup({ uid = 'u1', model = () => ({ incomes: [], expenses: [{ status: 'Pago', amount: 10 }] }) } = {}) {
  const saveSnapshot = vi.fn(async () => {});
  const state = { uid };
  const sync = createMonthlySnapshotSync({}, {
    getUid: () => state.uid,
    getService: () => ({ saveSnapshot }),
    getMonthModel: model,
    getCurrentCompetence: () => '2026-12',
    now: () => '2026-12-14T00:00:00.000Z',
    storage: memoryStorage()
  });
  return { sync, saveSnapshot, state };
}

describe('sincronizacao do resumo mensal', () => {
  it('grava os 16 meses na primeira vez e nada se nao mudou', async () => {
    const { sync, saveSnapshot } = setup();
    expect(await sync.syncNow()).toEqual({ written: 16, skipped: false });
    expect(saveSnapshot).toHaveBeenCalledTimes(16);
    expect(saveSnapshot.mock.calls[0][1]).toMatchObject({ owner_uid: 'u1', competence: '2026-09' });
    expect(await sync.syncNow()).toEqual({ written: 0, skipped: false });
  });

  it('grava so o mes que mudou', async () => {
    let janValue = 10;
    const { sync, saveSnapshot } = setup({ model: (month) => ({ incomes: [], expenses: [{ status: 'Pago', amount: month === '2027-01' ? janValue : 10 }] }) });
    await sync.syncNow();
    saveSnapshot.mockClear();
    janValue = 20;
    expect(await sync.syncNow()).toEqual({ written: 1, skipped: false });
    expect(saveSnapshot.mock.calls[0][1].competence).toBe('2027-01');
  });

  it('nao grava sem usuario ou antes do Dashboard estar pronto', async () => {
    expect(await setup({ uid: '' }).sync.syncNow()).toEqual({ written: 0, skipped: true });
    const notReady = setup({ model: () => null });
    expect(await notReady.sync.syncNow()).toEqual({ written: 0, skipped: true });
    expect(notReady.saveSnapshot).not.toHaveBeenCalled();
  });

  it('para se a conta mudar no meio', async () => {
    const { sync, saveSnapshot, state } = setup();
    saveSnapshot.mockImplementationOnce(async () => { state.uid = 'u2'; });
    expect(await sync.syncNow()).toEqual({ written: 1, skipped: true });
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });

  it('falha de gravacao nao quebra o app', async () => {
    const { sync, saveSnapshot } = setup();
    saveSnapshot.mockRejectedValue(Object.assign(new Error('x'), { code: 'permission-denied' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await sync.run()).toMatchObject({ error: true });
    expect(warn).toHaveBeenCalledWith('Resumo mensal nao gravado', 'permission-denied');
    warn.mockRestore();
  });
});
