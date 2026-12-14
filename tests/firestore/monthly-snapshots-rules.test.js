import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { buildMonthlySnapshot } from '../../src/domain/monthlySnapshots.js';
import { createMonthlySnapshotService } from '../../src/services/monthlySnapshots.js';

const PROJECT_ID = 'finance-control-monthly-snapshots-test';
const NOW = '2026-12-14T00:00:00.000Z';
const ALICE = 'alice';
const BOB = 'bob';
const PENDING = 'pending';

let testEnv;
const profile = (uid, { role = 'user', status = 'active' } = {}) => ({ uid, email: `${uid}@example.test`, role, status, created_at: NOW, updated_at: NOW });
const dbFor = (uid) => testEnv.authenticatedContext(uid, { email: `${uid}@example.test` }).firestore();
const ref = (db, uid, month) => doc(db, 'users', uid, 'monthly_snapshots', month);
const snapshot = (uid, month = '2027-01') => buildMonthlySnapshot({
  uid,
  competence: month,
  incomes: [{ person: 'Ana', competence: month, salaryBase: 5000, hourExtra: 0, outrosProventos: 0, inss: 500, irrf: 0, outrosDescontos: 0, cardLiquido: 4500 }],
  expenses: [{ status: 'Em aberto', amount: 290, total_installments: 21, category_name: 'Casa' }],
  calculatedAt: NOW
});

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync(process.env.RULES_FILE || 'firestore.rules', 'utf8') } });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', ALICE), profile(ALICE));
    await setDoc(doc(db, 'users', BOB), profile(BOB));
    await setDoc(doc(db, 'users', PENDING), profile(PENDING, { status: 'pending' }));
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

describe('Firestore Rules - resumo mensal (users/{uid}/monthly_snapshots)', () => {
  it('dono ativo grava pelo servico, le, regrava e apaga', async () => {
    const db = dbFor(ALICE);
    const service = createMonthlySnapshotService(db);
    await assertSucceeds(service.saveSnapshot(ALICE, snapshot(ALICE)));
    await assertSucceeds(getDoc(ref(db, ALICE, '2027-01')));
    await assertSucceeds(service.saveSnapshot(ALICE, { ...snapshot(ALICE), saldo_previsto: 1 }));
    await assertSucceeds(deleteDoc(ref(db, ALICE, '2027-01')));
  });

  it('ninguem le ou grava o resumo de outra pessoa; conta pendente nao grava', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(ref(context.firestore(), ALICE, '2027-01'), snapshot(ALICE));
    });
    await assertFails(getDoc(ref(dbFor(BOB), ALICE, '2027-01')));
    await assertFails(setDoc(ref(dbFor(BOB), ALICE, '2027-02'), snapshot(ALICE, '2027-02')));
    await assertFails(setDoc(ref(dbFor(BOB), ALICE, '2027-02'), snapshot(BOB, '2027-02')));
    await assertFails(deleteDoc(ref(dbFor(BOB), ALICE, '2027-01')));
    await assertFails(setDoc(ref(dbFor(PENDING), PENDING, '2027-01'), snapshot(PENDING)));
  });

  it('recusa id diferente da competencia, campos extras e formato invalido', async () => {
    const db = dbFor(ALICE);
    await assertFails(setDoc(ref(db, ALICE, '2027-02'), snapshot(ALICE, '2027-01')));
    await assertFails(setDoc(ref(db, ALICE, 'atual'), { ...snapshot(ALICE), competence: 'atual' }));
    await assertFails(setDoc(ref(db, ALICE, '2027-01'), { ...snapshot(ALICE), extra: true }));
    await assertFails(setDoc(ref(db, ALICE, '2027-01'), { ...snapshot(ALICE), entradas: { ...snapshot(ALICE).entradas, cpf: 1 } }));
    await assertFails(setDoc(ref(db, ALICE, '2027-01'), { ...snapshot(ALICE), saldo_previsto: '10' }));
    await assertFails(setDoc(ref(db, ALICE, '2027-01'), { ...snapshot(ALICE), source: 'whatsapp' }));
    await assertFails(setDoc(ref(db, ALICE, '2027-01'), { ...snapshot(ALICE), categorias: Array.from({ length: 41 }, (_, index) => ({ nome: `c${index}`, total: 1 })) }));
  });
});
