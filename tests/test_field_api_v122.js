#!/usr/bin/env node
// Doorway Field API 1.2.2 golden suite (server/*.gs on the Apps Script mock): Events_GPS split, monthly event archive (verified copy before delete,
// idempotent, batch / time-budget safe, trigger installer never auto-run), 6-digit PINs for NEW PINs (legacy PINs keep working), merge-safe roster sync.
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const { makeGas } = require('./gas_mock.js');
const ROOT = path.resolve(__dirname, '..'), SRV = path.join(ROOT, 'server');
const APPJS = [path.join(ROOT, 'app', 'core', 'app.js'), path.join(ROOT, 'core', 'app.js')].find(f => fs.existsSync(f));
let pass = 0, fail = 0;
const ok = (c, name, info) => { if (c) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (info !== undefined ? '  → ' + JSON.stringify(info).slice(0, 400) : '')); } };
const DFhash = eval('(' + /DF\.hash = (s => \{[\s\S]*?\});/.exec(fs.readFileSync(APPJS, 'utf8'))[1] + ')');
const LL = { lat: 43.44, lng: -70.77, address: '1 TEST ST' };
const ev = o => Object.assign({ event_id: 'E-' + crypto.randomUUID(), device_ts: new Date().toISOString() }, o);
const tick = () => { for (const t0 = Date.now(); Date.now() < t0 + 3;); };
function boot() {
  const G = makeGas({ FIELD_EXPORTS_FOLDER_ID: 'folder-test', FIELD_OWNER_PIN: '2580' });
  fs.readdirSync(SRV).filter(f => /\.gs$/.test(f)).sort().forEach(f => G.load(path.join(SRV, f)));
  G.ctx.fieldSetup();
  const db = () => G.books[G.store.FIELD_DB_SHEET_ID], tab = n => db()._sheets[n]._rows;
  const post = b => JSON.parse(G.ctx.doPost({ postData: { contents: JSON.stringify(b) } }).getContent());
  const own = post({ action: 'pin_login', rep_id: 'cristian-coy', pin_hash: DFhash('cristian-coy:2580') }).session;
  return { G, db, tab, post, own };
}

console.log('Events_GPS split (1.2.2)');
{
  const { G, db, tab, post, own } = boot();
  delete db()._sheets.Events_GPS;                                                        // a live DB before the 1.2.2 deploy has no Events_GPS tab
  const st = ev({ type: 'create', lead_id: 'L1', campaign: 'Fidium', patch: Object.assign({ campaign: 'Fidium', status_code: 'NEW' }, LL) });
  const gp = ev({ type: 'gps_fix', ref: st.event_id, lead_id: 'L1', campaign: 'Fidium', ft: 42, acc_ft: 16, gps: 'ok', fix: 'fresh', age_s: 0, lat: 1, lng: 2 });
  const r1 = post({ session: own, events: [st, gp] }), r2 = post({ session: own, events: [gp] });
  const g = tab('Events_GPS');
  ok(r1.ok && r1.accepted.length === 2 && g.length === 2 && g[0].join() === G.ctx.FA.TABS.Events_GPS.join(), 'first gps_fix after deploy creates Events_GPS (header row) under the doPost lock', g[0]);
  ok(g[1][0] === gp.event_id && g[1][1] === st.event_id && g[1][7] === 42 && g[1][9] === 'ok' && !JSON.stringify(g[1]).includes('"lat"') && g[1].length === 12,
    'gps_fix row is flat (ref, ft, acc_ft, gps, fix, age_s): no json blob, no rep coordinates', g[1]);
  ok(!tab('Events').some(r => r[1] === 'gps_fix') && tab('Events').some(r => r[0] === st.event_id), 'Events keeps lead / status history only (no gps_fix rows)');
  ok(r2.accepted[0] === gp.event_id && tab('Events_GPS').length === 2, 'idempotent: a re-sent gps_fix is accepted, not duplicated');
  const n0 = Object.keys(db()._sheets).length; G.ctx.fieldSetup(); post({ session: own, events: [] });
  ok(Object.keys(db()._sheets).length === n0 && tab('Events_GPS').length === 2, 'fieldSetup / later syncs never recreate or reset Events_GPS (idempotent setup)');
  ok(G.ctx.ScriptApp._t.length === 0, 'no trigger is installed by setup or sync');
}

console.log('Monthly event archive (1.2.2)');
{
  const { G, db, tab } = boot(), C = G.ctx, now = new Date(2026, 10, 19, 21, 0).getTime();   // Nov 19 2026 → keep Oct + Nov
  const at = (y, m, d) => new Date(y, m, d, 12).toISOString();
  const months = [[2026, 7, 5], [2026, 7, 30], [2026, 8, 2], [2026, 8, 28], [2026, 9, 1], [2026, 9, 31], [2026, 10, 18]];   // Aug x2, Sep x2, Oct x2, Nov
  months.forEach(([y, m, d], i) => {
    tab('Events').push(['EV' + i, 'status', 'L' + i, 'agent-1', 'Fidium', at(y, m, d), i === 2 ? new Date(at(y, m, d)) : at(y, m, d), JSON.stringify({ i })]);
    tab('Events_GPS').push(['GP' + i, 'EV' + i, 'L' + i, 'agent-1', 'Fidium', at(y, m, d), at(y, m, d), 10 + i, 5, 'ok', 'fresh', 0]);
  });
  C.FE.BATCH = 3;                                                                        // force several batches
  const a1 = C.fieldArchiveEvents({ now }), arch = a1.archives;
  const book = m => G.books[arch[m]], aRows = (m, t) => book(m)._sheets[t]._rows;
  ok(a1.ok && a1.done && a1.moved.Events === 4 && a1.moved.Events_GPS === 4 && Object.keys(arch).sort().join() === '2026-08,2026-09', 'rows older than the 1st of the previous month move (Aug + Sep); Oct + Nov stay', a1);
  ok(tab('Events').slice(1).map(r => r[0]).join() === 'EV4,EV5,EV6' && tab('Events_GPS').slice(1).map(r => r[0]).join() === 'GP4,GP5,GP6', 'DB keeps exactly the current + previous month', tab('Events').map(r => r[0]));
  ok(aRows('2026-08', 'Events').length === 3 && aRows('2026-09', 'Events_GPS').length === 3 && aRows('2026-09', 'Events')[1][6] === at(2026, 8, 2) && aRows('2026-08', 'Events')[0].join() === C.FA.TABS.Events.join(),
    'one archive spreadsheet per month (tabs Events + Events_GPS, header + rows; a Date cell is archived as its ISO text)');
  const a2 = C.fieldArchiveEvents({ now });
  ok(a2.moved.Events === 0 && a2.moved.Events_GPS === 0 && aRows('2026-08', 'Events').length === 3 && Object.keys(a2.archives).length === 2, 're-run: nothing moved, no duplicates, no new files (idempotent)');
  // crash after copy, before delete → the re-run skips already-archived rows and finishes the delete
  tab('Events').splice(1, 0, ['EVx', 'status', 'Lx', 'agent-1', 'Fidium', at(2026, 8, 3), at(2026, 8, 3), '{}']);
  const sh = db()._sheets.Events, del = sh.deleteRows; sh.deleteRows = () => { throw new Error('Exceeded maximum execution time'); };
  let crashed = false; try { C.fieldArchiveEvents({ now }); } catch (e) { crashed = /maximum execution/.test(e.message); }
  sh.deleteRows = del;
  const mid = aRows('2026-09', 'Events').filter(r => r[0] === 'EVx').length, a3 = C.fieldArchiveEvents({ now });
  ok(crashed && mid === 1 && a3.moved.Events === 1 && aRows('2026-09', 'Events').filter(r => r[0] === 'EVx').length === 1 && !tab('Events').some(r => r[0] === 'EVx'),
    'crash between copy and delete: row safe in the archive, re-run copies 0 duplicates and completes the delete', a3.report);
  // verify failure → nothing deleted
  tab('Events').splice(1, 0, ['EVy', 'status', 'Ly', 'agent-1', 'Fidium', at(2026, 8, 4), at(2026, 8, 4), '{"keep":1}']);
  const ash = book('2026-09')._sheets.Events, gr = ash.getRange;
  ash.getRange = (r, c, nr, nc) => { const x = gr(r, c, nr, nc); const sv = x.setValues; x.setValues = v => sv(v.map(row => row.map((y, j) => j === 7 ? 'CORRUPT' : y))); return x; };
  const a4 = C.fieldArchiveEvents({ now }); ash.getRange = gr;
  ok(!a4.done && tab('Events').some(r => r[0] === 'EVy') && a4.report.some(l => /VERIFY FAILED/.test(l)), 'archive copy that does not verify → the source rows are NOT deleted', a4.report);
  // time budget
  const a5 = C.fieldArchiveEvents({ now, budget_ms: -1 });
  ok(a5.ok && !a5.done && tab('Events').some(r => r[0] === 'EVy') && a5.report.some(l => /time budget/.test(l)), 'time budget reached → stops cleanly between batches, says run again');
  // no folder → refuse before any copy or delete
  const G2 = boot(); delete G2.G.store.FIELD_EXPORTS_FOLDER_ID; G2.tab('Events').push(['EVz', 'status', 'Lz', 'a', 'F', at(2026, 1, 1), at(2026, 1, 1), '{}']);
  let refused = false; try { G2.G.ctx.fieldArchiveEvents({ now }); } catch (e) { refused = /FIELD_EXPORTS_FOLDER_ID/.test(e.message); }
  ok(refused && G2.tab('Events').some(r => r[0] === 'EVz'), 'no exports folder → archive refuses (never My Drive root), nothing deleted');
  G.ctx.__lockBusy = true; const busy = C.fieldArchiveEvents({ now }); G.ctx.__lockBusy = false;
  ok(busy.error === 'busy', 'archive waits for the script lock (never runs during a sync)');
  ok(C.fieldInstallArchiveTrigger() === 'installed' && C.fieldInstallArchiveTrigger() === 'exists' && C.ScriptApp._t.length === 1 && C.ScriptApp._t[0].getHandlerFunction() === 'fieldArchiveEvents' && C.ScriptApp._t[0].day === 2 &&
    C.fieldRemoveArchiveTrigger() === 1 && C.ScriptApp._t.length === 0, 'trigger installer: one monthly trigger (2nd, 3 AM), idempotent; remover clears it (mock only, nothing installed live)');
}

console.log('6-digit PINs for new PINs (1.2.2)');
{
  const { G, tab, post, own } = boot(), R = id => tab('Roster').find(r => r[0] === id);
  tab('Roster').push(['legacy-1', 'Legacy One', 'Agent', '', 'Fidium', '#00a3a3', DFhash('legacy-1:1357'), true, '2026-11-01T00:00:00.000Z', '']);
  const r = post({ session: own, events: [ev({ type: 'roster', roster: [
    { id: 'new-4', name: 'New Four', role: 'Agent', campaigns: ['Fidium'], pin: DFhash('new-4:2468') },
    { id: 'new-lie', name: 'New Lie', role: 'Agent', campaigns: ['Fidium'], pin: DFhash('new-lie:13579'), pin_digits: 6 },
    { id: 'new-6', name: 'New Six', role: 'Agent', campaigns: ['Fidium'], pin: DFhash('new-6:246810'), pin_digits: 6 },
    { id: 'legacy-1', name: 'Legacy One', role: 'Agent', campaigns: ['Fidium'], pin: DFhash('legacy-1:1357') }] })] });
  ok(r.ok && r.pin_rejected.sort().join() === 'new-4,new-lie' && R('new-4')[6] === '' && R('new-lie')[6] === '' && R('new-6')[6] === DFhash('new-6:246810'),
    'new rep: a 4-digit PIN (old client) or a 5-digit PIN claiming 6 digits is refused (rep added without a PIN); a 6-digit PIN is stored', r.pin_rejected);
  ok(post({ action: 'pin_login', rep_id: 'new-6', pin_hash: DFhash('new-6:246810') }).ok && post({ action: 'pin_login', rep_id: 'legacy-1', pin_hash: DFhash('legacy-1:1357') }).ok && R('legacy-1')[6] === DFhash('legacy-1:1357'),
    'a 6-digit rep signs in; an EXISTING 4-digit PIN keeps working (unchanged hash is never re-checked)');
  const exp = Date.now() + 864e5, sha = s => crypto.createHash('sha256').update(s).digest('hex');
  post({ session: own, events: [ev({ type: 'invite', rep: 'inv-4', name: 'Inv Four', role: 'Agent', campaigns: ['Fidium'], pin: DFhash('inv-4:1111'), h: sha('t4'), exp }),
    ev({ type: 'invite', rep: 'inv-6', name: 'Inv Six', role: 'Agent', campaigns: ['Fidium'], pin: DFhash('inv-6:111111'), pin_digits: 6, h: sha('t6'), exp })] });
  const iv = id => tab('Invites').find(x => x[1] === id);
  ok(iv('inv-4')[7] === '' && iv('inv-6')[7] === DFhash('inv-6:111111'), 'invite: a short PIN is dropped (the rep must set a 6-digit one on redeem); a 6-digit PIN rides along');
  const red = post({ action: 'redeem_invite', token_hash: sha('t4') });
  const p5 = post({ session: red.session, events: [ev({ type: 'pin_set', pin_hash: DFhash('inv-4:12345'), pin_digits: 6 })] });
  const p6 = post({ session: red.session, events: [ev({ type: 'pin_set', pin_hash: DFhash('inv-4:123456'), pin_digits: 6 })] });
  ok(p5.rejected.length === 1 && p5.pin_rejected[0] === 'inv-4' && p6.accepted.length === 1 && R('inv-4')[6] === DFhash('inv-4:123456') && post({ action: 'pin_login', rep_id: 'inv-4', pin_hash: DFhash('inv-4:123456') }).ok,
    'pin_set: a 5-digit PIN is rejected; a 6-digit PIN is saved and signs in', [p5, p6.accepted]);
  const lc = post({ action: 'pin_login', rep_id: 'legacy-1', pin_hash: DFhash('legacy-1:1357') }).session;
  ok(post({ session: lc, events: [ev({ type: 'pin_set', pin_hash: DFhash('legacy-1:2468') })] }).rejected.length === 1 && R('legacy-1')[6] === DFhash('legacy-1:1357'), 'an existing 4-digit rep changing their PIN must pick 6 digits (old PIN kept until then)');
}

console.log('Merge-safe roster sync (1.2.2)');
{
  const { G, tab, post, own } = boot(), R = id => tab('Roster').find(r => r[0] === id), COL = G.ctx.FA.TABS.Roster, c = k => COL.indexOf(k);
  const base = { role: 'Agent', campaigns: ['Fidium'], color: '#00a3a3' };
  post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({ id: 'rep-a', name: 'Rep A' }, base), Object.assign({ id: 'rep-b', name: 'Rep B' }, base)] })] });
  const prof = post({ session: own, events: [] }).roster.find(x => x.id === 'rep-a'), stale = Object.assign({}, prof);   // an Owner phone that then goes offline
  ok(prof.rev === 1 && prof.updated_at && R('rep-a')[c('rev')] === 1, 'server profile carries updated_at + rev (row version)', prof);
  tick();
  const r0 = post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, prof)] })] });
  ok(R('rep-a')[c('rev')] === 1 && !r0.roster_conflicts, 'an unchanged profile is a no-op (no rev bump, so other devices do not conflict)');
  tick();
  post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, prof, { campaigns: ['Fidium', 'AT&T Fiber'], updated_at: new Date().toISOString() })] })] });   // current device edits
  ok(R('rep-a')[c('campaigns')] === 'Fidium|AT&T Fiber' && R('rep-a')[c('rev')] === 2, 'a current-rev edit applies and bumps rev');
  const s1 = post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, stale, { name: 'Rep A (old)' })] })] });
  ok(s1.roster_conflicts.join() === 'rep-a' && R('rep-a')[c('name')] === 'Rep A' && R('rep-a')[c('campaigns')] === 'Fidium|AT&T Fiber', 'stale device (old rev, old stamp) → server wins, id returned in roster_conflicts', s1.roster_conflicts);
  const s2 = post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, stale, { active: false })] })] });
  ok(s2.roster_conflicts.join() === 'rep-a' && R('rep-a')[c('active')] === true, 'stale device sending active:false can NOT deactivate an active rep');
  const s3 = post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, stale, { active: false, updated_at: new Date(Date.now() + 1000).toISOString() })] })] });
  ok(s3.roster_conflicts.join() === 'rep-a' && R('rep-a')[c('active')] === true, 'deactivation with a newer stamp but a stale base rev is refused (both must be current; its newer field edits may apply, the deactivation never)');
  post({ session: own, events: [ev({ type: 'roster', roster: [] }), ev({ type: 'roster', roster: [{ id: 'rep-b', name: 'Rep B', role: 'Agent', campaigns: ['Fidium'], color: '#00a3a3', rev: 1 }] })] });
  ok(R('rep-a')[c('active')] === true && R('rep-b')[c('active')] === true, 'an empty list or a list missing a rep never deactivates anyone');
  tick();
  const cur = post({ session: own, events: [] }).roster.find(x => x.id === 'rep-a'), rv = R('rep-a')[c('rev')];
  post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, cur, { active: false, updated_at: new Date().toISOString() })] })] });
  ok(R('rep-a')[c('active')] === false && R('rep-a')[c('rev')] === rv + 1 && cur.rev === rv && !post({ session: own, events: [] }).roster.some(x => x.id === 'rep-a'), 'explicit active:false, current rev + newer stamp → deactivated (rev + 1)', R('rep-a'));
  tick();
  post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({}, stale, { name: 'Rep A', updated_at: new Date(Date.now() + 5000).toISOString(), active: true })] })] });
  ok(R('rep-a')[c('active')] === true, 'a client stamp newer than the server row wins (owner re-activates from another phone)');
  const own2 = post({ session: own, events: [ev({ type: 'roster', roster: [{ id: 'cristian-coy', name: 'Cristian Coy', role: 'Agent', active: false, updated_at: new Date(Date.now() + 9e5).toISOString() }] })] });
  ok(own2.ok && R('cristian-coy')[c('role')] === 'Owner' && R('cristian-coy')[c('active')] === true, 'Owner row: never demoted or deactivated');
  // PIN rollback: rep-b changes their own PIN; a stale Owner phone still holds the old hash
  tick();
  post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({ id: 'rep-b', name: 'Rep B', rev: R('rep-b')[c('rev')] }, base, { pin: DFhash('rep-b:111111'), pin_digits: 6, pin_set_at: new Date().toISOString() })] })] });
  const sb = post({ action: 'pin_login', rep_id: 'rep-b', pin_hash: DFhash('rep-b:111111') }).session; tick();
  post({ session: sb, events: [ev({ type: 'pin_set', pin_hash: DFhash('rep-b:222222'), pin_digits: 6 })] });
  post({ session: own, events: [ev({ type: 'roster', roster: [Object.assign({ id: 'rep-b', name: 'Rep B', rev: 1 }, base, { pin: DFhash('rep-b:111111'), pin_digits: 6, pin_set_at: new Date(Date.now() - 6e4).toISOString() })] })] });
  ok(R('rep-b')[c('pin_hash')] === DFhash('rep-b:222222') && post({ action: 'pin_login', rep_id: 'rep-b', pin_hash: DFhash('rep-b:222222') }).ok, 'a stale Owner phone can never roll back a PIN the rep changed (pin_at stamp)');
}

console.log('\n' + (fail ? 'FAIL' : 'PASS') + ' ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
