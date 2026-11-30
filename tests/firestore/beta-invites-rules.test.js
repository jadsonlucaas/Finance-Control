import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBetaInvitesService } from '../../src/services/betaInvites.js';

// Etapa 7, item 2: convites do beta. Admin cria/desativa; so o servidor resgata.
const PROJECT_ID = 'finance-control-beta-invites-test';
const NOW = '2026-11-30T00:00:00.000Z';
const OWNER = 'jadson';
const ALICE = 'alice';
const CODE = 'BETA-K7Q2-X9PM';

let testEnv;

const profile = (uid, role = 'user') => ({ uid, email: `${uid}@example.test`, role, status: 'active', created_at: NOW, updated_at: NOW });
const dbFor = (uid) => testEnv.authenticatedContext(uid, { email: `${uid}@example.test` }).firestore();
const seed = (fn) => testEnv.withSecurityRulesDisabled(async (context) => fn(context.firestore()));
const inDays = (days) => Timestamp.fromMillis(Date.now() + days * 86400000);
const invite = (by, extra = {}) => ({
  code: CODE, label: 'Amigos', status: 'active', max_uses: 3, uses: 0, premium_days: 60,
  expires_at: inDays(30), created_by: by, created_at: serverTimestamp(), ...extra
});
const hours = (uid) => ({
  type: 'controle_horas', hour_control_type: 'Hora Extra', quantidadeHoras: 2, person: 'Pessoa', description: 'HE',
  amount: 50, status: 'Em aberto', competence: '2026-11', owner_uid: uid, owner_email: `${uid}@example.test`
});

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'users', OWNER), profile(OWNER, 'owner'));
    await setDoc(doc(db, 'users', ALICE), profile(ALICE));
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

describe('Firestore Rules - convites do beta', () => {
  it('admin cria, lista e desativa pelo servico do Dashboard', async () => {
    const service = createBetaInvitesService(dbFor(OWNER));
    const created = await service.createInvite(OWNER, { label: 'Amigos Manaus', maxUses: 5, premiumDays: 60, validDays: 30 });
    const list = await service.listInvites();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ code: created.code, uses: 0, max_uses: 5, status: 'active' });
    await service.disableInvite(OWNER, created.code);
    expect((await service.listInvites())[0].status).toBe('disabled');
  });

  it('usuario comum nao le, nao cria e nao mexe em convites', async () => {
    await seed((db) => setDoc(doc(db, 'beta_invites', CODE), { ...invite(OWNER), created_at: Timestamp.now() }));
    const db = dbFor(ALICE);
    await assertFails(getDoc(doc(db, 'beta_invites', CODE)));
    await assertFails(setDoc(doc(db, 'beta_invites', 'BETA-AAAA-BBBB'), invite(ALICE, { code: 'BETA-AAAA-BBBB' })));
    await assertFails(updateDoc(doc(db, 'beta_invites', CODE), { uses: 0 }));
  });

  it('recusa convite fora do formato, com usos inflados, prazo longo demais ou ja vencido', async () => {
    const db = dbFor(OWNER);
    await assertFails(setDoc(doc(db, 'beta_invites', 'beta-1'), invite(OWNER, { code: 'beta-1' })));
    await assertFails(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER, { uses: 2 })));
    await assertFails(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER, { max_uses: 1000 })));
    await assertFails(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER, { premium_days: 400 })));
    await assertFails(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER, { expires_at: inDays(400) })));
    await assertFails(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER, { expires_at: inDays(-1) })));
    await assertFails(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER, { created_by: ALICE })));
    await assertSucceeds(setDoc(doc(db, 'beta_invites', CODE), invite(OWNER)));
    // Admin so desativa: nao zera usos nem reativa.
    await assertFails(updateDoc(doc(db, 'beta_invites', CODE), { uses: 0 }));
    await assertSucceeds(updateDoc(doc(db, 'beta_invites', CODE), { status: 'disabled', disabled_by: OWNER, disabled_at: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, 'beta_invites', CODE), { status: 'active' }));
  });

  it('membro do beta le o proprio registro e ninguem grava pelo cliente', async () => {
    await seed((db) => setDoc(doc(db, 'beta_members', ALICE), { uid: ALICE, invite_code: CODE, joined_at: NOW, premium_until: '2027-01-29T00:00:00Z' }));
    await assertSucceeds(getDoc(doc(dbFor(ALICE), 'beta_members', ALICE)));
    await assertSucceeds(getDoc(doc(dbFor(OWNER), 'beta_members', ALICE)));
    await assertFails(setDoc(doc(dbFor(ALICE), 'beta_members', ALICE), { uid: ALICE, premium_until: '2030-01-01T00:00:00Z' }));
    await assertFails(setDoc(doc(dbFor(OWNER), 'beta_members', ALICE), { uid: ALICE }));
  });

  it('cortesia do convite libera Premium so ate expires_at', async () => {
    await seed((db) => setDoc(doc(db, 'whatsapp_comp_access', ALICE), { uid: ALICE, status: 'active', granted_by: 'beta_invite', granted_at: NOW, expires_at: inDays(10) }));
    const ref = doc(dbFor(ALICE), `users/${ALICE}/finance_records/h1`);
    await assertSucceeds(setDoc(ref, hours(ALICE)));
    await seed((db) => setDoc(doc(db, 'whatsapp_comp_access', ALICE), { uid: ALICE, status: 'active', granted_by: 'beta_invite', granted_at: NOW, expires_at: inDays(-1) }));
    await assertFails(setDoc(doc(dbFor(ALICE), `users/${ALICE}/finance_records/h2`), hours(ALICE)));
  });
});
