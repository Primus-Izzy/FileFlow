// Browser test of FileFlow's main flows: the 300 px sidebar opens the Google Picker dialog
// (Picker.html), the picked items are listed, a target folder is picked for the selected rows and
// the move runs after its exact confirmation, and folders are created in a picked parent folder.
// It also checks how the dialog reports problems. google.script.run is wired to the real server
// code (tools/gas-mock). Google's api.js is replaced by a small fake picker that records how it is
// set up and lets the test pick items; nothing leaves the machine.
//
// Requires Playwright with Chromium: npx playwright install chromium
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createAddonRuntime } from '../tools/gas-mock/index.mjs';
import { loadPlaywright, bridgeScript } from '../tools/ui-harness.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const pw = loadPlaywright();
const FOLDER = 'application/vnd.google-apps.folder';
const XSS_NAME = 'Budget <img src=x onerror="window.__xss=1">.xlsx';
const NOT_SET_UP = 'The file picker is not set up yet. The add-on\'s publisher needs to add PICKER_API_KEY and PICKER_APP_ID to the script properties (see PUBLISHING.md).';

// Served instead of https://apis.google.com/js/api.js: gapi.load and the google.picker classes the
// dialog uses, recording every call; window.__pick(docs) and window.__cancel() act as the user.
const FAKE_PICKER = `(() => {
  const state = window.__pickerState = { built: [], loads: [] };
  window.gapi = { load(name, options) { state.loads.push(name); setTimeout(() => options.callback(), 0); } };
  function DocsView(viewId) { this.viewId = viewId; this.calls = []; }
  ['setEnableDrives', 'setIncludeFolders', 'setSelectFolderEnabled', 'setMode', 'setMimeTypes'].forEach(name => {
    DocsView.prototype[name] = function (...args) { this.calls.push([name, ...args]); return this; };
  });
  function PickerBuilder() { this.calls = []; this.views = []; this.features = []; }
  ['setOAuthToken', 'setDeveloperKey', 'setAppId', 'setOrigin', 'setSize', 'setMaxItems', 'hideTitleBar'].forEach(name => {
    PickerBuilder.prototype[name] = function (...args) { this.calls.push([name, ...args]); return this; };
  });
  PickerBuilder.prototype.addView = function (view) { this.views.push(view); return this; };
  PickerBuilder.prototype.enableFeature = function (feature) { this.features.push(feature); return this; };
  PickerBuilder.prototype.setCallback = function (callback) { this.callback = callback; return this; };
  PickerBuilder.prototype.build = function () {
    const builder = this;
    return { setVisible(visible) {
      state.built.push({ visible, calls: builder.calls, features: builder.features, views: builder.views.map(v => ({ viewId: v.viewId, calls: v.calls })) });
      state.callback = builder.callback;
    } };
  };
  window.google = window.google || {};
  window.google.picker = {
    DocsView, PickerBuilder,
    ViewId: { DOCS: 'all', FOLDERS: 'folders' },
    DocsViewMode: { LIST: 'list', GRID: 'grid' },
    Feature: { MULTISELECT_ENABLED: 'multiselect', NAV_HIDDEN: 'navHidden', SUPPORT_DRIVES: 'supportDrives' },
    Action: { PICKED: 'picked', CANCEL: 'cancel', LOADED: 'loaded' },
    Response: { ACTION: 'action', DOCUMENTS: 'docs' },
    Document: { ID: 'id', NAME: 'name', MIME_TYPE: 'mimeType', URL: 'url' },
  };
  window.__pick = docs => state.callback({ action: 'picked', docs });
  window.__cancel = () => state.callback({ action: 'cancel' });
})();`;
// A picker library without shared drives support.
const FAKE_PICKER_WITHOUT_DRIVES = FAKE_PICKER.replace("'setEnableDrives', ", '').replace(", SUPPORT_DRIVES: 'supportDrives'", '');

/** Shows a sidebar or dialog the runtime opened, wired to the runtime; records server calls and host actions. */
async function openPage(browser, rt, ui, { pickerScript = FAKE_PICKER, height } = {}) {
  const sidebar = ui.type === 'sidebar';
  const page = await browser.newPage({ viewport: sidebar ? { width: 300, height: height || 900 } : { width: Number(ui.width), height: Number(ui.height) } });
  const errors = [];
  const calls = [];
  const host = [];
  page.on('pageerror', e => errors.push(`page error: ${e.message}`));
  page.on('console', m => m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text()) && errors.push(`console.error: ${m.text()}`));
  page.on('dialog', dialog => {
    errors.push(`unexpected browser dialog: ${dialog.message()}`);
    dialog.dismiss();
  });
  // Only the fake picker is served; anything else (Google Fonts, Google's real api.js) is blocked.
  await page.route('**/*', route => {
    const url = route.request().url();
    if (/^(data|blob|about):/.test(url)) return route.continue();
    if (pickerScript && url === 'https://apis.google.com/js/api.js') return route.fulfill({ status: 200, contentType: 'application/javascript', body: pickerScript });
    return route.abort();
  });
  await page.exposeBinding('__gasCall', async (_source, name, argsJson) => {
    const args = JSON.parse(argsJson);
    calls.push({ name, args });
    try {
      const value = rt.callFromClient(name, ...args);
      for (const p of rt.state.clientProblems.splice(0)) errors.push(`unsendable: ${p.problems.join('; ')}`);
      return JSON.stringify({ ok: true, value: value === undefined ? null : value });
    } catch (e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  });
  await page.exposeBinding('__gasHost', async (_source, action) => {
    host.push(action);
  });
  const bridge = `<script>${bridgeScript(rt.functionNames().filter(n => !n.endsWith('_')))}</script>`;
  await page.setContent(ui.html.replace(/<head[^>]*>/i, m => m + bridge), { waitUntil: 'load' });
  return { page, errors, calls, host };
}

/** Opens the dialog the runtime showed last and waits until the (fake) picker is visible. */
async function openPicker(browser, rt, options) {
  const ui = rt.lastUi();
  assert.deepEqual([ui.type, ui.file], ['modal', 'Picker']);
  const dialog = await openPage(browser, rt, ui, options);
  await dialog.page.waitForFunction(() => (window.__pickerState?.built.length ?? 0) > 0);
  return dialog;
}

const lastBuilt = page => page.evaluate(() => window.__pickerState.built.at(-1));

/** Waits until the dialog asked google.script.host to close it; fails after a few seconds. */
async function closed(dialog, ms = 5000) {
  const start = Date.now();
  while (!dialog.host.includes('close')) {
    if (Date.now() - start > ms) throw new Error(`the dialog did not close: ${await dialog.page.textContent('#picker-status')}`);
    await dialog.page.waitForTimeout(50);
  }
}
const doc = (id, name, mimeType) => ({ id, name, mimeType, url: `https://drive.google.com/open?id=${id}`, description: 'not sent', sizeBytes: 123, parentId: 'not sent', serviceId: 'docs' });

function runtime({ pickerSetUp = true } = {}) {
  const rt = createAddonRuntime(SRC, { spreadsheet: { name: 'Drive admin', sheets: { Notes: [['My notes']] } } });
  rt.open('FULL');
  if (pickerSetUp) {
    // Placeholders: the real values are the publisher's API key and Cloud project number.
    rt.state.properties.script.set('PICKER_API_KEY', 'test-picker-key');
    rt.state.properties.script.set('PICKER_APP_ID', '123456789012');
  }
  const ids = JSON.parse(rt.eval(`(function () {
    var projects = DriveApp.createFolder('Projects');
    var archive = DriveApp.createFolder('Archive');
    var budget = projects.createFile(${JSON.stringify(XSS_NAME)}, 'x', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    var quote = projects.createFile('Quote.pdf', 'pdf', 'application/pdf');
    return JSON.stringify({ projects: projects.getId(), archive: archive.getId(), budget: budget.getId(), quote: quote.getId() });
  })()`));
  return { rt, ids };
}

const parentName = (rt, id) => rt.eval(`DriveApp.getFileById('${id}').getParents().next().getName()`);
const fullyInView = (page, selector) => page.$eval(selector, el => {
  const box = el.getBoundingClientRect();
  return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
});

test('pick files to list, pick a target folder for the selected rows, and move after an exact confirmation', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const { rt, ids } = runtime();
  const browser = await pw.chromium.launch();
  try {
    rt.call('showSidebar');
    // A short sidebar, so that the confirmation and the results start below the visible part.
    const sidebar = await openPage(browser, rt, rt.lastUi(), { height: 600 });
    const { page } = sidebar;

    // Pick files and folders: the sidebar asks the server to open the picker dialog.
    await page.fill('#file-types', '');
    await page.click('#pick-list-btn');
    await page.waitForSelector('#status-message .info');
    assert.equal(await page.textContent('#status-message'), 'Pick the files and folders in the window that opened. FileFlow lists them in a new sheet.');
    assert.equal(rt.lastUi().title, 'Pick files and folders to list');

    const list = await openPicker(browser, rt);
    const built = await lastBuilt(list.page);
    const call = name => built.calls.find(c => c[0] === name)?.slice(1);
    assert.deepEqual(call('setOAuthToken'), [rt.eval('ScriptApp.getOAuthToken()')]);
    assert.deepEqual([call('setDeveloperKey'), call('setAppId'), call('setOrigin'), call('setSize'), call('setMaxItems')],
      [['test-picker-key'], ['123456789012'], ['https://docs.google.com'], [598, 423], [500]]);
    assert.deepEqual(built.features.sort(), ['multiselect', 'supportDrives']);
    const filesAndFolders = [['setIncludeFolders', true], ['setSelectFolderEnabled', true], ['setMode', 'list']];
    assert.deepEqual(built.views, [{ viewId: 'all', calls: filesAndFolders }, { viewId: 'all', calls: [['setEnableDrives', true], ...filesAndFolders] }], 'files and folders, in My Drive and in shared drives');
    assert.match(await list.page.textContent('#picker-hint'), /Shift-click or Ctrl-click .* open the folder and select them/);
    assert.equal(await list.page.evaluate(() => document.documentElement.outerHTML.includes('mock-oauth-token')), false, 'the token is not put in the page');

    await list.page.evaluate(docs => window.__pick(docs), [doc(ids.budget, 'Budget.xlsx', 'text/plain'), doc(ids.projects, 'Projects', FOLDER), doc(ids.quote, 'Quote.pdf', 'application/pdf')]);
    await list.page.waitForFunction(() => document.getElementById('picker-status').textContent.startsWith('Listing'));
    await closed(list);
    const sent = list.calls.find(c => c.name === 'usePickedItems').args;
    assert.deepEqual(sent[0], { purpose: 'list', fileTypes: '' });
    assert.deepEqual(sent[1].map(item => Object.keys(item).sort()), [0, 1, 2].map(() => ['id', 'mimeType', 'name', 'url']), 'only the ID, name, type and link are sent');
    assert.deepEqual(rt.values('Picked Files').slice(1).map(r => [r[0], r[10]]), [[XSS_NAME, false], ['Projects', true], ['Quote.pdf', false]]);
    assert.match(rt.state.toasts.at(-1).message, /^Listed 2 files and 1 folder in the sheet "Picked Files"/);
    assert.deepEqual(rt.values('Notes'), [['My notes']]);

    // The user selects the row of the budget, then picks a target folder for it.
    rt.select("'Picked Files'!A2");
    await page.click('.tab[data-tab="operations"]');
    await page.click('.operation-card[data-operation="move"]');
    await page.click('#pick-target-btn');
    await page.waitForFunction(() => /column of 1 selected row\.$/.test(document.getElementById('status-message').textContent));
    const target = await openPicker(browser, rt);
    const targetBuilt = await lastBuilt(target.page);
    assert.deepEqual(targetBuilt.views.map(view => view.calls.at(-1)), [['setMimeTypes', FOLDER], ['setMimeTypes', FOLDER]], 'only folders');
    assert.deepEqual(targetBuilt.features, ['supportDrives'], 'one folder');
    await target.page.evaluate(docs => window.__pick(docs), [doc(ids.archive, 'Archive', FOLDER)]);
    await closed(target);
    assert.equal(rt.values('Picked Files')[1][11], ids.archive);

    // Move: the confirmation lists the file by its Drive name, as text, and nothing moves before Yes.
    await page.click('#execute-btn');
    await page.waitForSelector('#operation-confirm:not(.hidden)');
    assert.match(await page.textContent('#operation-confirm-text'), /^Move 1 item listed in "Picked Files"/);
    assert.deepEqual(await page.locator('#operation-confirm-items li').allTextContents(), [`Row 2: "${XSS_NAME}" to Archive`]);
    assert.equal(await fullyInView(page, '#operation-confirm'), true, 'the whole confirmation is scrolled into view');
    assert.equal(parentName(rt, ids.budget), 'Projects');
    await page.click('#confirm-run-btn');
    await page.waitForSelector('#operation-results .success');
    assert.equal(await page.textContent('#operation-results'), 'Moved 1 item.');
    assert.equal(parentName(rt, ids.budget), 'Archive');
    assert.equal(parentName(rt, ids.quote), 'Projects');

    // Pick target folder without a selected row explains what to do and opens nothing.
    rt.select("'Picked Files'!A1");
    const dialogs = rt.state.ui.length;
    await page.click('#pick-target-btn');
    await page.waitForSelector('#status-message .error');
    assert.match(await page.textContent('#status-message'), /^Select the rows of the items to move or copy first/);
    assert.equal(rt.state.ui.length, dialogs);

    for (const opened of [sidebar, list, target]) assert.equal(await opened.page.evaluate(() => window.__xss), undefined, 'no script ran');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'the sidebar fits 300 px');
    assert.deepEqual([...sidebar.errors, ...list.errors, ...target.errors], []);
  } finally {
    await browser.close();
  }
});

test('the picker dialog explains problems as text: not set up, picker blocked, cancel, a rejected pick', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const browser = await pw.chromium.launch();
  try {
    // The publisher has not added the script properties yet.
    const bare = runtime({ pickerSetUp: false });
    bare.rt.call('quickListFiles');
    const notSetUp = await openPage(browser, bare.rt, bare.rt.lastUi());
    await notSetUp.page.waitForSelector('#picker-status.error');
    assert.equal(await notSetUp.page.textContent('#picker-status'), NOT_SET_UP);
    assert.equal(await notSetUp.page.isVisible('#picker-reopen-btn'), false);
    assert.equal(await notSetUp.page.evaluate(() => window.__pickerState.built.length), 0, 'no picker without the key and app ID');
    await notSetUp.page.click('#picker-close-btn');
    assert.deepEqual(notSetUp.host, ['close']);

    // Google's api.js cannot load (offline, or blocked by an extension).
    const { rt, ids } = runtime();
    rt.call('quickListFiles');
    const blocked = await openPage(browser, rt, rt.lastUi(), { pickerScript: null });
    await blocked.page.waitForSelector('#picker-status.error');
    assert.match(await blocked.page.textContent('#picker-status'), /^The Google file picker could not be loaded\. Check your internet connection/);

    // Cancel closes the dialog and changes nothing. (A picker library without shared drives gets one view.)
    rt.call('quickListFiles');
    const cancelled = await openPicker(browser, rt, { pickerScript: FAKE_PICKER_WITHOUT_DRIVES });
    const single = await lastBuilt(cancelled.page);
    assert.deepEqual([single.views.length, single.features.sort()], [1, ['multiselect', 'navHidden']]);
    await cancelled.page.evaluate(() => window.__cancel());
    await closed(cancelled);
    assert.equal(cancelled.calls.some(c => c.name === 'usePickedItems'), false);
    assert.deepEqual(rt.sheetNames(), ['Notes']);

    // A file picked as the target folder is refused; the name is shown as text and the picker can open again.
    rt.setValues('Ops', [['File ID'], [ids.quote]]);
    rt.select('Ops!A2');
    assert.equal(rt.callFromClient('showPicker', { purpose: 'target' }).success, true);
    const wrong = await openPicker(browser, rt);
    await wrong.page.evaluate(docs => window.__pick(docs), [doc(ids.budget, 'Budget', FOLDER)]);
    await wrong.page.waitForSelector('#picker-status.error');
    assert.equal(await wrong.page.textContent('#picker-status'), `"${XSS_NAME}" is a file. Pick a folder. Nothing was changed.`);
    assert.equal(await wrong.page.evaluate(() => window.__xss), undefined, 'no script ran');
    assert.deepEqual(wrong.host, [], 'the dialog stays open');
    await wrong.page.click('#picker-reopen-btn');
    await wrong.page.waitForFunction(() => window.__pickerState.built.length === 2);
    assert.equal(wrong.calls.filter(c => c.name === 'getPickerConfig').length, 2, 'a fresh token for the new picker');
    await wrong.page.evaluate(docs => window.__pick(docs), [doc(ids.archive, 'Archive', FOLDER)]);
    await closed(wrong);
    assert.deepEqual(bare.rt.values('Notes'), [['My notes']]);
    assert.deepEqual(rt.values('Ops'), [['File ID', 'Target Folder'], [ids.quote, ids.archive]]);

    // Items FileFlow could not open are listed in the dialog, which stays open.
    rt.call('quickListFiles');
    const partly = await openPicker(browser, rt);
    await partly.page.evaluate(docs => window.__pick(docs), [doc(ids.quote, 'Quote.pdf', 'application/pdf'), doc('missing-item-12345', 'Gone', 'text/plain')]);
    await partly.page.waitForSelector('#picker-status.warning');
    assert.match(await partly.page.textContent('#picker-status'), /^Listed 1 file in the sheet "Picked Files".*FileFlow could not open 1 picked item \(see below\)\./);
    assert.deepEqual(await partly.page.locator('#picker-problems li').allTextContents(), ['Item missing-item-12345: FileFlow could not open it.']);
    // A problem line (it can carry Drive's own error text) is shown as text, whatever it contains.
    const markup = 'Item x: <img src=x onerror="window.__xss=1"> <b>busy</b>';
    await partly.page.evaluate(line => showProblems([line]), markup);
    assert.deepEqual(await partly.page.locator('#picker-problems li').allTextContents(), [markup]);
    assert.equal(await partly.page.locator('#picker-problems img, #picker-problems b').count(), 0, 'no markup became elements');
    await partly.page.click('#picker-close-btn');
    assert.deepEqual(partly.host, ['close']);

    assert.deepEqual([...notSetUp.errors, ...blocked.errors, ...cancelled.errors, ...wrong.errors, ...partly.errors], []);
  } finally {
    await browser.close();
  }
});

test('Create Folders from the Organize tab with a parent folder picked for the selected rows', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const { rt, ids } = runtime();
  rt.setValues('Plan', [['Folder Name', 'Notes'], ['Team/Design', 'a'], ['Team/Sales', 'b']]);
  rt.select('Plan!A2:A3');
  const browser = await pw.chromium.launch();
  try {
    rt.call('showSidebar');
    const sidebar = await openPage(browser, rt, rt.lastUi());
    const { page } = sidebar;
    await page.click('.tab[data-tab="organize"]');
    await page.click('#pick-parent-btn');
    await page.waitForFunction(() => /"Parent Folder ID" column of 2 selected rows\.$/.test(document.getElementById('status-message').textContent));
    const parent = await openPicker(browser, rt);
    assert.equal(rt.lastUi().title, 'Pick the parent folder');
    await parent.page.evaluate(docs => window.__pick(docs), [doc(ids.archive, 'Archive', FOLDER)]);
    await closed(parent);
    assert.deepEqual(rt.values('Plan').map(r => r[2]), ['Parent Folder ID', ids.archive, ids.archive]);

    await page.click('#create-btn');
    await page.waitForSelector('#organize-results .success');
    assert.equal(await page.textContent('#organize-results'), 'Created 3 folders; 1 folder already existed and was reused. Folder IDs are in the "Folder ID" column.');
    const tree = rt.eval(`(function walk(f, d) { var out = [d + f.getName()]; var it = f.getFolders(); while (it.hasNext()) out = out.concat(walk(it.next(), d + '-')); return out; })(DriveApp.getFolderById('${ids.archive}'), '').join('|')`);
    assert.equal(tree, 'Archive|-Team|--Design|--Sales');
    assert.deepEqual(rt.values('Plan').map(r => r.length), [4, 4, 4]);

    await page.click('#create-btn');
    await page.waitForFunction(() => /^Created 0 folders\./.test(document.getElementById('organize-results').textContent));
    assert.equal(await page.textContent('#organize-results'), 'Created 0 folders. 2 rows already have a Folder ID and were skipped (clear the Folder ID to create a folder again).');
    assert.deepEqual([...sidebar.errors, ...parent.errors], []);
  } finally {
    await browser.close();
  }
});
