import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFeedbackService } from '../../src/services/feedback.js';

// Etapa 7, item 4: feedback/suporte do beta.
const PROJECT_ID = 'finance-control-feedback-test';
const NOW = '2026-11-30T00:00:00.000Z';
const OWNER = 'jadson';
const ALICE = 'alice';
const BOB = 'bob';

let testEnv;

const profile = (uid, role = 'user', status = 'active') => ({ uid, email: `${uid}@example.test`, role, status, created_at: NOW, updated_at: NOW });
const dbFor = (uid) => testEnv.authenticatedContext(uid, { email: `${uid}@example.test` }).firestore();
const seed = (fn) => testEnv.withSecurityRulesDisabled(async (context) => fn(context.firestore()));
const item = (uid, extra = {}) => ({ uid, email: `${uid}@example.test`, kind: 'problema', message: 'travou', source: 'app', status: 'novo', notified: false, created_at: serverTimestamp(), ...extra });

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'users', OWNER), profile(OWNER, 'owner'));
    await setDoc(doc(db, 'users', ALICE), profile(ALICE));
    await setDoc(doc(db, 'users', BOB), profile(BOB, 'user', 'inactive'));
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

describe('Firestore Rules - feedback do beta', () => {
  it('usuario envia pelo servico e admin lista e muda o andamento', async () => {
    const userService = createFeedbackService(dbFor(ALICE), {
      getUser: () => ({ uid: ALICE, email: `${ALICE}@example.test` }),
      context: () => ({ page: '#/dashboard', channel: 'beta', locale: 'pt-BR', userAgent: 'vitest' })
    });
    const { id } = await userService.send({ kind: 'sugestao', message: 'Exportar para Excel' });
    const admin = createFeedbackService(dbFor(OWNER));
    const list = await admin.listRecent();
    expect(list[0]).toMatchObject({ id, uid: ALICE, kind: 'sugestao', page: '#/dashboard', channel: 'beta', notified: false });
    await admin.setStatus(OWNER, id, 'resolvido', 'feito na versão X');
    expect((await admin.listRecent())[0]).toMatchObject({ status: 'resolvido', admin_note: 'feito na versão X' });
  });

  it('dono le o proprio; outro usuario nao le; ninguem forja autor, origem ou aviso', async () => {
    await assertSucceeds(setDoc(doc(dbFor(ALICE), 'feedback', 'f1'), item(ALICE)));
    await assertSucceeds(getDoc(doc(dbFor(ALICE), 'feedback', 'f1')));
    await assertFails(getDoc(doc(dbFor('carol'), 'feedback', 'f1')));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f2'), item(OWNER)));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f3'), item(ALICE, { source: 'whatsapp' })));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f4'), item(ALICE, { notified: true })));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f5'), item(ALICE, { status: 'resolvido' })));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f6'), item(ALICE, { email: 'outro@example.test' })));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f7'), item(ALICE, { message: 'x'.repeat(2001) })));
    await assertFails(setDoc(doc(dbFor(ALICE), 'feedback', 'f8'), item(ALICE, { extra: 1 })));
  });

  it('conta inativa nao envia; usuario nao muda andamento nem apaga', async () => {
    await assertFails(setDoc(doc(dbFor(BOB), 'feedback', 'b1'), item(BOB)));
    await assertSucceeds(setDoc(doc(dbFor(ALICE), 'feedback', 'f1'), item(ALICE)));
    await assertFails(updateDoc(doc(dbFor(ALICE), 'feedback', 'f1'), { status: 'resolvido', updated_by: ALICE, updated_at: serverTimestamp() }));
    await assertFails(updateDoc(doc(dbFor(OWNER), 'feedback', 'f1'), { notified: true }));
    await assertFails(updateDoc(doc(dbFor(OWNER), 'feedback', 'f1'), { message: 'editado', updated_by: OWNER, updated_at: serverTimestamp() }));
  });
});
