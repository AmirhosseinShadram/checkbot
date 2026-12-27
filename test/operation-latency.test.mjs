import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const extract = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const transfer = { id: 5, receipts: [] };

test('opening a just-created transfer uses the committed snapshot and ordinary navigation still loads the ledger', async () => {
  let loads = 0, shown = 0, pushes = 0;
  const ctx = vm.createContext({
    liveRefresh: null, liveTransfers: new Map([[5,transfer]]), liveKinds: new Set(), liveChecklist: null, liveReset:false,
    liveDraftWarning: null, navigation: null, detailRefreshSequence: 0, AbortController,
    location: { href: 'https://example.test/' }, transfers: [],
    loadWorkspacePage: async () => { loads++; }, pushWorkspaceEntry: () => { pushes++; },
    showWorkspacePage: () => { shown++; }, scheduleLiveUpdates() {}, notify: assert.fail,
  });
  vm.runInContext(extract('function mergeLiveTransfers(', 'function stopLiveSync('),ctx);
  vm.runInContext(extract('async function navigateWorkspace(', 'document.addEventListener(\'click\''),ctx);
  await ctx.navigateWorkspace(new URL('https://example.test/?transfer=5'), 'push', null, transfer);
  assert.equal(loads,0); assert.equal(shown,1); assert.equal(pushes,1);
  assert.equal(ctx.transfers[0].id,5); assert.equal(ctx.liveReset,false);
  await ctx.navigateWorkspace(new URL('https://example.test/'), 'pop');
  assert.equal(loads,1); assert.equal(shown,2);
  await ctx.navigateWorkspace(new URL('https://example.test/?transfer=7'), 'push',null,transfer);
  assert.equal(loads,2);
});

test('receipt success applies server snapshot only for the active transfer; older servers use the existing refresh', async () => {
  let renders=0, reads=0;
  const ctx=vm.createContext({workspacePath:'/', navigation:null, selected:5, detailRefreshSequence:0,
    transfers:[transfer], renderDetail:()=>renders++, refreshDetailTransfer:async()=>reads++, notify:assert.fail});
  vm.runInContext(extract('function mergeLiveTransfers(', 'function stopLiveSync('),ctx);
  vm.runInContext(extract('async function refreshSavedDetail(', 'async function loadUsers('),ctx);
  await ctx.refreshSavedDetail(5,{id:5,receipts:[{id:10}]});
  assert.equal(reads,0); assert.equal(renders,1); assert.equal(ctx.transfers[0].receipts[0].id,10);
  await ctx.refreshSavedDetail(5);
  assert.equal(reads,1);
  ctx.selected=6;
  await ctx.refreshSavedDetail(5,{id:5,receipts:[{id:11}]});
  assert.equal(reads,2); assert.equal(renders,1);
});

test('checklist skips only redundant reads after confirmed saves while live sync is connected', async () => {
  for(const [liveConnected,fail] of [[true,false],[false,false],[true,true]]) {
    let reads=0,renders=0;
    const ctx=vm.createContext({dailyChecklistSaving:false,checklistShownDay:'2026-12-27',sessionGeneration:1,
      dailyChecklistSequence:0,workspacePath:'/list',liveConnected,
      api:async()=>{if(fail)throw Error('conflict');return [];},
      renderDailyChecklist:()=>renders++, refreshDailyChecklist:()=>reads++, notify(){}});
    vm.runInContext(extract('async function saveDailyChecklist(', 'async function openDailyRecipient('),ctx);
    await ctx.saveDailyChecklist({key:'x',fingerprint:'a',completed:false});
    assert.equal(reads,liveConnected&&!fail?0:1);
    assert.equal(renders,fail?0:1);
    assert.equal(ctx.dailyChecklistSaving,false);
  }
});
