import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAccountTagsService } from '../../src/services/accountTags.js';

const PROJECT_ID = 'finance-control-account-tags-test';
const NOW = '2026-11-30T00:00:00.000Z';
const OWNER = 'jadson';
const ADMIN_INACTIVE = 'old-admin';
const ALICE = 'alice';

let testEnv;

const profile = (uid, { role = 'user', status = 'active' } = {}) => ({ uid, email: `${uid}@example.test`, role, status, created_at: NOW, updated_at: NOW });
const dbFor = (uid) => testEnv.authenticatedContext(uid, { email: `${uid}@example.test` }).firestore();
const seed = (fn) => testEnv.withSecurityRulesDisabled(async (context) => fn(context.firestore()));
const tag = (by, uid, extra = {}) => ({ uid, internal_test: true, updated_by: by, updated_at: serverTimestamp(), ...extra });

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'users', OWNER), profile(OWNER, { role: 'owner' }));
    await setDoc(doc(db, 'users', ADMIN_INACTIVE), profile(ADMIN_INACTIVE, { role: 'admin', status: 'inactive' }));
    await setDoc(doc(db, 'users', ALICE), profile(ALICE));
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

describe('Firestore Rules - contas de teste interno (beta)', () => {
  it('admin ativo marca, lista e desmarca pelo servico do Dashboard', async () => {
    const service = createAccountTagsService(dbFor(OWNER));
    await service.setInternalTest(OWNER, ALICE, true);
    expect((await service.listTags())[ALICE]).toMatchObject({ internal_test: true, updated_by: OWNER });
    await service.setInternalTest(OWNER, ALICE, false);
    expect((await service.listTags())[ALICE].internal_test).toBe(false);
  });

  it('usuario nao le nem grava a propria marca; admin inativo tambem nao', async () => {
    await seed((db) => setDoc(doc(db, 'account_tags', ALICE), { uid: ALICE, internal_test: true, updated_by: OWNER, updated_at: NOW }));
    await assertFails(getDoc(doc(dbFor(ALICE), 'account_tags', ALICE)));
    await assertFails(setDoc(doc(dbFor(ALICE), 'account_tags', ALICE), tag(ALICE, ALICE, { internal_test: false })));
    await assertFails(getDoc(doc(dbFor(ADMIN_INACTIVE), 'account_tags', ALICE)));
    await assertFails(setDoc(doc(dbFor(ADMIN_INACTIVE), 'account_tags', ALICE), tag(ADMIN_INACTIVE, ALICE)));
  });

  it('recusa campos extras, autor falso, conta inexistente e exclusao', async () => {
    const db = dbFor(OWNER);
    await assertFails(setDoc(doc(db, 'account_tags', ALICE), tag(OWNER, ALICE, { cohort: 'x' })));
    await assertFails(setDoc(doc(db, 'account_tags', ALICE), tag(ALICE, ALICE)));
    await assertFails(setDoc(doc(db, 'account_tags', ALICE), tag(OWNER, ALICE, { internal_test: 'sim' })));
    await assertFails(setDoc(doc(db, 'account_tags', 'fantasma'), tag(OWNER, 'fantasma')));
    await assertSucceeds(setDoc(doc(db, 'account_tags', ALICE), tag(OWNER, ALICE)));
    await assertFails(deleteDoc(doc(db, 'account_tags', ALICE)));
  });
});
