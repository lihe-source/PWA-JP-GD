import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { encryptSettings, decryptSettings, validateSettings, applySettings, selectSettings, MAX_SETTINGS_BYTES } from './settings-vault.js';
import { normalizeDailyLearningPreferences } from './daily-learning.js';
const fixture = () => ({
  gdriveClientId:'example.apps.googleusercontent.com', gdriveFolderId:'test-folder-123',
  geminiApiKey:'TEST-ONLY-NOT-A-REAL-KEY', geminiModel:'gemini-test', gdriveAutoSync:'1',
  ttsEnabled:'false', ttsDelay:'300', japaneseJlptLevel:'N4', lastPracticeMode:'similarKana', dbSortMode:'createdAt',
  dailyLearningPreferencesV1:JSON.stringify(normalizeDailyLearningPreferences({source:'level',scriptRows:{hiragana:['a','ka','ga'],katakana:['sa','pa']}})),
  wordPracticePreferencesV1:JSON.stringify({count:10,order:'all'}),
  kanaPracticePreferencesV1:JSON.stringify({script:'katakana',rows:['ga','pa'],repeat:3,mode:'copy',count:10,weakOnly:false,layout:'auto',inputMode:'auto',diagnostics:false,autoSpeak:true}),
  kanaReadingPreferencesV1:JSON.stringify({script:'katakana',rows:['za','da'],repeat:3}),
  wordReadingPreferencesV1:JSON.stringify({script:'both',rows:['ba','pa'],count:10})
});
const password = 'Test-only-password-2026';
test('encrypted settings roundtrip includes requested secrets and both kana row preferences', async () => {
  const original=fixture(), encrypted=await encryptSettings(original,password);
  assert.ok(!encrypted.includes(original.geminiApiKey));
  assert.ok(!encrypted.includes(original.gdriveClientId));
  assert.ok(!encrypted.includes(original.gdriveFolderId));
  assert.deepEqual((await decryptSettings(encrypted,password)).settings,original);
  const second=JSON.parse(await encryptSettings(original,password)),first=JSON.parse(encrypted);
  assert.notEqual(first.salt,second.salt); assert.notEqual(first.iv,second.iv); assert.notEqual(first.ciphertext,second.ciphertext);
});
test('wrong password, modified cipher and modified IV are rejected', async () => {
  const raw=await encryptSettings(fixture(),password);
  await assert.rejects(decryptSettings(raw,'another-password-123'),/密碼錯誤或檔案已損壞/);
  for (const field of ['ciphertext','iv']) {
    const data=JSON.parse(raw), bytes=Buffer.from(data[field],'base64'); bytes[0]^=1; data[field]=bytes.toString('base64');
    await assert.rejects(decryptSettings(JSON.stringify(data),password),/密碼錯誤或檔案已損壞/);
  }
});
test('unbounded KDF work, unsupported version and oversized files fail before derivation', async () => {
  const data=JSON.parse(await encryptSettings(fixture(),password));
  await assert.rejects(decryptSettings(JSON.stringify({...data,iterations:999999999}),password),/不支援/);
  await assert.rejects(decryptSettings(JSON.stringify({...data,version:2}),password),/不支援/);
  await assert.rejects(decryptSettings(' '.repeat(MAX_SETTINGS_BYTES+1),password),/過大/);
  await assert.rejects(encryptSettings(fixture(),'short'),/12～256/);
});
test('strict allowlist rejects session credentials, incomplete and malformed preferences', () => {
  for (const extra of ['japaneseGdriveSessionToken','dailyReminderManagementTokenV1','vocabWords','__proto__']) {
    const data=JSON.parse(JSON.stringify(fixture())); Object.defineProperty(data,extra,{value:'forbidden',enumerable:true});
    assert.throws(()=>validateSettings(data),/格式不符/);
  }
  const missing=fixture(); delete missing.geminiApiKey; assert.throws(()=>validateSettings(missing));
  assert.throws(()=>validateSettings({...fixture(),kanaPracticePreferencesV1:'{"script":"bad"}'}));
  assert.throws(()=>validateSettings({...fixture(),japaneseJlptLevel:'N0'}));
});
test('decrypt does not write; restore is one awaited atomic update and preserves learning data', async () => {
  const store=new Map([['vocabWords','existing'],['dailyReminderSettingsV1','device-only']]); let commits=0;
  const storage={setItem:(k,v)=>stage.set(k,v),atomicUpdate:async cb=>{stage=new Map(store);cb();await Promise.resolve();commits++;store.clear();for(const [k,v] of stage)store.set(k,v);}};
  let stage;
  const decrypted=await decryptSettings(await encryptSettings(fixture(),password),password);
  assert.equal(commits,0); await applySettings(storage,decrypted.settings);
  assert.equal(commits,1);assert.equal(store.get('geminiApiKey'),fixture().geminiApiKey);
  assert.equal(store.get('vocabWords'),'existing');assert.equal(store.get('dailyReminderSettingsV1'),'device-only');
  await assert.rejects(applySettings({...storage,atomicUpdate:async()=>{throw Error('disk full');}},fixture()),/disk full/);
  assert.equal(commits,1);
  const before=new Map(store);
  await assert.rejects(applySettings(storage,{...fixture(),geminiApiKey:'replacement'},()=>{throw Error('staged failure');}),/staged failure/);
  assert.deepEqual(store,before);
});

test('explicit empty Drive settings survive export and restore instead of reverting to built-in IDs', () => {
  const source=readFileSync(new URL('./app.js',import.meta.url),'utf8');
  for (const [name,defaultKey] of [['getGDriveClientId','oauthClientId'],['getGDriveFolderId','driveFolderId']]) {
    const getter=source.match(new RegExp(name+'\\(\\)\\s*\\{[^}]+\\}'))[0];
    const defaults={oauthClientId:'default-client',driveFolderId:'default-folder'};
    const read=value=>vm.runInNewContext(`({${getter}}).${name}()`,{AppStorage:{getItem:()=>value},JAPANESE_DEFAULTS:defaults});
    assert.equal(read(null),defaults[defaultKey]);assert.equal(read(''),'');assert.equal(read('saved-id'),'saved-id');
  }
});

test('selective settings restore changes only selected groups and keeps credentials masked by UI', () => {
  const current=fixture(), incoming={...fixture(),geminiApiKey:'NEW-TEST-KEY',gdriveFolderId:'different-folder',japaneseJlptLevel:'N1',ttsEnabled:'true'};
  const selected=selectSettings(current,incoming,['AI']);
  assert.equal(selected.geminiApiKey,'NEW-TEST-KEY');
  assert.equal(selected.gdriveFolderId,current.gdriveFolderId);
  assert.equal(selected.japaneseJlptLevel,current.japaneseJlptLevel);
  assert.equal(selected.ttsEnabled,current.ttsEnabled);
  assert.throws(()=>selectSettings(current,incoming,['unknown']),/UNKNOWN_SETTINGS_GROUP/);
});

test('old and new kana settings validate and mixed practice settings survive encrypted restore', async () => {
  const original = fixture();
  assert.deepEqual(validateSettings(original), original);
  const mixed = { questionMode:'mixed', mixedCount:100, mixedRows:{ hiragana:['a'], katakana:['ga','pa'] } };
  const prefs = JSON.parse(original.kanaReadingPreferencesV1);
  original.kanaReadingPreferencesV1 = JSON.stringify({ ...prefs, ...mixed });
  const restored = await decryptSettings(await encryptSettings(original, password), password);
  assert.deepEqual(restored.settings, original);
  for (const patch of [{mixedCount:31}, {mixedRows:{hiragana:['unknown'],katakana:[]}}]) {
    assert.throws(() => validateSettings({ ...original, kanaReadingPreferencesV1:JSON.stringify({...prefs,...mixed,...patch}) }));
  }
});

test('weak mode is portable for kana reading and invalid for handwriting', () => {
  const original = fixture();
  original.kanaReadingPreferencesV1 = JSON.stringify({
    ...JSON.parse(original.kanaReadingPreferencesV1), questionMode: 'weak'
  });
  assert.deepEqual(validateSettings(original), original);
  original.kanaPracticePreferencesV1 = JSON.stringify({
    ...JSON.parse(original.kanaPracticePreferencesV1), questionMode: 'weak'
  });
  assert.throws(() => validateSettings(original));
});

test('restoring a pre-yoon settings file preserves the current yoon choices', async () => {
  const old = fixture();
  const choices = JSON.stringify({script:'katakana',kind:'word',small:'ゃ',count:50});
  const current = {...old,lastPracticeMode:'yoon',yoonPreferencesV1:choices};
  assert.equal(validateSettings(current).yoonPreferencesV1, choices);
  assert.equal(selectSettings(current,old,['學習偏好']).yoonPreferencesV1, choices);
  const writes = new Map();
  await applySettings({atomicUpdate:async fn=>fn(),setItem:(key,value)=>writes.set(key,value)},old);
  assert.equal(writes.has('yoonPreferencesV1'),false);
  assert.throws(()=>validateSettings({...current,yoonPreferencesV1:'{"script":"invalid"}'}));
});
