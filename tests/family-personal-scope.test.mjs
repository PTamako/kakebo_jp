import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const api=readFileSync(new URL('../functions/api/family-finance/[[path]].js',import.meta.url),'utf8');
const projection=readFileSync(new URL('../functions/api/family-finance/personal-assets.js',import.meta.url),'utf8');
const app=readFileSync(new URL('../src/App.vue',import.meta.url),'utf8');
const workspace=readFileSync(new URL('../src/FamilyMemberWorkspace.vue',import.meta.url),'utf8');
const sharedPages=readFileSync(new URL('../src/OriginalKakeiboPages.vue',import.meta.url),'utf8');
const identity=readFileSync(new URL('../src/FamilyFinanceAccess.vue',import.meta.url),'utf8');

test('authenticated personal accounts cannot return another HomeFlow member accounts',()=>{
 assert.match(api,/WHERE household_id=\? AND owner_user_id=\? ORDER BY is_archived/);
 assert.match(api,/user\.household_id,user\.user_id\)/);
 assert.match(api,/account_scope:'personal'/);
 assert.match(api,/WHERE account_id=\? AND household_id=\?/);
 assert.match(api,/if\(account\.owner_user_id!==user\.user_id\)/);
});
test('no member route can return the original owner\'s prepaid cards and SBI snapshot',()=>{
 assert.match(api,/user\.role!=='owner'\)return json\(\{code:'PRIVATE_ASSET_SCOPE_REQUIRED'\},403\)/);
 assert.match(api,/parts\[0\]==='personal'&&parts\[1\]==='assets'/);
 assert.match(api,/return familyPersonalAssets\(env,user\)/);
 assert.match(projection,/WHERE household_id=\? AND owner_user_id=\?/);
 assert.match(projection,/\.bind\(user\.household_id,user\.user_id\)/);
 assert.match(projection,/own\.has\(a\.account_id\)&&\s*a\.owner_user_id===user\.user_id/);
 assert.doesNotMatch(projection,/handlePrepaid|handlePortfolio|handleR2Receipts/);
 assert.match(api,/private_payment_sources_redacted:user\.role!=='owner'/);
 assert.match(api,/payment_sources:user\.role==='owner'\?paymentSources:\[\]/);
});
test('HomeFlow member bypasses old legacy access even with an old device session',()=>{
 assert.match(app,/const response=await fetch\('\/api\/homeflow-sso\/me'/);
 assert.match(app,/onFamilyIdentityChange\(null\)\s+return true/);
 assert.match(app,/\['member','owner'\]\.includes\(proof\.identity\?\.role\)/);
 assert.match(app,/onFamilyIdentityChange\(identity\)/);
 assert.match(app,/return identity\.role==='member'/);
 assert.match(app,/if\(familyIdentity\.value\?\.role==='member'\)return flash/);
 assert.match(app,/<FamilyMemberWorkspace v-if="familyIdentity\?\.role==='member'"/);
 assert.match(identity,/emit\('identity-change',user\.identity\)/);
 assert.match(identity,/emit\('identity-change',null\)/);
});
test('member workspace keeps five familiar tabs, but uses only SSO personal and shared APIs',()=>{
 for(const tab of ['list','stat','add','investments','finance']){
  assert.match(sharedPages,new RegExp("activeTab==='"+tab+"'"));
 }
 assert.match(workspace,/\/api\/family-finance\/'\+path/);
 for(const path of ['accounts','personal/assets','shared/entries']){
  assert.match(workspace,new RegExp(path.replace('/','\\/')));
 }
 assert.match(workspace,/api\('shared\/stats\?month='/);
 assert.match(workspace,/api\('shared\/stats\?year='/);
 assert.match(workspace,/x\.owner_user_id!==user/);
 assert.match(workspace,/owner_user_id===props\.user\.user_id/);
 assert.match(workspace,/user-id="user\.user_id"/);
 assert.match(workspace,/FamilyRecurringFinance/);
 // Normal member entry actions use this mounted, identity-scoped approval
 // adapter. FamilyFinanceProposals belonged to the separate advanced tools
 // screen and its former unused import proved no workspace behavior.
 assert.match(workspace,/import FamilySharedMutationRequests from '.\/FamilySharedMutationRequests.vue'/);
 assert.match(workspace,/<FamilySharedMutationRequests ref="sharedMutationRef" headless\s+:key="'member-ledger-submit:'\+user.user_id"\s+:user-id="user.user_id" :household-id="user.household_id"/);
 assert.match(workspace,/await sharedMutationRef.value\?\.submitEntry\(/);
 assert.match(workspace,/await sharedMutationRef.value\?\.submitMutation\(action,original,/);
 assert.match(workspace,/await sharedMutationRef.value\?\.submitRestore\(row\)/);
 assert.doesNotMatch(workspace,/\bapi\('payment-sources'\)|\bapi\('investment-portfolio'\)|\/api\/auth\/login/);
});
