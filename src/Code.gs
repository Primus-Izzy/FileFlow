/**
 * FileFlow - Google Drive File Management from Google Sheets
 * Organize, manage, and automate your Google Drive files directly from spreadsheets
 */

const FOLDER_MIME_ = 'application/vnd.google-apps.folder';
const LISTING_HEADERS_ = ['File Name', 'File ID', 'URL', 'Type', 'MIME Type', 'Size (bytes)', 'Last Updated', 'Owner', 'Folder Path', 'Parent ID', 'Is Folder', 'Target Folder', 'New Name', 'Delete Confirm'];
const RESULT_HEADER_ = 'FileFlow Result';
const DEFAULT_MAX_ITEMS_ = 500;
const MAX_ITEMS_LIMIT_ = 5000;
const MAX_REPORTED_ERRORS_ = 50;
const MAX_PLAN_ITEMS_ = 200; // items one confirmation can cover
const TIME_BUDGET_MS_ = 270000; // stop well before Apps Script's 6-minute limit
const PREVIEW_TIME_BUDGET_MS_ = 120000;
const OPERATIONS_ = {
  move: { question: 'Move {items} listed in "{sheet}" to their target folders?', done: 'Moved {items}.' },
  copy: { question: 'Copy {items} listed in "{sheet}" to their target folders?', done: 'Copied {items}.' },
  rename: { question: 'Rename {items} listed in "{sheet}"?', done: 'Renamed {items}.' },
  trash: { question: 'Move {items} listed in "{sheet}" to the Drive trash?', done: 'Moved {items} to the trash.' }
};
const TYPE_LABELS_ = {
  'application/vnd.google-apps.folder': 'Folder',
  'application/vnd.google-apps.document': 'Google Docs',
  'application/vnd.google-apps.spreadsheet': 'Google Sheets',
  'application/vnd.google-apps.presentation': 'Google Slides',
  'application/vnd.google-apps.form': 'Google Forms',
  'application/vnd.google-apps.drawing': 'Google Drawings',
  'application/vnd.google-apps.script': 'Apps Script',
  'application/vnd.google-apps.site': 'Google Sites',
  'application/vnd.google-apps.shortcut': 'Shortcut',
  'application/pdf': 'PDF',
  'application/zip': 'ZIP',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Microsoft Word',
  'application/msword': 'Microsoft Word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Microsoft Excel',
  'application/vnd.ms-excel': 'Microsoft Excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Microsoft PowerPoint',
  'application/vnd.ms-powerpoint': 'Microsoft PowerPoint',
  'text/csv': 'CSV',
  'text/plain': 'Text'
};

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createAddonMenu()
    .addItem('Open File Manager', 'showSidebar')
    .addSeparator()
    .addItem('List Files', 'quickListFiles')
    .addItem('Create Folders', 'quickCreateFolders')
    .addSeparator()
    .addItem('About FileFlow', 'showAbout')
    .addToUi();
}

function showSidebar() {
  const html = HtmlService.createHtmlOutputFromFile('Sidebar')
    .setTitle('FileFlow - File Manager');
  SpreadsheetApp.getUi().showSidebar(html);
}

function showAbout() {
  const ui = SpreadsheetApp.getUi();
  ui.alert('FileFlow',
    'FileFlow v1.1\n\n' +
    'Google Drive file management tool for Google Sheets.\n\n' +
    'Features:\n' +
    '• List Files: list a Drive folder\'s files and subfolders in a new sheet\n' +
    '• Operations: move, copy, rename or trash the files you mark in a sheet, after confirming the exact list\n' +
    '• Create Folders: create the folders named in a sheet (use / for nested folders)\n\n' +
    'Open File Manager for all options.\n\n' +
    'Author: Isreal Oyarinde\n' +
    'https://github.com/Primus-Izzy/FileFlow',
    ui.ButtonSet.OK);
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

/**
 * Lists the files and folders of a Drive folder into a new sheet and returns a plain summary.
 * config: { folder: ID or link ('' for My Drive), includeSubfolders, fileTypes: 'pdf, image', maxItems }
 */
function listFilesToSheet(config) {
  return respond_(() => {
    config = config || {};
    const folder = resolveFolder_(config.folder);
    const maxItems = Number(config.maxItems || DEFAULT_MAX_ITEMS_);
    if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > MAX_ITEMS_LIMIT_) {
      throw userError_('Maximum items must be a whole number from 1 to ' + MAX_ITEMS_LIMIT_ + '.');
    }
    const filter = parseTypeFilter_(config.fileTypes);
    const listing = collectItems_(folder, { includeSubfolders: config.includeSubfolders !== false, maxItems: maxItems, filter: filter });
    const folderName = folder.getName();
    if (!listing.rows.length) {
      throw userError_('"' + folderName + '" has no ' + (filter.length ? 'files of those types' : 'files or folders') + (config.includeSubfolders === false ? '' : ' (including subfolders)') + '.');
    }
    const sheet = writeListing_(folderName, listing.rows);
    const parts = ['Listed ' + plural_(listing.files, 'file') + (listing.folders ? ' and ' + plural_(listing.folders, 'folder') : '') +
      ' from "' + folderName + '" in the sheet "' + sheet.getName() + '" (' + formatBytes_(listing.totalSize) + ').'];
    if (listing.truncated) parts.push('Stopped at the maximum of ' + maxItems + ' items.');
    if (listing.timedOut) parts.push('Stopped early because of the Apps Script time limit; list a smaller folder for the rest.');
    return {
      success: true,
      sheetName: sheet.getName(),
      folderName: folderName,
      files: listing.files,
      folders: listing.folders,
      totalSize: listing.totalSize,
      truncated: listing.truncated || listing.timedOut,
      message: parts.join(' ')
    };
  });
}

/** Walks the folder (and its subfolders) and returns the rows for the listing sheet. */
function collectItems_(root, options) {
  const started = Date.now();
  const result = { rows: [], files: 0, folders: 0, totalSize: 0, truncated: false, timedOut: false };
  const stack = [{ folder: root, path: root.getName() }];
  while (stack.length) {
    const current = stack.pop();
    const parentId = current.folder.getId();
    const files = current.folder.getFiles();
    while (files.hasNext()) {
      if (result.rows.length >= options.maxItems) {
        result.truncated = true;
        return result;
      }
      if (Date.now() - started > TIME_BUDGET_MS_) {
        result.timedOut = true;
        return result;
      }
      const file = files.next();
      // getMimeType() reads metadata; getBlob() would download the whole file.
      const mimeType = file.getMimeType();
      const name = file.getName();
      if (options.filter.length && !matchesTypeFilter_(name, mimeType, options.filter)) continue;
      const size = /^application\/vnd\.google-apps\./.test(mimeType) ? '' : file.getSize();
      result.rows.push([name, file.getId(), file.getUrl(), typeLabel_(mimeType, name), mimeType, size, file.getLastUpdated(),
        ownerEmail_(file), current.path, parentId, false, '', '', '']);
      result.files++;
      if (size) result.totalSize += size;
    }
    if (!options.includeSubfolders) continue;
    const folders = current.folder.getFolders();
    const subfolders = [];
    while (folders.hasNext()) subfolders.push(folders.next());
    subfolders.forEach(subfolder => {
      if (!options.filter.length) {
        if (result.rows.length >= options.maxItems) {
          result.truncated = true;
          return;
        }
        result.rows.push([subfolder.getName(), subfolder.getId(), subfolder.getUrl(), 'Folder', FOLDER_MIME_, '', subfolder.getLastUpdated(),
          ownerEmail_(subfolder), current.path, parentId, true, '', '', '']);
        result.folders++;
      }
    });
    if (result.truncated) return result;
    // Push in reverse so subfolders are listed in Drive's order.
    for (let i = subfolders.length - 1; i >= 0; i--) stack.push({ folder: subfolders[i], path: current.path + '/' + subfolders[i].getName() });
  }
  return result;
}

/** Writes the listing to a new sheet named after the folder; existing sheets are never cleared. */
function writeListing_(folderName, rows) {
  const ss = SpreadsheetApp.getActive();
  const sheet = ss.insertSheet(uniqueSheetName_(ss, 'Files - ' + folderName));
  const values = [LISTING_HEADERS_].concat(rows).map(row => row.map(cellValue_));
  if (values.length > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), values.length - sheet.getMaxRows());
  sheet.getRange(1, 1, values.length, LISTING_HEADERS_.length).setValues(values);
  sheet.getRange(1, 1, 1, LISTING_HEADERS_.length)
    .setFontWeight('bold')
    .setBackground('#4285f4')
    .setFontColor('#ffffff');
  sheet.getRange(1, 12, 1, 3).setBackground('#34a853');
  sheet.setFrozenRows(1);
  sheet.getRange(2, 6, rows.length, 1).setNumberFormat('#,##0');
  sheet.getRange(2, 7, rows.length, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  sheet.autoResizeColumns(1, LISTING_HEADERS_.length);
  sheet.activate();
  return sheet;
}

function parseTypeFilter_(text) {
  return String(text || '').split(/[,;\s]+/).map(token => token.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
}

function matchesTypeFilter_(name, mimeType, filter) {
  const extension = name.indexOf('.') >= 0 ? name.split('.').pop().toLowerCase() : '';
  const label = typeLabel_(mimeType, name).toLowerCase();
  return filter.some(token => extension === token || mimeType.toLowerCase().indexOf(token) >= 0 || label.indexOf(token) >= 0);
}

function typeLabel_(mimeType, name) {
  if (TYPE_LABELS_[mimeType]) return TYPE_LABELS_[mimeType];
  if (/^image\//.test(mimeType)) return 'Image';
  if (/^video\//.test(mimeType)) return 'Video';
  if (/^audio\//.test(mimeType)) return 'Audio';
  const extension = name && name.indexOf('.') >= 0 ? name.split('.').pop().toUpperCase() : '';
  return extension ? extension + ' file' : 'File';
}

function ownerEmail_(item) {
  try {
    const owner = item.getOwner();
    return owner ? owner.getEmail() : '';
  } catch (error) {
    return ''; // shared drive items have no owner
  }
}

// ---------------------------------------------------------------------------
// Folder browser
// ---------------------------------------------------------------------------

/**
 * A folder and its subfolders, for choosing a folder in the sidebar.
 * config: { folder: ID or link ('' for My Drive) }
 */
function browseFolder(config) {
  return respond_(() => {
    const folder = resolveFolder_(config && config.folder);
    const root = DriveApp.getRootFolder();
    const isRoot = folder.getId() === root.getId();
    let parentId = '';
    if (!isRoot) {
      const parents = folder.getParents();
      if (parents.hasNext()) parentId = parents.next().getId();
    }
    const subfolders = [];
    const iterator = folder.getFolders();
    while (iterator.hasNext() && subfolders.length < 300) {
      const subfolder = iterator.next();
      subfolders.push({ id: subfolder.getId(), name: subfolder.getName() });
    }
    subfolders.sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
    return { success: true, id: isRoot ? '' : folder.getId(), name: folder.getName(), isRoot: isRoot, parentId: parentId === root.getId() ? '' : parentId, subfolders: subfolders };
  });
}

// ---------------------------------------------------------------------------
// Bulk operations on the files listed in the active sheet
//
// Every operation is two calls. previewFileOperation reads the sheet, looks every item up in
// Drive and returns the exact plan (sheet, row, item ID and the value that asks for the change)
// with the real names for the user to confirm; it changes nothing. applyFileOperation then acts
// only on that plan, and only on rows that still hold the same item and the same value, so rows
// added or edited after the confirmation (by the user or a collaborator) are never touched.
// ---------------------------------------------------------------------------

/**
 * Works out what an operation would change, without changing anything.
 * config: { operation: 'move'|'copy'|'rename'|'trash', fileIdColumn, targetFolderColumn, newNameColumn, confirmColumn }
 * @return {Object} { success, operation, sheetName, count, folders, items[{row, text}], problems[], alreadyDone, message, plan }
 */
function previewFileOperation(config) {
  return respond_(() => {
    config = config || {};
    const operation = OPERATIONS_[config.operation] ? config.operation : null;
    if (!operation) throw userError_('Choose an operation: move, copy, rename or trash.');
    const sheet = SpreadsheetApp.getActiveSheet();
    const table = readTable_(sheet);
    const columns = operationColumns_(operation, table, config);
    const candidates = [];
    table.rows.forEach((row, i) => {
      const job = jobFromRow_(operation, row, columns);
      if (job) candidates.push(Object.assign({ row: i + 2 }, job));
    });
    if (!candidates.length) throw userError_(nothingToDoMessage_(operation, config));

    const started = Date.now();
    const folders = {};
    const jobs = [];
    const items = [];
    const problems = [];
    let alreadyDone = 0;
    let folderCount = 0;
    let checked = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (jobs.length >= MAX_PLAN_ITEMS_ || Date.now() - started > PREVIEW_TIME_BUDGET_MS_) break;
      const job = candidates[i];
      checked++;
      try {
        const look = inspectJob_(operation, job, folders);
        if (look.done) {
          alreadyDone++;
          continue;
        }
        jobs.push(job);
        items.push({ row: job.row, text: look.text });
        if (look.isFolder) folderCount++;
      } catch (error) {
        if (problems.length < MAX_REPORTED_ERRORS_) problems.push('Row ' + job.row + ': ' + friendlyDriveError_(error));
      }
    }

    const notes = [];
    if (operation === 'trash' && folderCount) {
      notes.push(folderCount === 1 ? '1 of them is a folder: everything inside it goes to the trash too.' :
        folderCount + ' of them are folders: everything inside them goes to the trash too.');
    }
    if (operation === 'move' && folderCount) notes.push('Folders are moved with everything inside them.');
    if (operation === 'trash' && jobs.length) notes.push('Trashed items can be restored from the Drive trash for 30 days.');
    if (alreadyDone) notes.push(plural_(alreadyDone, 'row') + (alreadyDone === 1 ? ' is' : ' are') + ' already done and left out.');
    const failed = checked - jobs.length - alreadyDone;
    if (failed) notes.push(plural_(failed, 'row') + (failed === 1 ? ' has a problem and is' : ' have problems and are') + ' left out (see below).');
    if (checked < candidates.length) {
      notes.push(plural_(candidates.length - checked, 'more row') + ' (from row ' + candidates[checked].row + ') ' +
        (candidates.length - checked === 1 ? 'is' : 'are') + ' not included in this run: ' +
        (jobs.length >= MAX_PLAN_ITEMS_ ? 'one confirmation covers at most ' + MAX_PLAN_ITEMS_ + ' items' : 'checking them would take too long') +
        '. Run the operation again afterwards for the rest.');
    }

    if (!jobs.length) {
      return {
        success: true,
        operation: operation,
        sheetName: sheet.getName(),
        count: 0,
        folders: 0,
        items: [],
        problems: problems,
        alreadyDone: alreadyDone,
        message: 'Nothing to change. ' + notes.join(' ')
      };
    }
    const question = OPERATIONS_[operation].question.replace('{items}', plural_(jobs.length, 'item')).replace('{sheet}', sheet.getName());
    return {
      success: true,
      operation: operation,
      sheetName: sheet.getName(),
      count: jobs.length,
      folders: folderCount,
      items: items,
      problems: problems,
      alreadyDone: alreadyDone,
      message: [question].concat(notes).join(' '),
      plan: {
        operation: operation,
        sheetId: sheet.getSheetId(),
        columns: columnNames_(table, columns),
        jobs: jobs
      }
    };
  });
}

/**
 * Carries out a plan returned by previewFileOperation, after the user confirmed it.
 * Each processed row gets a result in the "FileFlow Result" column.
 * @return {Object} { success, operation, processed, succeeded, failed, changed, notProcessed, errors[], message }
 */
function applyFileOperation(plan) {
  return respond_(() => withDocumentLock_(() => {
    const checkedPlan = validatePlan_(plan);
    const operation = checkedPlan.operation;
    const sheet = sheetById_(checkedPlan.sheetId);
    const table = readTable_(sheet);
    const columns = planColumns_(operation, table, checkedPlan.columns);

    const started = Date.now();
    const folders = {};
    const results = [];
    const errors = [];
    let succeeded = 0;
    let changed = 0;
    let stopped = 0;
    checkedPlan.jobs.forEach(planned => {
      if (Date.now() - started > TIME_BUDGET_MS_) {
        stopped++;
        return;
      }
      const row = table.rows[planned.row - 2];
      const current = row ? jobFromRow_(operation, row, columns) : null;
      if (!current || current.id !== planned.id || current.target !== planned.target || current.newName !== planned.newName) {
        changed++;
        if (errors.length < MAX_REPORTED_ERRORS_) errors.push('Row ' + planned.row + ': changed after the confirmation, so it was left alone.');
        return;
      }
      const job = Object.assign({ row: planned.row }, current);
      try {
        job.result = applyOperation_(operation, job, folders);
        succeeded++;
      } catch (error) {
        const message = friendlyDriveError_(error);
        job.result = 'Error: ' + message;
        if (errors.length < MAX_REPORTED_ERRORS_) errors.push('Row ' + job.row + ': ' + message);
      }
      results.push(job);
    });
    writeResults_(sheet, checkedPlan.columns.id, results);

    const failed = results.length - succeeded;
    const parts = [OPERATIONS_[operation].done.replace('{items}', plural_(succeeded, 'item'))];
    if (failed) parts.push(plural_(failed, 'row') + ' failed.');
    if (changed) parts.push(plural_(changed, 'row') + (changed === 1 ? ' was' : ' were') + ' changed after the confirmation and left alone; run the operation again to include ' + (changed === 1 ? 'it' : 'them') + '.');
    if (stopped) parts.push(plural_(stopped, 'row') + ' not processed because of the Apps Script time limit; run the operation again to continue.');
    return {
      success: true,
      operation: operation,
      processed: results.length,
      succeeded: succeeded,
      failed: failed,
      changed: changed,
      notProcessed: stopped,
      errors: errors,
      message: parts.join(' ')
    };
  }));
}

/** The columns an operation reads, by index (-1 when not used). */
function operationColumns_(operation, table, config) {
  return {
    id: requireColumn_(table, config.fileIdColumn || 'File ID'),
    target: operation === 'move' || operation === 'copy' ? requireColumn_(table, config.targetFolderColumn || 'Target Folder') : -1,
    name: operation === 'rename' ? requireColumn_(table, config.newNameColumn || 'New Name') :
      operation === 'copy' ? findColumn_(table, config.newNameColumn || 'New Name') : -1,
    confirm: operation === 'trash' ? requireColumn_(table, config.confirmColumn || 'Delete Confirm') : -1,
    result: findColumn_(table, RESULT_HEADER_)
  };
}

function columnNames_(table, columns) {
  const name = index => (index >= 0 ? table.headers[index] : '');
  return { id: name(columns.id), target: name(columns.target), name: name(columns.name), confirm: name(columns.confirm) };
}

/** Finds the plan's columns again in the sheet as it is now. */
function planColumns_(operation, table, names) {
  const find = (name, required) => {
    if (!name) return -1;
    const index = findColumn_(table, name);
    if (index < 0 && required) throw userError_('The column "' + name + '" is no longer in the sheet. Nothing was changed; run the operation again.');
    return index;
  };
  return {
    id: find(names.id, true),
    target: find(names.target, operation === 'move' || operation === 'copy'),
    name: find(names.name, operation === 'rename'),
    confirm: find(names.confirm, operation === 'trash'),
    result: findColumn_(table, RESULT_HEADER_)
  };
}

/** What a row asks for, or null when the row asks for nothing. */
function jobFromRow_(operation, row, columns) {
  const id = itemIdFrom_(row[columns.id]);
  if (!id) return null;
  const job = { id: id };
  if (columns.target >= 0) {
    job.target = String(row[columns.target]).trim();
    if (!job.target) return null;
  }
  if (columns.name >= 0) job.newName = String(row[columns.name]).trim();
  if (operation === 'rename' && !job.newName) return null;
  if (operation === 'trash' && String(row[columns.confirm]).trim().toUpperCase() !== 'DELETE') return null;
  // A copied row is not copied again (clear its result to copy it once more).
  if (operation === 'copy' && columns.result >= 0 && /^Copied/.test(String(row[columns.result]))) return null;
  return job;
}

/** Looks a planned row up in Drive: its real name and what would happen, or { done } if nothing would. */
function inspectJob_(operation, job, folders) {
  const found = getItem_(job.id);
  const item = found.file || found.folder;
  const isFolder = !found.file;
  const label = (isFolder ? 'folder ' : '') + '"' + item.getName() + '"';
  if (operation === 'trash') {
    if (item.isTrashed()) return { done: true };
    return { isFolder: isFolder, text: label + (isFolder ? ' and everything inside it' : '') };
  }
  if (operation === 'rename') {
    if (item.getName() === job.newName) return { done: true };
    return { isFolder: isFolder, text: label + ' to "' + job.newName + '"' };
  }
  const folder = targetFolder_(job.target, folders);
  if (operation === 'move') {
    if (folder.getId() === job.id) throw userError_('A folder cannot be moved into itself.');
    if (isOnlyIn_(item, folder.getId())) return { done: true };
    return { isFolder: isFolder, text: label + ' to ' + folder.getName() };
  }
  if (isFolder) throw userError_('Folders cannot be copied; only files.');
  const name = job.newName || item.getName();
  return { isFolder: false, text: label + ' to ' + folder.getName() + (name !== item.getName() ? ' as "' + name + '"' : '') };
}

function applyOperation_(operation, job, folders) {
  const found = getItem_(job.id);
  const item = found.file || found.folder;
  if (operation === 'trash') {
    item.setTrashed(true);
    return 'Moved to trash';
  }
  if (operation === 'rename') {
    if (item.getName() === job.newName) return 'Renamed (name unchanged)';
    item.setName(job.newName);
    return 'Renamed';
  }
  const folder = targetFolder_(job.target, folders);
  if (operation === 'move') {
    // moveTo() replaces the deprecated removeFile/addFile pair and moves
    // the item out of all of its current parents in one call.
    item.moveTo(folder);
    return 'Moved to ' + folder.getName();
  }
  if (!found.file) throw userError_('Folders cannot be copied; only files.');
  // makeCopy(name, destination) creates the copy directly in the target folder.
  const copy = found.file.makeCopy(job.newName || found.file.getName(), folder);
  return 'Copied to ' + folder.getName() + ' (new ID ' + copy.getId() + ')';
}

function targetFolder_(target, folders) {
  const targetId = folderIdFrom_(target);
  if (!targetId) throw userError_('"' + truncate_(target, 60) + '" is not a folder ID or link.');
  if (!folders[targetId]) folders[targetId] = getFolder_(targetId);
  return folders[targetId];
}

/** True when the item's only parent is the given folder. */
function isOnlyIn_(item, folderId) {
  const parents = item.getParents();
  let count = 0;
  let inside = false;
  while (parents.hasNext()) {
    count++;
    if (parents.next().getId() === folderId) inside = true;
  }
  return inside && count === 1;
}

/** Checks the shape of a plan sent back by the sidebar; anything unexpected is refused. */
function validatePlan_(plan) {
  const invalid = () => userError_('This confirmation is not valid any more. Nothing was changed; run the operation again.');
  if (!plan || typeof plan !== 'object' || !OPERATIONS_[plan.operation] || !Array.isArray(plan.jobs) || !plan.jobs.length ||
      plan.jobs.length > MAX_PLAN_ITEMS_ || !plan.columns || typeof plan.columns.id !== 'string' || !plan.columns.id) {
    throw invalid();
  }
  const text = value => (value === undefined || value === null ? undefined : String(value));
  const jobs = plan.jobs.map(job => {
    const row = Number(job && job.row);
    const id = itemIdFrom_(job && job.id);
    if (!Number.isInteger(row) || row < 2 || !id || id !== String(job.id)) throw invalid();
    return { row: row, id: id, target: text(job.target), newName: text(job.newName) };
  });
  const columns = {};
  ['id', 'target', 'name', 'confirm'].forEach(key => {
    columns[key] = String(plan.columns[key] || '');
  });
  return { operation: plan.operation, sheetId: Number(plan.sheetId), columns: columns, jobs: jobs };
}

function sheetById_(sheetId) {
  const sheet = SpreadsheetApp.getActive().getSheets().filter(candidate => candidate.getSheetId() === sheetId)[0];
  if (!sheet) throw userError_('The sheet of this confirmation no longer exists. Nothing was changed.');
  return sheet;
}

function nothingToDoMessage_(operation, config) {
  if (operation === 'move' || operation === 'copy') return 'No rows have both a File ID and a ' + (config.targetFolderColumn || 'Target Folder') + '. Fill in the target folder (ID or link) for the files to ' + operation + '.';
  if (operation === 'rename') return 'No rows have both a File ID and a ' + (config.newNameColumn || 'New Name') + '.';
  return 'No rows are marked for deletion. Type DELETE in the ' + (config.confirmColumn || 'Delete Confirm') + ' column of the files to move to the trash.';
}

/**
 * Writes each processed row's result into the "FileFlow Result" column (added when missing).
 * The sheet is read again first: a row whose item ID changed during the run gets no result.
 */
function writeResults_(sheet, idColumnName, results) {
  if (!results.length) return;
  const table = readTable_(sheet);
  const idCol = findColumn_(table, idColumnName);
  let column = findColumn_(table, RESULT_HEADER_);
  if (column < 0) {
    column = table.headers.length;
    if (column + 1 > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), column + 1 - sheet.getMaxColumns());
    sheet.getRange(1, column + 1).setValue(RESULT_HEADER_).setFontWeight('bold');
  }
  const updates = {};
  results.forEach(job => {
    const row = table.rows[job.row - 2];
    if (row && idCol >= 0 && itemIdFrom_(row[idCol]) === job.id) updates[job.row - 2] = job.result;
  });
  writeColumnCells_(sheet, column, table.rows.length, updates);
}

/**
 * Sets some cells of one column below the header, leaving every other cell (including formulas)
 * exactly as it is. updates: { rowIndex (0 = first data row): value }
 */
function writeColumnCells_(sheet, column, rowCount, updates) {
  if (!rowCount || !Object.keys(updates).length) return;
  const range = sheet.getRange(2, column + 1, rowCount, 1);
  const values = range.getValues();
  const formulas = range.getFormulas();
  range.setValues(values.map((row, i) => [
    Object.prototype.hasOwnProperty.call(updates, i) ? cellValue_(updates[i]) : formulas[i][0] || row[0]
  ]));
}

// ---------------------------------------------------------------------------
// Folder creation
// ---------------------------------------------------------------------------

/**
 * Creates the folders named in the active sheet. "Clients/Acme" creates nested folders; folders
 * that already exist are reused. The folder IDs are written to a "Folder ID" column.
 * config: { folderNameColumn, parentFolderColumn, defaultParent: ID or link ('' for My Drive) }
 */
function createFolders(config) {
  return respond_(() => withDocumentLock_(() => {
    config = config || {};
    const sheet = SpreadsheetApp.getActiveSheet();
    const table = readTable_(sheet);
    const nameCol = requireColumn_(table, config.folderNameColumn || 'Folder Name');
    const parentCol = findColumn_(table, config.parentFolderColumn || 'Parent Folder ID');
    const defaultParent = resolveFolder_(config.defaultParent);
    let idCol = findColumn_(table, 'Folder ID');
    if (idCol < 0) idCol = findColumn_(table, 'New Folder ID');

    const parents = {};
    const ids = {};
    const errors = [];
    let created = 0;
    let reused = 0;
    let rowsDone = 0;
    table.rows.forEach((row, i) => {
      const path = String(row[nameCol]).split('/').map(part => part.trim()).filter(Boolean);
      if (!path.length) return;
      try {
        let parent = defaultParent;
        const parentText = parentCol >= 0 ? String(row[parentCol]).trim() : '';
        if (parentText) {
          const parentId = folderIdFrom_(parentText);
          if (!parentId) throw userError_('"' + truncate_(parentText, 60) + '" is not a folder ID or link.');
          if (!parents[parentId]) parents[parentId] = getFolder_(parentId);
          parent = parents[parentId];
        }
        path.forEach(name => {
          // Check if folder already exists: reuse it, so running again creates no duplicates.
          const existing = parent.getFoldersByName(name);
          if (existing.hasNext()) {
            parent = existing.next();
            reused++;
          } else {
            parent = parent.createFolder(name);
            created++;
          }
        });
        ids[i] = parent.getId();
        rowsDone++;
      } catch (error) {
        if (errors.length < MAX_REPORTED_ERRORS_) errors.push('Row ' + (i + 2) + ': ' + friendlyDriveError_(error));
      }
    });
    if (!rowsDone && !errors.length) throw userError_('The ' + (config.folderNameColumn || 'Folder Name') + ' column has no folder names.');

    if (rowsDone) {
      if (idCol < 0) {
        idCol = table.headers.length;
        if (idCol + 1 > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), idCol + 1 - sheet.getMaxColumns());
        sheet.getRange(1, idCol + 1).setValue('Folder ID').setFontWeight('bold');
      }
      writeColumnCells_(sheet, idCol, table.rows.length, ids);
    }
    const parts = ['Created ' + plural_(created, 'folder') + (reused ? '; ' + plural_(reused, 'folder') + ' already existed and ' + (reused === 1 ? 'was' : 'were') + ' reused' : '') + '.'];
    if (errors.length) parts.push(plural_(errors.length, 'row') + ' failed.');
    if (rowsDone) parts.push('Folder IDs are in the "' + table.headers.concat(['Folder ID'])[idCol] + '" column.');
    return { success: rowsDone > 0, created: created, reused: reused, errors: errors, message: parts.join(' '), error: rowsDone ? undefined : errors[0] };
  }));
}

// ---------------------------------------------------------------------------
// Quick menu functions
// ---------------------------------------------------------------------------

function quickListFiles() {
  const ui = SpreadsheetApp.getUi();
  const response = ui.prompt('List Files',
    'Paste a Drive folder link or ID, or leave empty for all of My Drive. The files are listed in a new sheet.', ui.ButtonSet.OK_CANCEL);
  if (response.getSelectedButton() !== ui.Button.OK) return;
  const result = listFilesToSheet({ folder: response.getResponseText().trim(), includeSubfolders: true, maxItems: DEFAULT_MAX_ITEMS_ });
  ui.alert(result.success ? 'Files listed' : 'Could not list the files', result.success ? result.message : result.error, ui.ButtonSet.OK);
}

function quickCreateFolders() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (findColumn_(readTable_(sheet), 'Folder Name') < 0) {
    ui.alert('Create Folders',
      'Put the names of the folders to create in a column with the header "Folder Name" (row 1) of the active sheet, one per row. ' +
      'Use / for nested folders (for example Clients/Acme). An optional "Parent Folder ID" column sets where each folder is created ' +
      '(a folder ID or link; empty means My Drive). Then choose Create Folders again, or use the Organize tab of the File Manager.',
      ui.ButtonSet.OK);
    return;
  }
  const result = createFolders({});
  ui.alert(result.success ? 'Folders created' : 'Could not create the folders',
    (result.success ? result.message : result.error) + (result.errors && result.errors.length ? '\n\n' + result.errors.slice(0, 10).join('\n') : ''),
    ui.ButtonSet.OK);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A folder from an ID or a Drive link; empty or "root" means My Drive. */
function resolveFolder_(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!text || text.toLowerCase() === 'root') return DriveApp.getRootFolder();
  const id = folderIdFrom_(text);
  if (!id) throw userError_('"' + truncate_(text, 60) + '" is not a Drive folder ID or link.');
  return getFolder_(id);
}

function getFolder_(id) {
  try {
    return DriveApp.getFolderById(id);
  } catch (error) {
    throw userError_('No folder with the ID ' + id + ' was found, or you do not have access to it.');
  }
}

/** A file ({ file }) or a folder ({ folder }) by ID. */
function getItem_(id) {
  let file = null;
  try {
    file = DriveApp.getFileById(id);
  } catch (error) {
    file = null;
  }
  if (file && file.getMimeType() !== FOLDER_MIME_) return { file: file, folder: null };
  try {
    return { file: null, folder: DriveApp.getFolderById(id) };
  } catch (error) {
    throw userError_('No file or folder with the ID ' + id + ' was found, or you do not have access to it.');
  }
}

function folderIdFrom_(value) {
  const text = String(value || '').trim();
  const match = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(text) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(text);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(text) ? text : '';
}

function itemIdFrom_(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  const match = /\/d\/([A-Za-z0-9_-]{10,})/.exec(text) || /\/folders\/([A-Za-z0-9_-]{10,})/.exec(text) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(text);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(text) ? text : '';
}

/** The sheet's header row and data rows. */
function readTable_(sheet) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headers: [], rows: [] };
  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  return { headers: values[0].map(header => String(header).trim()), rows: values.slice(1) };
}

function findColumn_(table, name) {
  const wanted = String(name || '').trim().toLowerCase();
  return table.headers.findIndex(header => header.toLowerCase() === wanted);
}

function requireColumn_(table, name) {
  const index = findColumn_(table, name);
  if (index < 0) {
    throw userError_('The active sheet has no "' + name + '" column in row 1. ' +
      (table.headers.length ? 'Its columns are: ' + truncate_(table.headers.filter(Boolean).join(', '), 200) + '.' : 'It is empty; list files first.'));
  }
  return index;
}

function friendlyDriveError_(error) {
  if (error && error.userFacing) return error.message;
  const message = error && error.message ? error.message : String(error);
  if (/permission|access denied|insufficient/i.test(message)) return 'You do not have permission to change this item.';
  return message.replace(/^Exception:\s*/, '');
}

/**
 * Text is written so Google Sheets keeps it exactly as it is: a leading apostrophe stops names
 * such as "=SUM(A1)", "001" or "TRUE" from becoming formulas, numbers or booleans.
 */
function cellValue_(value) {
  if (typeof value !== 'string' || value === '' || /^https?:\/\//i.test(value)) return value;
  const plainWords = /^[A-Za-zÀ-￿][^0-9]*$/.test(value) && !/^(true|false)$/i.test(value);
  return plainWords ? value : "'" + value;
}

function uniqueSheetName_(ss, wanted) {
  const base = truncate_(String(wanted).replace(/[\[\]*?:\\/]/g, ' ').trim() || 'Files', 90);
  let name = base;
  let counter = 2;
  while (ss.getSheetByName(name)) {
    name = base + ' (' + counter + ')';
    counter++;
  }
  return name;
}

function formatBytes_(bytes) {
  if (bytes < 1024) return bytes + ' bytes';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function plural_(count, word) {
  return count + ' ' + word + (count === 1 ? '' : 's');
}

function truncate_(text, length) {
  const value = text === null || text === undefined ? '' : String(text);
  return value.length > length ? value.slice(0, length - 1) + '…' : value;
}

function respond_(action) {
  try {
    return action();
  } catch (error) {
    if (error && error.userFacing) return { success: false, error: error.message };
    throw error;
  }
}

function userError_(message) {
  const error = new Error(message);
  error.userFacing = true;
  return error;
}

function withDocumentLock_(action) {
  const lock = LockService.getDocumentLock() || LockService.getUserLock();
  if (!lock.tryLock(30000)) throw userError_('Another FileFlow operation is running in this spreadsheet. Try again in a moment.');
  try {
    return action();
  } finally {
    lock.releaseLock();
  }
}

/**
 * Runs once, the moment the add-on is installed.
 *
 * Without this the menu only appears the next time the file is opened, so a
 * new user installs the add-on, looks at an unchanged spreadsheet, and
 * reasonably concludes it is broken. onOpen builds the same menu, so this
 * simply runs it now.
 */
function onInstall(e) {
  onOpen(e);
}
