// Unit tests for FileFlow's server code, run against the in-memory Apps Script mock (its DriveApp
// keeps real folders and files, created here through the script's own DriveApp).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createAddonRuntime } from '../tools/gas-mock/index.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const HEADERS = ['File Name', 'File ID', 'URL', 'Type', 'MIME Type', 'Size (bytes)', 'Last Updated', 'Owner', 'Folder Path', 'Parent ID', 'Is Folder', 'Target Folder', 'New Name', 'Delete Confirm'];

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

const parentName = (rt, id) => rt.eval(`(function () { var item; try { item = DriveApp.getFileById('${id}'); } catch (e) { item = DriveApp.getFolderById('${id}'); } return item.getParents().next().getName(); })()`);
const fileName = (rt, id) => rt.eval(`DriveApp.getFileById('${id}').getName()`);
const isTrashed = (rt, id) => rt.eval(`(function () { try { return DriveApp.getFileById('${id}').isTrashed(); } catch (e) { return DriveApp.getFolderById('${id}').isTrashed(); } })()`);
const column = (rt, sheet, header) => {
  const rows = rt.values(sheet);
  const index = rows[0].indexOf(header);
  return rows.slice(1).map(row => row[index]);
};
const setCell = (rt, sheet, row, col, value) => rt.eval(`SpreadsheetApp.getActive().getSheetByName(${JSON.stringify(sheet)}).getRange(${row}, ${col}).setValue(${JSON.stringify(value)})`);
const rowOf = (rt, sheet, name) => rt.values(sheet).findIndex(r => r[0] === name) + 1;

/** Lists a folder and returns the listing sheet name; edits(rowsByName) fills operation columns. */
function listAndEdit(rt, folderId, edits = {}) {
  const result = rt.callFromClient('listFilesToSheet', { folder: folderId });
  assert.equal(result.success, true, result.error);
  for (const [name, cells] of Object.entries(edits)) {
    const row = rowOf(rt, result.sheetName, name);
    assert.ok(row > 0, name);
    for (const [header, value] of Object.entries(cells)) setCell(rt, result.sheetName, row, HEADERS.indexOf(header) + 1, value);
  }
  return result.sheetName;
}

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

test('onOpen builds the menu in AuthMode.NONE; the sidebar and About work', () => {
  const rt = createAddonRuntime(SRC);
  const items = rt.open('NONE');
  assert.deepEqual(items.map(i => i.caption), ['Open File Manager', 'List Files', 'Create Folders', 'About FileFlow']);
  assert.ok(rt.state.menus.at(-1).isAddon);
  rt.call('showSidebar');
  assert.equal(rt.lastUi().type, 'sidebar');
  assert.match(rt.lastUi().html, /listFilesToSheet/);
  assert.match(rt.lastUi().html, /previewFileOperation/);
  assert.match(rt.lastUi().html, /applyFileOperation/);
  assert.equal(rt.lastUi().width ?? null, null, 'no ignored setWidth on a sidebar');
  rt.call('showAbout');
  assert.match(rt.state.alerts.at(-1).prompt, /FileFlow v1\.1/);
  assert.match(rt.state.alerts.at(-1).prompt, /Author: Isreal Oyarinde/);
});

test('List Files writes the folder tree to a new sheet with readable types, paths and empty operation columns', () => {
  const rt = newRuntime({ timeZone: 'Asia/Tokyo' });
  const ids = buildDrive(rt);
  const result = rt.callFromClient('listFilesToSheet', { folder: `https://drive.google.com/drive/folders/${ids.projects}`, includeSubfolders: true, maxItems: 500 });
  assert.deepEqual(rt.state.clientProblems, [], 'the result reaches the sidebar (no Date objects)');
  assert.equal(result.message, 'Listed 4 files and 1 folder from "Projects" in the sheet "Files - Projects" (2.0 KB).');
  const rows = rt.values('Files - Projects');
  assert.deepEqual(rows[0], HEADERS);
  assert.deepEqual(rows.slice(1).map(r => [r[0], r[3], r[5], r[8], r[10]]), [
    ['Budget 2024.xlsx', 'Microsoft Excel', 2048, 'Projects', false],
    ['=HYPERLINK("x")', 'Text', 5, 'Projects', false],
    ['2024', 'Folder', '', 'Projects', true],
    ['Q1 report.pdf', 'PDF', 9, 'Projects/2024', false],
    ['Plan', 'Google Docs', '', 'Projects/2024', false],
  ]);
  assert.equal(rows[1][1], ids.budget);
  assert.equal(rows[1][9], ids.projects);
  assert.ok(Object.prototype.toString.call(rows[1][6]) === '[object Date]', 'Last Updated is a real date');
  assert.deepEqual(rt.formulas('Files - Projects'), [], 'a file named like a formula stays text');
  assert.equal(rt.sheet('Files - Projects')._fmt(2, 7).numberFormat, 'yyyy-mm-dd hh:mm');
  assert.equal(rt.spreadsheet.getActiveSheet().getName(), 'Files - Projects');
  assert.deepEqual(rt.values('Notes'), [['My notes'], ['keep']], 'the sheet that was active is never cleared');
  assert.equal(rt.callFromClient('listFilesToSheet', { folder: ids.projects }).sheetName, 'Files - Projects (2)', 'listing again uses a new sheet');
});

test('a sheet of the user with the listing\'s name is never cleared or overwritten', () => {
  const rt = newRuntime({ spreadsheet: { name: 'Drive admin', sheets: { 'Files - Projects': [['Our own list'], ['do not lose this']] } } });
  const ids = buildDrive(rt);
  const result = rt.callFromClient('listFilesToSheet', { folder: ids.projects });
  assert.equal(result.sheetName, 'Files - Projects (2)');
  assert.deepEqual(rt.values('Files - Projects'), [['Our own list'], ['do not lose this']]);
  assert.equal(rt.values('Files - Projects (2)')[1][0], 'Budget 2024.xlsx');
});

test('listing options and errors: type filter, no subfolders, item limit, My Drive, invalid and empty folders', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const pdf = rt.callFromClient('listFilesToSheet', { folder: ids.projects, fileTypes: '.PDF, docs' });
  assert.deepEqual(column(rt, pdf.sheetName, 'File Name'), ['Q1 report.pdf', 'Plan'], 'by extension or type; folders are left out');
  const flat = rt.callFromClient('listFilesToSheet', { folder: ids.projects, includeSubfolders: false });
  assert.deepEqual(column(rt, flat.sheetName, 'File Name'), ['Budget 2024.xlsx', '=HYPERLINK("x")']);
  const limited = rt.callFromClient('listFilesToSheet', { folder: '', maxItems: 3 });
  assert.match(limited.message, /from "My Drive".*Stopped at the maximum of 3 items\./);
  assert.equal(limited.truncated, true);
  assert.equal(rt.values(limited.sheetName).length, 4);
  assert.equal(rt.callFromClient('listFilesToSheet', { folder: 'not a folder!' }).error, '"not a folder!" is not a Drive folder ID or link.');
  assert.match(rt.callFromClient('listFilesToSheet', { folder: ids.budget }).error, /No folder with the ID/);
  assert.match(rt.callFromClient('listFilesToSheet', { folder: ids.archive }).error, /"Archive" has no files or folders/);
  assert.match(rt.callFromClient('listFilesToSheet', { folder: '', maxItems: 6000 }).error, /from 1 to 5000/);
});

test('the folder browser lists subfolders by name and knows the way up', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const root = rt.callFromClient('browseFolder', { folder: '' });
  assert.deepEqual(root, { success: true, id: '', name: 'My Drive', isRoot: true, parentId: '', subfolders: [{ id: ids.archive, name: 'Archive' }, { id: ids.projects, name: 'Projects' }] });
  const year = rt.callFromClient('browseFolder', { folder: ids.year });
  assert.deepEqual([year.name, year.isRoot, year.parentId, year.subfolders], ['2024', false, ids.projects, []]);
  assert.equal(rt.callFromClient('browseFolder', { folder: ids.projects }).parentId, '', 'the parent of a top-level folder is My Drive');
  assert.match(rt.callFromClient('browseFolder', { folder: 'bad id!' }).error, /not a Drive folder ID or link/);
});

test('move: the preview lists the real items and changes nothing; the run moves exactly those and records the results', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, ids.projects, {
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
  assert.equal(rt.values(sheet)[0].includes('FileFlow Result'), false, 'nor the sheet');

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
  const sheet = listAndEdit(rt, ids.projects, {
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
  const moved = listAndEdit(rt, ids.projects, { 'Q1 report.pdf': { 'Target Folder': ids.archive } });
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
  const sheet = listAndEdit(rt, ids.projects, { 'Budget 2024.xlsx': { 'Target Folder': ids.archive } });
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
  const sheet = listAndEdit(rt, ids.projects, {
    'Budget 2024.xlsx': { 'Target Folder': ids.archive, 'New Name': 'Budget copy.xlsx' },
    'Q1 report.pdf': { 'Target Folder': ids.archive },
    2024: { 'Target Folder': ids.archive },
  });
  const shown = preview(rt, { operation: 'copy' });
  assert.deepEqual(shown.items, [{ row: 2, text: '"Budget 2024.xlsx" to Archive as "Budget copy.xlsx"' }, { row: 5, text: '"Q1 report.pdf" to Archive' }]);
  assert.deepEqual(shown.problems, ['Row 4: Folders cannot be copied; only files.']);
  assert.match(shown.message, /1 row has a problem and is left out \(see below\)\./);
  const result = apply(rt, shown.plan);
  assert.deepEqual([result.succeeded, result.failed], [2, 0]);
  const archived = JSON.parse(rt.eval(`(function () { var it = DriveApp.getFolderById('${ids.archive}').getFiles(); var out = []; while (it.hasNext()) out.push(it.next().getName()); return JSON.stringify(out.sort()); })()`));
  assert.deepEqual(archived, ['Budget copy.xlsx', 'Q1 report.pdf']);
  assert.equal(fileName(rt, ids.budget), 'Budget 2024.xlsx', 'the original keeps its name');
  assert.match(column(rt, sheet, 'FileFlow Result')[0], /^Copied to Archive \(new ID drive-file-\d+\)$/);

  const again = preview(rt, { operation: 'copy' });
  assert.equal(again.count, 0, 'copied rows are skipped; only the folder row is left, and it cannot be copied');
  assert.deepEqual(again.problems, ['Row 4: Folders cannot be copied; only files.']);
  // Applying the same confirmation twice does not copy again either.
  const twice = apply(rt, shown.plan);
  assert.deepEqual([twice.succeeded, twice.changed], [0, 2]);
  assert.equal(rt.eval(`(function () { var it = DriveApp.getFolderById('${ids.archive}').getFiles(); var n = 0; while (it.hasNext()) { it.next(); n++; } return n; })()`), 2);
});

test('rename and trash change only the rows that are filled in; a trashed folder is announced with its contents', () => {
  const rt = newRuntime();
  const ids = buildDrive(rt);
  const sheet = listAndEdit(rt, ids.projects, {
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
  const folder = rt.eval("(function () { var f = DriveApp.createFolder('Scans'); for (var i = 0; i < 205; i++) f.createFile('scan ' + i + '.png', 'x', 'image/png'); return f.getId(); })()");
  const sheet = rt.callFromClient('listFilesToSheet', { folder }).sheetName;
  const rows = rt.values(sheet).length;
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
  rt.setValues('Ops', [['file id', 'Target Folder'], ['missing-file-123', ids.archive], [ids.notes, 'not a folder at all!'], [ids.notes, 'missing-folder-123'], ['', ids.archive], [ids.archive, ids.archive]]);
  rt.select('Ops!A1');
  const shown = preview(rt, { operation: 'move' });
  assert.equal(shown.count, 0);
  assert.deepEqual(shown.problems, [
    'Row 2: No file or folder with the ID missing-file-123 was found, or you do not have access to it.',
    'Row 3: "not a folder at all!" is not a folder ID or link.',
    'Row 4: No folder with the ID missing-folder-123 was found, or you do not have access to it.',
    'Row 6: A folder cannot be moved into itself.',
  ]);
  assert.match(shown.message, /^Nothing to change\. 4 rows have problems and are left out/);
  assert.equal(rt.values('Ops')[0].length, 2, 'a preview writes nothing, not even a result column');
  assert.match(preview(rt, { operation: 'trash', confirmColumn: 'Target Folder' }).error, /No rows are marked for deletion/);
  assert.match(preview(rt, { operation: 'rename' }).error, /no "New Name" column/);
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

test('Create Folders builds nested paths, reuses existing folders, honours parents and writes the folder IDs', () => {
  const rt = newRuntime({ spreadsheet: { name: 'Drive admin', sheets: { Folders: [['Folder Name', 'Parent Folder ID', 'Notes', 'Folder ID'], ['Clients/Acme', '', 'a', ''], ['Clients/Globex', '', 'b', ''], ['', '', 'blank', '=1+2'], ['Reports', 'PARENT', 'c', ''], ['Bad', 'not a folder!', 'd', 'old']] } } });
  const shared = rt.eval("DriveApp.createFolder('Shared').getId()");
  rt.eval(`SpreadsheetApp.getActive().getSheetByName('Folders').getRange('B5').setValue('https://drive.google.com/drive/folders/${shared}')`);
  rt.select('Folders!A1');
  const result = rt.callFromClient('createFolders', {});
  assert.equal(result.message, 'Created 4 folders; 1 folder already existed and was reused. 1 row failed. Folder IDs are in the "Folder ID" column.');
  assert.deepEqual(result.errors, ['Row 6: "not a folder!" is not a folder ID or link.']);
  const tree = rt.eval(`(function walk(f, d) { var out = [d + f.getName()]; var it = f.getFolders(); while (it.hasNext()) out = out.concat(walk(it.next(), d + '-')); return out; })(DriveApp.getRootFolder(), '').join('|')`);
  assert.equal(tree, 'My Drive|-Shared|--Reports|-Clients|--Acme|--Globex');
  const ids = column(rt, 'Folders', 'Folder ID');
  assert.equal(ids.length, 5);
  assert.match(ids[0], /^drive-folder-/);
  assert.deepEqual([ids[2], ids[4]], [3, 'old'], 'blank and failed rows keep their cells');
  assert.deepEqual(rt.formulas('Folders').map(f => f.formula), ['=1+2'], 'a formula in an untouched row survives');
  assert.equal(rt.values('Folders')[1][2], 'a', 'other columns are untouched');

  const again = rt.callFromClient('createFolders', {});
  assert.match(again.message, /^Created 0 folders; 5 folders already existed/, 'running again creates no duplicates');
  const elsewhere = rt.callFromClient('createFolders', { defaultParent: shared });
  assert.match(elsewhere.message, /^Created 3 folders/, 'rows without a parent go to the chosen folder');
  assert.match(rt.callFromClient('createFolders', { folderNameColumn: 'Nope' }).error, /no "Nope" column/);
});

test('menu shortcuts: List Files asks for a folder and lists it in a new sheet; Create Folders explains or creates', () => {
  const rt = newRuntime({ uiResponses: { promptText: '', promptButton: 'OK' } });
  buildDrive(rt);
  rt.call('quickListFiles');
  assert.equal(rt.state.prompts.length, 1);
  assert.equal(rt.state.alerts.at(-1).title, 'Files listed');
  assert.match(rt.state.alerts.at(-1).prompt, /from "My Drive" in the sheet "Files - My Drive"/);
  assert.deepEqual(rt.values('Notes'), [['My notes'], ['keep']]);

  rt.select('Notes!A1');
  rt.call('quickCreateFolders');
  assert.match(rt.state.alerts.at(-1).prompt, /header "Folder Name"/, 'instructions when the column is missing');
  rt.setValues('Plan', [['Folder Name'], ['Team/Design']]);
  rt.select('Plan!A1');
  rt.call('quickCreateFolders');
  assert.equal(rt.state.alerts.at(-1).title, 'Folders created');
  assert.match(rt.state.alerts.at(-1).prompt, /^Created 2 folders\./);

  const cancelled = newRuntime({ uiResponses: { promptButton: 'CANCEL' } });
  cancelled.call('quickListFiles');
  assert.deepEqual([cancelled.state.alerts.length, cancelled.sheetNames()], [0, ['Notes']]);
  const invalid = newRuntime({ uiResponses: { promptText: 'garbage!!', promptButton: 'OK' } });
  invalid.call('quickListFiles');
  assert.equal(invalid.state.alerts.at(-1).prompt, '"garbage!!" is not a Drive folder ID or link.');
});
