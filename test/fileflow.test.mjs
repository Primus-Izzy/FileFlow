// Unit tests for FileFlow's server code, run against the in-memory Apps Script mock (its DriveApp
// keeps real folders and files, created here through the script's own DriveApp).
//
// The mock's DriveApp can open everything. FileFlow uses the drive.file scope, so some tests put a
// model of that scope in front of it (restrictToPickedItems): only items "picked in the Google
// Picker" and items the script created can be opened, and listing or searching Drive is refused
// and recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAddonRuntime } from '../tools/gas-mock/index.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const HEADERS = ['File Name', 'File ID', 'URL', 'Type', 'MIME Type', 'Size (bytes)', 'Last Updated', 'Owner', 'Folder Path', 'Parent ID', 'Is Folder', 'Target Folder', 'New Name', 'Delete Confirm'];
const NOT_SET_UP = 'The file picker is not set up yet. The add-on\'s publisher needs to add PICKER_API_KEY and PICKER_APP_ID to the script properties (see PUBLISHING.md).';
const NO_ACCESS_ITEM = 'FileFlow can only open files and folders you pick or that it created. Use "Pick files and folders" to give it access.';
const NO_ACCESS_TARGET = 'FileFlow can only use target folders you pick or that it created. Select the row and use "Pick target folder".';
const NO_ACCESS_PARENT = 'FileFlow can only create folders inside folders you pick or that it created. Select the row and use "Pick parent folder".';
const DRIVE = '(globalThis.__fullDriveApp || DriveApp)'; // the mock's full-access DriveApp, for checks

function newRuntime(options = {}) {
  const rt = createAddonRuntime(SRC, { spreadsheet: { name: 'Drive admin', sheets: { Notes: [['My notes'], ['keep']] } }, ...options });
  assert.equal(rt.loadError, null);
  rt.open('FULL');
  return rt;
}

/** Projects/ (Budget 2024.xlsx, =HYPERLINK("x"), 2024/ (Q1 report.pdf, Plan doc)), Archive/, notes.txt */
function buildDrive(rt) {
  return JSON.parse(rt.eval(`(function () {
    var projects = DriveApp.createFolder('Projects');
    var year = projects.createFolder('2024');
    var archive = DriveApp.createFolder('Archive');
    var budget = projects.createFile('Budget 2024.xlsx', 'x'.repeat(2048), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    var tricky = projects.createFile('=HYPERLINK("x")', 'hello', 'text/plain');
    var report = year.createFile('Q1 report.pdf', 'pdf-bytes', 'application/pdf');
    var doc = year.createFile('Plan', '', 'application/vnd.google-apps.document');
    var notes = DriveApp.createFile('notes.txt', 'root file', 'text/plain');
    return JSON.stringify({ projects: projects.getId(), year: year.getId(), archive: archive.getId(), budget: budget.getId(),
      tricky: tricky.getId(), report: report.getId(), doc: doc.getId(), notes: notes.getId() });
  })()`));
}

/**
 * Puts a model of the drive.file scope in front of the mock's DriveApp: getFileById/getFolderById
 * open only picked or created items (anything else fails like Drive does), a folder that was not
 * picked can still be named by its ID as a parent but not read, and every call that lists or
 * searches Drive is refused and recorded in violations().
 */
function restrictToPickedItems(rt) {
  rt.eval(`(function (full) {
    var NO_ACCESS = 'No item with the given ID could be found. Or perhaps you do not have permission to access it.';
    var LISTING = ['getRootFolder', 'getFiles', 'getFolders', 'searchFiles', 'searchFolders', 'getFilesByName', 'getFoldersByName',
      'getFilesByType', 'getTrashedFiles', 'continueFileIterator', 'continueFolderIterator'];
    var allowed = {};
    var violations = [];
    var targets = new WeakMap();
    function refuse(where) {
      violations.push(where);
      throw new Error(where + ' lists or searches Drive, which the drive.file scope does not allow.');
    }
    function unwrap(value) { return value && targets.has(value) ? targets.get(value) : value; }
    function allow(item) { allowed[item.getId()] = true; return wrap(item); }
    function iterator(it) {
      return { hasNext: function () { return it.hasNext(); }, next: function () { return wrap(it.next()); } };
    }
    function wrap(item) {
      var proxy = new Proxy(item, {
        get: function (target, key) {
          var value = target[key];
          if (typeof value !== 'function') return value;
          if (LISTING.indexOf(key) >= 0) return function () { refuse('Folder.' + String(key)); };
          if (key === 'getId') return function () { return target.getId(); };
          return function () {
            if (!allowed[target.getId()]) throw new Error(NO_ACCESS);
            var result = value.apply(target, Array.prototype.map.call(arguments, unwrap));
            if (key === 'createFolder' || key === 'createFile' || key === 'makeCopy') return allow(result);
            if (key === 'getParents') return iterator(result);
            return result === target ? proxy : result;
          };
        }
      });
      targets.set(proxy, item);
      return proxy;
    }
    var app = new Proxy(full, {
      get: function (target, key) {
        var value = target[key];
        if (typeof value !== 'function') return value;
        if (LISTING.indexOf(key) >= 0) return function () { refuse('DriveApp.' + String(key)); };
        if (key === 'getFileById' || key === 'getFolderById') {
          return function (id) {
            if (!allowed[String(id)]) throw new Error(NO_ACCESS);
            return wrap(value.call(target, id));
          };
        }
        if (key === 'createFolder' || key === 'createFile') return function () { return allow(value.apply(target, arguments)); };
        return function () { return value.apply(target, arguments); };
      }
    });
    globalThis.__fullDriveApp = full;
    globalThis.__driveFile = {
      pick: function (ids) { ids.forEach(function (id) { allowed[id] = true; }); },
      revoke: function (ids) { ids.forEach(function (id) { delete allowed[id]; }); },
      violations: violations
    };
    DriveApp = app;
  })(DriveApp)`);
  rt.driveFile = true;
  return {
    revoke: ids => rt.eval(`__driveFile.revoke(${JSON.stringify(ids)})`),
    violations: () => JSON.parse(rt.eval('JSON.stringify(__driveFile.violations)')),
  };
}

/**
 * What the Picker dialog sends for these items. Picking grants access under the drive.file model
 * (grant: false sends items FileFlow cannot open). The name and type are wrong on purpose: the
 * server must read them from Drive.
 */
function pickerSends(rt, ids, { grant = true } = {}) {
  if (rt.driveFile && grant) rt.eval(`__driveFile.pick(${JSON.stringify(ids)})`);
  return ids.map(id => ({ id, name: 'name from the picker', mimeType: 'application/octet-stream', url: `https://drive.google.com/open?id=${id}` }));
}

/** usePickedItems through google.script.run; the result must reach the dialog. */
function usePicked(rt, request, items) {
  const result = rt.callFromClient('usePickedItems', request, items);
  assert.deepEqual(rt.state.clientProblems.splice(0), [], 'the result reaches the dialog');
  return result;
}

/** Lists the picked items, then edits(rowsByName) fills operation columns; returns the sheet name. */
function listAndEdit(rt, ids, edits = {}) {
  const result = usePicked(rt, { purpose: 'list' }, pickerSends(rt, ids));
  assert.equal(result.success, true, result.error);
  for (const [name, cells] of Object.entries(edits)) {
    const row = rowOf(rt, result.sheetName, name);
    assert.ok(row > 0, name);
    for (const [header, value] of Object.entries(cells)) setCell(rt, result.sheetName, row, HEADERS.indexOf(header) + 1, value);
  }
  return result.sheetName;
}

const projectItems = ids => [ids.budget, ids.tricky, ids.year, ids.report, ids.doc];
const parentName = (rt, id) => rt.eval(`(function () { var item; try { item = ${DRIVE}.getFileById('${id}'); } catch (e) { item = ${DRIVE}.getFolderById('${id}'); } return item.getParents().next().getName(); })()`);
const fileName = (rt, id) => rt.eval(`${DRIVE}.getFileById('${id}').getName()`);
const isTrashed = (rt, id) => rt.eval(`(function () { try { return ${DRIVE}.getFileById('${id}').isTrashed(); } catch (e) { return ${DRIVE}.getFolderById('${id}').isTrashed(); } })()`);
const folderTree = (rt, id) => rt.eval(`(function walk(f, d) { var out = [d + f.getName()]; var it = f.getFolders(); while (it.hasNext()) out = out.concat(walk(it.next(), d + '-')); return out; })(${id ? `${DRIVE}.getFolderById('${id}')` : `${DRIVE}.getRootFolder()`}, '').join('|')`);
const column = (rt, sheet, header) => {
  const rows = rt.values(sheet);
  const index = rows[0].indexOf(header);
  return rows.slice(1).map(row => row[index]);
};
const setCell = (rt, sheet, row, col, value) => rt.eval(`SpreadsheetApp.getActive().getSheetByName(${JSON.stringify(sheet)}).getRange(${row}, ${col}).setValue(${JSON.stringify(value)})`);
const rowOf = (rt, sheet, name) => rt.values(sheet).findIndex(r => r[0] === name) + 1;
const dialogSettings = html => JSON.parse(html.match(/data-settings="([^"]*)"/)[1]
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));

/** previewFileOperation through google.script.run; the result must be sendable. */
function preview(rt, config) {
  const result = rt.callFromClient('previewFileOperation', config);
  assert.deepEqual(rt.state.clientProblems.splice(0), [], 'the preview reaches the sidebar');
  return result;
}

function apply(rt, plan) {
  const result = rt.callFromClient('applyFileOperation', plan);
  assert.deepEqual(rt.state.clientProblems.splice(0), [], 'the result reaches the sidebar');
  return result;
}

test('onOpen builds the menu in AuthMode.NONE; the sidebar offers the pickers; About explains the access', () => {
  const rt = createAddonRuntime(SRC);
  const items = rt.open('NONE');
  assert.deepEqual(items.map(i => i.caption), ['Open File Manager', 'List Files', 'Create Folders', 'About FileFlow']);
  assert.ok(rt.state.menus.at(-1).isAddon);
  rt.call('showSidebar');
  const html = rt.lastUi().html;
  assert.equal(rt.lastUi().type, 'sidebar');
  for (const call of ['showPicker', 'previewFileOperation', 'applyFileOperation', 'createFolders']) assert.match(html, new RegExp(`\\.${call}\\(`));
  for (const label of ['Pick files and folders', 'Pick target folder', 'Pick parent folder']) assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /browseFolder|listFilesToSheet|Include subfolders|My Drive\)|Browse</, 'no folder browser and no whole-Drive listing');
  assert.equal(rt.lastUi().width ?? null, null, 'no ignored setWidth on a sidebar');
  rt.call('showAbout');
  const about = rt.state.alerts.at(-1).prompt;
  assert.match(about, /FileFlow v1\.2/);
  assert.match(about, /FileFlow can only open the files and folders you pick and the folders it creates/);
  assert.match(about, /Author: Isreal Oyarinde/);
});

test('the manifest asks for drive.file only, and no code lists or searches Drive', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'appsscript.json'), 'utf8'));
  assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/drive.file'));
  assert.equal(manifest.oauthScopes.filter(scope => /\/auth\/drive(\.readonly)?$/.test(scope)).length, 0, 'no full Drive scope');
  const wholeDrive = /\b(getRootFolder|getFiles|getFolders|searchFiles|searchFolders|getFilesByName|getFoldersByName|getFilesByType|getTrashedFiles|continueFileIterator|continueFolderIterator)\s*\(|\bDrive\.(Files|Children|Parents|Drives)\b/;
  for (const file of fs.readdirSync(SRC)) {
    const text = fs.readFileSync(path.join(SRC, file), 'utf8');
    assert.doesNotMatch(text, wholeDrive, `${file} lists or searches Drive`);
    assert.doesNotMatch(text, /AIza[0-9A-Za-z_-]{20,}|ya29\./, `${file} contains no key or token`);
  }
  const picker = fs.readFileSync(path.join(SRC, 'Picker.html'), 'utf8');
  assert.match(picker, /<script src="https:\/\/apis\.google\.com\/js\/api\.js"/);
  for (const call of ['.setOAuthToken(config.token)', '.setDeveloperKey(config.apiKey)', '.setAppId(config.appId)', '.setOrigin(google.script.host.origin)',
    'google.picker.Feature.MULTISELECT_ENABLED', '.getPickerConfig()', '.usePickedItems(settings.request, items)']) {
    assert.ok(picker.includes(call), call);
  }
  assert.doesNotMatch(picker, /innerHTML|console\.|localStorage|sessionStorage/, 'messages are text; the token is not logged or stored');
});

test('getPickerConfig needs both script properties and never stores or logs the token', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  assert.throws(() => rt.callFromClient('getPickerConfig'), error => error.message === NOT_SET_UP);
  rt.state.properties.script.set('PICKER_API_KEY', 'test-picker-key');
  assert.throws(() => rt.callFromClient('getPickerConfig'), error => error.message === NOT_SET_UP, 'the app ID is missing');
  rt.state.properties.script.delete('PICKER_API_KEY');
  rt.state.properties.script.set('PICKER_APP_ID', '123456789012');
  assert.throws(() => rt.callFromClient('getPickerConfig'), error => error.message === NOT_SET_UP, 'the API key is missing');
  rt.state.properties.script.set('PICKER_API_KEY', '   ');
  assert.throws(() => rt.callFromClient('getPickerConfig'), error => error.message === NOT_SET_UP, 'a blank key counts as missing');

  rt.state.properties.script.set('PICKER_API_KEY', ' test-picker-key ');
  const token = rt.eval('ScriptApp.getOAuthToken()');
  assert.deepEqual(rt.callFromClient('getPickerConfig'), { token, apiKey: 'test-picker-key', appId: '123456789012' });

  // A whole pick: open the dialog, get the config, list the picked items.
  rt.callFromClient('showPicker', { purpose: 'list' });
  rt.callFromClient('getPickerConfig');
  usePicked(rt, { purpose: 'list' }, pickerSends(rt, [ids.budget]));
  const everywhere = JSON.stringify({
    logs: rt.state.logs,
    properties: Object.fromEntries(Object.entries(rt.state.properties).map(([kind, map]) => [kind, [...map.entries()]])),
    sheets: rt.sheetNames().map(name => rt.values(name)),
    toasts: rt.state.toasts,
    alerts: rt.state.alerts,
    pages: rt.state.ui.map(ui => ui.html),
  });
  assert.equal(everywhere.includes(token), false, 'the token is not in logs, properties, sheets, messages or pages');
  assert.equal(rt.state.properties.script.size, 2, 'nothing else is stored');
});

test('Pick buttons and the List Files menu open the picker dialog for their purpose; unknown requests are refused', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const opened = rt.callFromClient('showPicker', { purpose: 'list', fileTypes: 'pdf <img src=x onerror=alert(1)>', extra: 'ignored' });
  assert.deepEqual(opened, { success: true, message: 'Pick the files and folders in the window that opened. FileFlow lists them in a new sheet.' });
  const dialog = rt.lastUi();
  assert.deepEqual([dialog.type, dialog.title, dialog.file, Number(dialog.width), Number(dialog.height)], ['modal', 'Pick files and folders to list', 'Picker', 600, 425]);
  assert.equal(dialog.html.includes('<img'), false, 'the request is escaped in the page');
  const settings = dialogSettings(dialog.html);
  assert.deepEqual(settings.request, { purpose: 'list', fileTypes: 'pdf <img src=x onerror=alert(1)>' }, 'only the fields of the purpose');
  assert.deepEqual([settings.foldersOnly, settings.multiselect, settings.maxItems, settings.width, settings.height], [false, true, 500, 600, 425]);
  assert.match(settings.hint, /Shift-click or Ctrl-click/);

  const sheet = listAndEdit(rt, [ids.budget, ids.report]);
  rt.select(`'${sheet}'!A2:A3`);
  const target = rt.callFromClient('showPicker', { purpose: 'target', column: 'Target Folder', idColumn: 'File ID' });
  assert.equal(target.message, 'Pick the target folder in the window that opened. FileFlow writes its ID into the "Target Folder" column of 2 selected rows.');
  assert.equal(rt.lastUi().title, 'Pick the target folder');
  const targetSettings = dialogSettings(rt.lastUi().html);
  assert.deepEqual([targetSettings.request, targetSettings.foldersOnly, targetSettings.multiselect, targetSettings.maxItems],
    [{ purpose: 'target', column: 'Target Folder', idColumn: 'File ID' }, true, false, 1]);

  const dialogs = rt.state.ui.length;
  for (const bad of [null, {}, { purpose: 'everything' }, { purpose: 'toString' }, { purpose: ['list'] }]) {
    assert.deepEqual(rt.callFromClient('showPicker', bad), { success: false, error: 'Unknown picker request. Nothing was changed.' });
    assert.equal(usePicked(rt, bad, pickerSends(rt, [ids.budget])).error, 'Unknown picker request. Nothing was changed.');
  }
  assert.equal(rt.state.ui.length, dialogs, 'no dialog opened');

  rt.call('quickListFiles');
  assert.deepEqual([rt.lastUi().type, rt.lastUi().title, rt.state.prompts.length], ['modal', 'Pick files and folders to list', 0], 'the menu opens the picker without asking for a folder');
  assert.equal(dialogSettings(rt.lastUi().html).request.purpose, 'list');
});

test('picked items are checked before anything happens', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheets = rt.sheetNames();
  const list = { purpose: 'list' };
  const fine = pickerSends(rt, [ids.budget])[0];
  const cases = [
    [null, 'Nothing was picked. Nothing was changed.'],
    ['drive-file-4', 'Nothing was picked. Nothing was changed.'],
    [{ id: ids.budget }, 'Nothing was picked. Nothing was changed.'],
    [[], 'Nothing was picked. Nothing was changed.'],
    [[fine, { ...fine, id: '../../etc/passwd' }], 'The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.'],
    [[{ ...fine, id: 'short' }], 'The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.'],
    [[{ ...fine, id: 'has spaces in it' }], 'The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.'],
    [[{ ...fine, id: 12345678901234 }], 'The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.'],
    [[{ ...fine, id: { toString: 'x' } }], 'The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.'],
    [['drive-file-4'], 'The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.'],
    [Array.from({ length: 501 }, () => fine), 'Pick at most 500 items at a time. Nothing was changed.'],
  ];
  for (const [items, error] of cases) assert.equal(usePicked(rt, list, items).error, error, JSON.stringify(items).slice(0, 80));
  rt.select('Notes!A1');
  assert.equal(usePicked(rt, { purpose: 'target' }, pickerSends(rt, [ids.archive, ids.projects])).error, 'Pick one folder. Nothing was changed.');
  assert.deepEqual(rt.sheetNames(), sheets, 'no sheet was added');
  assert.deepEqual(rt.state.toasts, []);
});

test('List Files lists the picked files and folders in a new sheet; a folder is listed without its contents', () => {
  const rt = newRuntime({ timeZone: 'Asia/Tokyo' });
  const ids = buildDrive(rt);
  const result = usePicked(rt, { purpose: 'list' }, pickerSends(rt, [...projectItems(ids), ids.budget]));
  assert.equal(result.message, 'Listed 4 files and 1 folder in the sheet "Picked Files" (2.0 KB). The folder is listed without its contents: to list the files in a folder, open it in the picker and select them.');
  assert.deepEqual([result.sheetName, result.files, result.folders, result.problems], ['Picked Files', 4, 1, []]);
  const rows = rt.values('Picked Files');
  assert.deepEqual(rows[0], HEADERS);
  assert.deepEqual(rows.slice(1).map(r => [r[0], r[3], r[4], r[5], r[8], r[10]]), [
    ['Budget 2024.xlsx', 'Microsoft Excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048, 'My Drive/Projects', false],
    ['=HYPERLINK("x")', 'Text', 'text/plain', 5, 'My Drive/Projects', false],
    ['2024', 'Folder', 'application/vnd.google-apps.folder', '', 'My Drive/Projects', true],
    ['Q1 report.pdf', 'PDF', 'application/pdf', 9, 'My Drive/Projects/2024', false],
    ['Plan', 'Google Docs', 'application/vnd.google-apps.document', '', 'My Drive/Projects/2024', false],
  ], 'names and types come from Drive, not from the picker; a duplicate pick is listed once');
  assert.deepEqual([rows[1][1], rows[1][9], rows[4][9]], [ids.budget, ids.projects, ids.year]);
  assert.match(rows[1][2], /^https:\/\/drive\.google\.com\//);
  assert.ok(Object.prototype.toString.call(rows[1][6]) === '[object Date]', 'Last Updated is a real date');
  assert.deepEqual(rows.slice(1).map(r => r.slice(11)), Array.from({ length: 5 }, () => ['', '', '']), 'empty operation columns');
  assert.deepEqual(rt.formulas('Picked Files'), [], 'a file named like a formula stays text');
  assert.equal(rt.sheet('Picked Files')._fmt(2, 7).numberFormat, 'yyyy-mm-dd hh:mm');
  assert.equal(rt.spreadsheet.getActiveSheet().getName(), 'Picked Files');
  assert.deepEqual(rt.state.toasts.at(-1), { message: result.message, title: 'FileFlow', timeoutSeconds: 10 });
  assert.deepEqual(rt.values('Notes'), [['My notes'], ['keep']], 'the sheet that was active is never cleared');
  assert.equal(usePicked(rt, { purpose: 'list' }, pickerSends(rt, [ids.notes])).sheetName, 'Picked Files (2)', 'listing again uses a new sheet');

  const own = newRuntime({ spreadsheet: { name: 'Drive admin', sheets: { 'Picked Files': [['Our own list'], ['do not lose this']] } } });
  const ownIds = buildDrive(own);
  assert.equal(usePicked(own, { purpose: 'list' }, pickerSends(own, [ownIds.budget])).sheetName, 'Picked Files (2)');
  assert.deepEqual(own.values('Picked Files'), [['Our own list'], ['do not lose this']], 'a sheet of the user is never overwritten');
});

test('drive.file: the type filter, picked items FileFlow cannot open, and folder paths it cannot see', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const drive = restrictToPickedItems(rt);
  const filtered = usePicked(rt, { purpose: 'list', fileTypes: '.PDF, docs' }, pickerSends(rt, [ids.budget, ids.year, ids.report, ids.doc]));
  assert.deepEqual(column(rt, filtered.sheetName, 'File Name'), ['Q1 report.pdf', 'Plan'], 'by extension or type; folders are left out');
  assert.match(filtered.message, /2 picked items did not match the types "\.PDF, docs" and were left out \(folders are left out when you filter by type\)\./);
  // The folder 2024 was picked, the folders above it were not: their IDs are known, their names are not.
  assert.deepEqual(rt.values(filtered.sheetName).slice(1).map(r => [r[8], r[9]]), [['2024', ids.year], ['2024', ids.year]]);

  const unopened = pickerSends(rt, [ids.notes], { grant: false });
  const partly = usePicked(rt, { purpose: 'list' }, [...pickerSends(rt, [ids.archive]), ...unopened]);
  assert.equal(partly.success, true);
  assert.match(partly.message, /^Listed 1 folder in the sheet "Picked Files \(2\)"\. The folder is listed without its contents: .* FileFlow could not open 1 picked item \(see below\)\.$/);
  assert.deepEqual(partly.problems, [`Item ${ids.notes}: FileFlow could not open it.`]);
  const myDrive = rt.eval(`${DRIVE}.getRootFolder().getId()`);
  assert.deepEqual(rt.values(partly.sheetName)[1].slice(8, 10), ['', myDrive], 'the name of My Drive is not readable either');
  const none = usePicked(rt, { purpose: 'list' }, [...unopened, ...pickerSends(rt, [ids.projects], { grant: false })]);
  assert.equal(none.success, false);
  assert.match(none.error, /^Nothing was listed\. FileFlow could not open 2 picked items \(see below\)\. If this keeps happening, the add-on's publisher should check that PICKER_APP_ID is the project number/);
  assert.equal(none.problems.length, 2);
  assert.equal(rt.sheetNames().length, 3, 'no empty sheet is added');
  assert.deepEqual(drive.violations(), []);
});

test('drive.file: Pick target folder fills the selected rows, and the move then works', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const drive = restrictToPickedItems(rt);
  const sheet = listAndEdit(rt, [ids.budget, ids.tricky, ids.report]);
  rt.select(`'${sheet}'!B2:C3`);
  assert.match(rt.callFromClient('showPicker', { purpose: 'target' }).message, /"Target Folder" column of 2 selected rows\.$/);
  const set = usePicked(rt, { purpose: 'target', column: 'Target Folder', idColumn: 'File ID' }, pickerSends(rt, [ids.archive]));
  assert.deepEqual(set, { success: true, folderName: 'Archive', rows: 2, problems: [], message: 'Target folder "Archive" set for 2 rows in the "Target Folder" column.' });
  assert.equal(rt.state.toasts.at(-1).message, set.message);
  assert.deepEqual(column(rt, sheet, 'Target Folder'), [ids.archive, ids.archive, '']);

  const shown = preview(rt, { operation: 'move' });
  assert.deepEqual(shown.items, [{ row: 2, text: '"Budget 2024.xlsx" to Archive' }, { row: 3, text: '"=HYPERLINK("x")" to Archive' }]);
  assert.equal(apply(rt, shown.plan).message, 'Moved 2 items.');
  assert.deepEqual([parentName(rt, ids.budget), parentName(rt, ids.tricky), parentName(rt, ids.report)], ['Archive', 'Archive', '2024']);

  rt.select(`'${sheet}'!A4`);
  assert.equal(usePicked(rt, { purpose: 'target' }, pickerSends(rt, [ids.report])).error, '"Q1 report.pdf" is a file. Pick a folder. Nothing was changed.');
  assert.equal(usePicked(rt, { purpose: 'target' }, pickerSends(rt, [ids.year], { grant: false })).error,
    'FileFlow could not open the picked folder. Nothing was changed. If this keeps happening, the add-on\'s publisher should check that PICKER_APP_ID is the project number of the add-on\'s Google Cloud project (see PUBLISHING.md).');
  assert.equal(column(rt, sheet, 'Target Folder')[2], '');
  rt.select(`'${sheet}'!A1`);
  const dialogs = rt.state.ui.length;
  assert.equal(rt.callFromClient('showPicker', { purpose: 'target' }).error, 'Select the rows of the items to move or copy first (rows with a File ID), then click Pick target folder.');
  assert.equal(rt.state.ui.length, dialogs, 'no dialog without selected rows');

  // A sheet of the user without the column gets it.
  rt.setValues('Ops', [['File ID', 'Notes'], [ids.report, '=1+1']]);
  rt.select('Ops!A2');
  assert.equal(usePicked(rt, { purpose: 'target' }, pickerSends(rt, [ids.archive])).rows, 1);
  assert.deepEqual(rt.values('Ops'), [['File ID', 'Notes', 'Target Folder'], [ids.report, 2, ids.archive]]);
  assert.deepEqual(rt.formulas('Ops').map(f => f.formula), ['=1+1']);
  assert.deepEqual(drive.violations(), []);
});

test('drive.file: rows FileFlow cannot open get a clear message in the FileFlow Result column', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const drive = restrictToPickedItems(rt);
  pickerSends(rt, [ids.budget, ids.report, ids.archive]);
  rt.setValues('Ops', [['File ID', 'Target Folder', 'New Name'], [ids.notes, ids.archive, 'x'], [ids.budget, ids.projects, ''], [ids.report, ids.archive, '']]);
  rt.select('Ops!A1');
  const shown = preview(rt, { operation: 'move' });
  assert.deepEqual(shown.items, [{ row: 4, text: '"Q1 report.pdf" to Archive' }]);
  assert.deepEqual(shown.problems, [`Row 2: ${NO_ACCESS_ITEM}`, `Row 3: ${NO_ACCESS_TARGET}`]);
  assert.match(shown.message, /2 rows have problems and are left out \(see below and the FileFlow Result column\)\./);
  assert.deepEqual(column(rt, 'Ops', 'FileFlow Result'), [`Not done: ${NO_ACCESS_ITEM}`, `Not done: ${NO_ACCESS_TARGET}`, '']);
  assert.equal(parentName(rt, ids.report), '2024', 'the preview moved nothing');

  // Access to the planned file goes away before the confirmation: the row fails with the same message.
  drive.revoke([ids.report]);
  const result = apply(rt, shown.plan);
  assert.deepEqual([result.succeeded, result.failed, result.errors], [0, 1, [`Row 4: ${NO_ACCESS_ITEM}`]]);
  assert.deepEqual(column(rt, 'Ops', 'FileFlow Result'), [`Not done: ${NO_ACCESS_ITEM}`, `Not done: ${NO_ACCESS_TARGET}`, `Error: ${NO_ACCESS_ITEM}`]);

  const renaming = preview(rt, { operation: 'rename' });
  assert.deepEqual([renaming.count, renaming.problems], [0, [`Row 2: ${NO_ACCESS_ITEM}`]]);
  const texts = JSON.stringify([rt.values('Ops'), shown, result, renaming]);
  assert.doesNotMatch(texts, /Exception|No item with the given ID|\bat \w+ \(/, 'no raw Drive errors or stack traces');
  assert.deepEqual(drive.violations(), []);
});

test('move: the preview lists the real items and changes nothing; the run moves exactly those and records the results', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, projectItems(ids), {
    'Budget 2024.xlsx': { 'Target Folder': `https://drive.google.com/drive/folders/${ids.archive}` },
    2024: { 'Target Folder': ids.archive },
  });
  // The sheet's File Name cell is not trusted: the confirmation shows the name Drive has.
  setCell(rt, sheet, rowOf(rt, sheet, 'Budget 2024.xlsx'), 1, 'Harmless old draft');
  const shown = preview(rt, { operation: 'move' });
  assert.equal(shown.count, 2);
  assert.equal(shown.message, `Move 2 items listed in "${sheet}" to their target folders? Folders are moved with everything inside them.`);
  assert.deepEqual(shown.items, [{ row: 2, text: '"Budget 2024.xlsx" to Archive' }, { row: 4, text: 'folder "2024" to Archive' }]);
  assert.deepEqual(shown.plan.jobs.map(j => [j.row, j.id]), [[2, ids.budget], [4, ids.year]]);
  assert.equal(parentName(rt, ids.budget), 'Projects', 'a preview changes nothing');
  assert.equal(rt.values(sheet)[0].includes('FileFlow Result'), false, 'nor the sheet, when every row can be done');

  const result = apply(rt, shown.plan);
  assert.deepEqual([result.succeeded, result.failed, result.changed, result.message], [2, 0, 0, 'Moved 2 items.']);
  assert.equal(parentName(rt, ids.budget), 'Archive');
  assert.equal(parentName(rt, ids.year), 'Archive', 'folders move too');
  assert.equal(parentName(rt, ids.tricky), 'Projects', 'rows without a target are left alone');
  assert.deepEqual(column(rt, sheet, 'FileFlow Result'), ['Moved to Archive', '', 'Moved to Archive', '', '']);

  const again = preview(rt, { operation: 'move' });
  assert.equal(again.count, 0, 'items already in their target folder are left out');
  assert.match(again.message, /^Nothing to change\. 2 rows are already done and left out\./);
});

test('the run never acts on more than the confirmation showed', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, projectItems(ids), {
    'Budget 2024.xlsx': { 'Delete Confirm': 'DELETE' },
    'Q1 report.pdf': { 'Delete Confirm': 'DELETE' },
  });
  const shown = preview(rt, { operation: 'trash' });
  assert.equal(shown.count, 2);
  // While the confirmation is open, a collaborator marks another file and unmarks a planned one.
  setCell(rt, sheet, rowOf(rt, sheet, 'Plan'), 14, 'DELETE');
  setCell(rt, sheet, rowOf(rt, sheet, 'Q1 report.pdf'), 14, '');
  // And the user switches to another sheet before confirming.
  rt.select('Notes!A1');
  const result = apply(rt, shown.plan);
  assert.deepEqual([result.succeeded, result.changed], [1, 1]);
  assert.deepEqual(result.errors, [`Row ${rowOf(rt, sheet, 'Q1 report.pdf')}: changed after the confirmation, so it was left alone.`]);
  assert.match(result.message, /^Moved 1 item to the trash\. 1 row was changed after the confirmation and left alone;/);
  assert.equal(isTrashed(rt, ids.budget), true, 'the planned, unchanged row is done on the planned sheet');
  assert.equal(isTrashed(rt, ids.report), false, 'a row unmarked after the confirmation is left alone');
  assert.equal(isTrashed(rt, ids.doc), false, 'a row marked after the confirmation is never touched');
  assert.deepEqual(rt.values('Notes'), [['My notes'], ['keep']], 'the active sheet is not the one used');

  // A row that now holds another file (rows inserted above it) is left alone too.
  const moved = listAndEdit(rt, projectItems(ids), { 'Q1 report.pdf': { 'Target Folder': ids.archive } });
  const moveShown = preview(rt, { operation: 'move' });
  assert.equal(moveShown.count, 1);
  rt.eval(`SpreadsheetApp.getActive().getSheetByName(${JSON.stringify(moved)}).insertRowBefore(2)`);
  const shifted = apply(rt, moveShown.plan);
  assert.deepEqual([shifted.succeeded, shifted.changed], [0, 1]);
  assert.equal(parentName(rt, ids.report), '2024');
});

test('a confirmation that no longer fits the spreadsheet, or was tampered with, changes nothing', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, projectItems(ids), { 'Budget 2024.xlsx': { 'Target Folder': ids.archive } });
  const shown = preview(rt, { operation: 'move' });

  for (const bad of [null, {}, { ...shown.plan, operation: 'delete-forever' }, { ...shown.plan, jobs: [] },
    { ...shown.plan, jobs: [{ row: 1, id: ids.budget, target: ids.archive }] },
    { ...shown.plan, jobs: [{ row: 2, id: 'x', target: ids.archive }] },
    { ...shown.plan, jobs: Array.from({ length: 201 }, () => shown.plan.jobs[0]) }]) {
    assert.match(apply(rt, bad).error, /This confirmation is not valid any more\. Nothing was changed/);
  }
  // A plan pointing at another file than the row holds.
  const forged = apply(rt, { ...shown.plan, jobs: [{ ...shown.plan.jobs[0], id: ids.notes }] });
  assert.deepEqual([forged.succeeded, forged.changed], [0, 1]);
  assert.equal(parentName(rt, ids.notes), 'My Drive');

  rt.eval(`SpreadsheetApp.getActive().getSheetByName(${JSON.stringify(sheet)}).deleteColumn(12)`);
  assert.match(apply(rt, shown.plan).error, /The column "Target Folder" is no longer in the sheet\. Nothing was changed/);
  rt.eval(`SpreadsheetApp.getActive().deleteSheet(SpreadsheetApp.getActive().getSheetByName(${JSON.stringify(sheet)}))`);
  assert.match(apply(rt, shown.plan).error, /no longer exists\. Nothing was changed/);
  assert.equal(parentName(rt, ids.budget), 'Projects');
});

test('copy: copies files with new names into the target, refuses folders in the preview and never copies a row twice', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, projectItems(ids), {
    'Budget 2024.xlsx': { 'Target Folder': ids.archive, 'New Name': 'Budget copy.xlsx' },
    'Q1 report.pdf': { 'Target Folder': ids.archive },
    2024: { 'Target Folder': ids.archive },
  });
  const shown = preview(rt, { operation: 'copy' });
  assert.deepEqual(shown.items, [{ row: 2, text: '"Budget 2024.xlsx" to Archive as "Budget copy.xlsx"' }, { row: 5, text: '"Q1 report.pdf" to Archive' }]);
  assert.deepEqual(shown.problems, ['Row 4: Folders cannot be copied; only files.']);
  assert.match(shown.message, /1 row has a problem and is left out \(see below and the FileFlow Result column\)\./);
  assert.deepEqual(column(rt, sheet, 'FileFlow Result'), ['', '', 'Not done: Folders cannot be copied; only files.', '', '']);
  const result = apply(rt, shown.plan);
  assert.deepEqual([result.succeeded, result.failed], [2, 0]);
  const archived = JSON.parse(rt.eval(`(function () { var it = ${DRIVE}.getFolderById('${ids.archive}').getFiles(); var out = []; while (it.hasNext()) out.push(it.next().getName()); return JSON.stringify(out.sort()); })()`));
  assert.deepEqual(archived, ['Budget copy.xlsx', 'Q1 report.pdf']);
  assert.equal(fileName(rt, ids.budget), 'Budget 2024.xlsx', 'the original keeps its name');
  assert.match(column(rt, sheet, 'FileFlow Result')[0], /^Copied to Archive \(new ID drive-file-\d+\)$/);

  const again = preview(rt, { operation: 'copy' });
  assert.equal(again.count, 0, 'copied rows are skipped; only the folder row is left, and it cannot be copied');
  assert.deepEqual(again.problems, ['Row 4: Folders cannot be copied; only files.']);
  // Applying the same confirmation twice does not copy again either.
  const twice = apply(rt, shown.plan);
  assert.deepEqual([twice.succeeded, twice.changed], [0, 2]);
  assert.equal(rt.eval(`(function () { var it = ${DRIVE}.getFolderById('${ids.archive}').getFiles(); var n = 0; while (it.hasNext()) { it.next(); n++; } return n; })()`), 2);
});

test('rename and trash change only the rows that are filled in; a trashed folder is announced with its contents', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, projectItems(ids), {
    'Budget 2024.xlsx': { 'New Name': 'Budget FY24.xlsx', 'Delete Confirm': 'delete' },
    'Q1 report.pdf': { 'New Name': 'Q1 report.pdf', 'Delete Confirm': 'yes' },
    2024: { 'Delete Confirm': 'Delete' },
  });
  const renaming = preview(rt, { operation: 'rename' });
  assert.deepEqual(renaming.items, [{ row: 2, text: '"Budget 2024.xlsx" to "Budget FY24.xlsx"' }]);
  assert.match(renaming.message, /^Rename 1 item listed in ".*"\? 1 row is already done and left out\./);
  assert.equal(apply(rt, renaming.plan).message, 'Renamed 1 item.');
  assert.equal(fileName(rt, ids.budget), 'Budget FY24.xlsx');
  assert.deepEqual(column(rt, sheet, 'FileFlow Result'), ['Renamed', '', '', '', '']);

  const trashing = preview(rt, { operation: 'trash' });
  assert.deepEqual(trashing.items, [{ row: 2, text: '"Budget FY24.xlsx"' }, { row: 4, text: 'folder "2024" and everything inside it' }]);
  assert.equal(trashing.folders, 1);
  assert.match(trashing.message, /^Move 2 items listed in ".*" to the Drive trash\? 1 of them is a folder: everything inside it goes to the trash too\. Trashed items can be restored from the Drive trash for 30 days\./);
  assert.equal(apply(rt, trashing.plan).message, 'Moved 2 items to the trash.');
  assert.equal(isTrashed(rt, ids.budget), true, 'DELETE (any case) moves the file to the trash');
  assert.equal(isTrashed(rt, ids.year), true);
  assert.equal(isTrashed(rt, ids.report), false, 'any other mark does nothing');
  assert.equal(preview(rt, { operation: 'trash' }).count, 0, 'items already in the trash are left out');
});

test('one confirmation covers at most 200 items; the next run continues with the rest', () => {
  const rt = newRuntime();
  const scans = JSON.parse(rt.eval("(function () { var f = DriveApp.createFolder('Scans'); var ids = []; for (var i = 0; i < 205; i++) ids.push(f.createFile('scan ' + i + '.png', 'x', 'image/png').getId()); return JSON.stringify(ids); })()"));
  const sheet = listAndEdit(rt, scans);
  const rows = rt.values(sheet).length;
  assert.equal(rows, 206);
  for (let row = 2; row <= rows; row++) setCell(rt, sheet, row, 13, `Scan ${row - 1}.png`);
  const first = preview(rt, { operation: 'rename' });
  assert.equal(first.count, 200);
  assert.match(first.message, /5 more rows \(from row 202\) are not included in this run: one confirmation covers at most 200 items\. Run the operation again afterwards for the rest\./);
  assert.equal(apply(rt, first.plan).succeeded, 200);
  const second = preview(rt, { operation: 'rename' });
  assert.deepEqual([second.count, second.alreadyDone, second.items[0].row], [5, 200, 202]);
  assert.equal(apply(rt, second.plan).succeeded, 5);
  assert.equal(preview(rt, { operation: 'rename' }).count, 0);
});

test('operations explain missing columns and report bad rows by sheet row number before anything runs', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  rt.select('Notes!A1');
  assert.match(preview(rt, { operation: 'move' }).error, /no "File ID" column in row 1\. Its columns are: My notes\./);
  assert.match(preview(rt, { operation: 'explode' }).error, /Choose an operation/);
  rt.setValues('Ops', [['file id', 'Target Folder'], ['missing-file-123', ids.archive], [ids.notes, 'not a folder at all!'], [ids.notes, 'missing-folder-123'], ['', ids.archive], [ids.archive, ids.archive], [ids.notes, ids.budget]]);
  rt.select('Ops!A1');
  const shown = preview(rt, { operation: 'move' });
  assert.equal(shown.count, 0);
  const problems = [
    `Row 2: ${NO_ACCESS_ITEM}`,
    'Row 3: "not a folder at all!" is not a folder ID or link.',
    `Row 4: ${NO_ACCESS_TARGET}`,
    'Row 6: A folder cannot be moved into itself.',
    'Row 7: "Budget 2024.xlsx" is a file, not a folder.',
  ];
  assert.deepEqual(shown.problems, problems);
  assert.match(shown.message, /^Nothing to change\. 5 rows have problems and are left out/);
  assert.deepEqual(column(rt, 'Ops', 'FileFlow Result'), [...problems.slice(0, 3), '', ...problems.slice(3)].map(p => (p ? p.replace(/^Row \d+: /, 'Not done: ') : '')),
    'the reasons are kept in the sheet; nothing else is written');
  assert.match(preview(rt, { operation: 'move', targetFolderColumn: 'Destination' }).error, /no "Destination" column/);
  assert.match(preview(rt, { operation: 'trash', confirmColumn: 'Target Folder' }).error, /No rows are marked for deletion/);
  assert.match(preview(rt, { operation: 'rename' }).error, /no "New Name" column/);
  rt.setValues('Empty targets', [['File ID', 'Target Folder'], [ids.notes, '']]);
  rt.select('Empty targets!A1');
  assert.match(preview(rt, { operation: 'copy' }).error, /^No rows have both a File ID and a Target Folder\. Select the rows of the files to copy and click Pick target folder/);
});

test('results keep formulas and values of rows that were not processed', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  rt.setValues('Ops', [['File ID', 'New Name', 'FileFlow Result'], [ids.notes, 'notes 2026.txt', ''], [ids.report, '', '=1+1'], [ids.doc, '', 'kept by hand']]);
  rt.select('Ops!A1');
  apply(rt, preview(rt, { operation: 'rename' }).plan);
  assert.deepEqual(column(rt, 'Ops', 'FileFlow Result'), ['Renamed', 2, 'kept by hand']);
  assert.deepEqual(rt.formulas('Ops').map(f => f.formula), ['=1+1']);
  // A row that holds another item by the time the results are written (edited during the run) gets no result.
  rt.eval(`writeResults_(SpreadsheetApp.getActive().getSheetByName('Ops'), 'File ID', [{ row: 4, id: '${ids.notes}', result: 'Renamed' }, { row: 2, id: '${ids.notes}', result: 'Renamed again' }])`);
  assert.deepEqual(column(rt, 'Ops', 'FileFlow Result'), ['Renamed again', 2, 'kept by hand']);
});

test('drive.file: Create Folders builds nested paths in My Drive or a picked folder and never creates duplicates', () => {
  const rt = newRuntime({ spreadsheet: { name: 'Drive admin', sheets: { Folders: [['Folder Name', 'Parent Folder ID', 'Notes', 'Folder ID'], ['Clients/Acme', '', 'a', ''], ['Clients/Globex', '', 'b', ''], ['', '', 'blank', '=1+2'], ['Reports', '', 'c', ''], ['Bad', 'not a folder!', 'd', 'old'], ['Elsewhere', '', 'e', '']] } } });
  const shared = rt.eval("DriveApp.createFolder('Shared').getId()");
  const unpicked = rt.eval("DriveApp.createFolder('Private').getId()");
  const drive = restrictToPickedItems(rt);
  pickerSends(rt, [shared]);
  setCell(rt, 'Folders', 5, 2, `https://drive.google.com/drive/folders/${shared}`);
  setCell(rt, 'Folders', 7, 2, unpicked);
  rt.select('Folders!A1');
  const result = rt.callFromClient('createFolders', {});
  assert.equal(result.message, 'Created 4 folders; 1 folder already existed and was reused. 2 rows failed. Folder IDs are in the "Folder ID" column.');
  assert.deepEqual(result.errors, ['Row 6: "not a folder!" is not a folder ID or link.', `Row 7: ${NO_ACCESS_PARENT}`]);
  assert.equal(folderTree(rt), 'My Drive|-Shared|--Reports|-Private|-Clients|--Acme|--Globex');
  const folderIds = column(rt, 'Folders', 'Folder ID');
  assert.match(folderIds[0], /^drive-folder-/);
  assert.deepEqual([folderIds[2], folderIds[4], folderIds[5]], [3, 'old', ''], 'blank and failed rows keep their cells');
  assert.deepEqual(column(rt, 'Folders', 'FileFlow Result'), ['Created (2 folders)', 'Created', '', 'Created', 'Error: "not a folder!" is not a folder ID or link.', `Error: ${NO_ACCESS_PARENT}`]);
  assert.deepEqual(rt.formulas('Folders').map(f => f.formula), ['=1+2'], 'a formula in an untouched row survives');
  assert.equal(rt.values('Folders')[1][2], 'a', 'other columns are untouched');

  const again = rt.callFromClient('createFolders', {});
  assert.equal(again.message, 'Created 0 folders. 3 rows already have a Folder ID and were skipped (clear the Folder ID to create a folder again). 2 rows failed.');
  assert.equal(again.skipped, 3);
  // A new row reuses the folder FileFlow made for an earlier row with the same path.
  setCell(rt, 'Folders', 8, 1, 'Clients/Initech');
  const more = rt.callFromClient('createFolders', {});
  assert.match(more.message, /^Created 1 folder; 1 folder already existed and was reused\./);
  assert.equal(folderTree(rt), 'My Drive|-Shared|--Reports|-Private|-Clients|--Acme|--Globex|--Initech');
  assert.match(rt.callFromClient('createFolders', { folderNameColumn: 'Nope' }).error, /no "Nope" column/);
  assert.deepEqual(drive.violations(), []);
});

test('drive.file: Create Folders reuses an earlier folder only while it is out of the trash and its path still matches', () => {
  const rt = newRuntime({ spreadsheet: { name: 'Drive admin', sheets: { Folders: [['Folder Name', 'Folder ID'], ['Clients/Acme', ''], ['Team/Design', '']] } } });
  const drive = restrictToPickedItems(rt);
  rt.select('Folders!A1');
  assert.equal(rt.callFromClient('createFolders', {}).message, 'Created 4 folders. Folder IDs are in the "Folder ID" column.');
  const [acme, design] = column(rt, 'Folders', 'Folder ID');
  const parentOf = id => JSON.parse(rt.eval(`(function () { var p = ${DRIVE}.getFolderById('${id}').getParents().next(); return JSON.stringify({ id: p.getId(), name: p.getName(), trashed: p.isTrashed() }); })()`));
  const clients = parentOf(acme).id;
  const team = parentOf(design).id;

  // Clients is in the trash, and Design was moved into a folder with another name ("Old", which
  // FileFlow can open): neither can stand for the start of a new row's path any more.
  rt.eval(`${DRIVE}.getFolderById('${clients}').setTrashed(true)`);
  const old = rt.eval(`(function () { var old = DriveApp.createFolder('Old'); DriveApp.getFolderById('${design}').moveTo(old); return old.getId(); })()`);
  setCell(rt, 'Folders', 4, 1, 'Clients/Beta');
  setCell(rt, 'Folders', 5, 1, 'Team/Sales');
  const more = rt.callFromClient('createFolders', {});
  assert.equal(more.message, 'Created 4 folders. 2 rows already have a Folder ID and were skipped (clear the Folder ID to create a folder again). Folder IDs are in the "Folder ID" column.');
  const [, , beta, sales] = column(rt, 'Folders', 'Folder ID');
  const betaParent = parentOf(beta);
  assert.deepEqual([betaParent.name, betaParent.trashed], ['Clients', false], 'a new Clients folder, not the trashed one');
  assert.notEqual(betaParent.id, clients);
  const salesParent = parentOf(sales);
  assert.equal(salesParent.name, 'Team', 'a new Team folder, not "Old"');
  assert.notEqual(salesParent.id, team);
  assert.equal(folderTree(rt, old), 'Old|-Design', 'nothing was created in "Old"');
  assert.deepEqual(drive.violations(), []);
});

test('drive.file: Pick parent folder fills the selected rows; the folders are created there and can be used as targets', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const drive = restrictToPickedItems(rt);
  rt.setValues('Plan', [['Folder Name', 'Notes'], ['Team/Design', 'a'], ['Team/Sales', 'b'], ['Other', 'c']]);
  rt.select('Plan!A2:B3');
  assert.match(rt.callFromClient('showPicker', { purpose: 'parent', column: 'Parent Folder ID', nameColumn: 'Folder Name' }).message, /"Parent Folder ID" column of 2 selected rows\.$/);
  assert.equal(rt.lastUi().title, 'Pick the parent folder');
  const set = usePicked(rt, { purpose: 'parent' }, pickerSends(rt, [ids.archive]));
  assert.equal(set.message, 'Parent folder "Archive" set for 2 rows in the "Parent Folder ID" column.');
  assert.deepEqual(rt.values('Plan'), [['Folder Name', 'Notes', 'Parent Folder ID'], ['Team/Design', 'a', ids.archive], ['Team/Sales', 'b', ids.archive], ['Other', 'c', '']]);

  const created = rt.callFromClient('createFolders', {});
  assert.equal(created.message, 'Created 4 folders; 1 folder already existed and was reused. Folder IDs are in the "Folder ID" column.');
  assert.equal(folderTree(rt, ids.archive), 'Archive|-Team|--Design|--Sales');
  const [design, , other] = column(rt, 'Plan', 'Folder ID');
  assert.equal(parentName(rt, other), 'My Drive', 'a row without a parent goes to My Drive');

  const sheet = listAndEdit(rt, [ids.budget], { 'Budget 2024.xlsx': { 'Target Folder': design } });
  rt.select(`'${sheet}'!A1`);
  assert.equal(apply(rt, preview(rt, { operation: 'move' }).plan).message, 'Moved 1 item.');
  assert.equal(parentName(rt, ids.budget), 'Design');
  rt.select('Plan!A1');
  assert.equal(rt.callFromClient('showPicker', { purpose: 'parent' }).error, 'Select the rows of the folders to create first (rows with a Folder Name), then click Pick parent folder.');
  assert.deepEqual(drive.violations(), []);
});

test('menu shortcuts: List Files opens the picker; Create Folders explains or creates', () => {
  const rt = newRuntime();
  rt.call('quickListFiles');
  assert.deepEqual([rt.lastUi().type, rt.lastUi().file, rt.state.prompts.length, rt.state.alerts.length], ['modal', 'Picker', 0, 0]);
  assert.deepEqual(rt.sheetNames(), ['Notes']);

  rt.select('Notes!A1');
  rt.call('quickCreateFolders');
  assert.match(rt.state.alerts.at(-1).prompt, /header "Folder Name"/, 'instructions when the column is missing');
  assert.match(rt.state.alerts.at(-1).prompt, /created in My Drive.*Pick parent folder/);
  rt.setValues('Plan', [['Folder Name'], ['Team/Design']]);
  rt.select('Plan!A1');
  rt.call('quickCreateFolders');
  assert.equal(rt.state.alerts.at(-1).title, 'Folders created');
  assert.match(rt.state.alerts.at(-1).prompt, /^Created 2 folders\./);
  rt.call('quickCreateFolders');
  assert.match(rt.state.alerts.at(-1).prompt, /^Created 0 folders\. 1 row already has a Folder ID and was skipped/);
});
