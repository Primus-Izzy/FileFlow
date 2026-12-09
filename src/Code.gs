/**
 * FileFlow - Google Drive File Management from Google Sheets
 * Organize, manage, and automate your Google Drive files directly from spreadsheets
 */

const FOLDER_MIME_ = 'application/vnd.google-apps.folder';
const LISTING_HEADERS_ = ['File Name', 'File ID', 'URL', 'Type', 'MIME Type', 'Size (bytes)', 'Last Updated', 'Owner', 'Folder Path', 'Parent ID', 'Is Folder', 'Target Folder', 'New Name', 'Delete Confirm'];
const LISTING_SHEET_NAME_ = 'Picked Files';
const RESULT_HEADER_ = 'FileFlow Result';
const MAX_REPORTED_ERRORS_ = 50;
const MAX_PLAN_ITEMS_ = 200; // items one confirmation can cover
const TIME_BUDGET_MS_ = 270000; // stop well before Apps Script's 6-minute limit
const PREVIEW_TIME_BUDGET_MS_ = 120000;
const MAX_PATH_DEPTH_ = 20; // parent folders followed for a listed item's folder path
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

// FileFlow uses the drive.file scope: it can open only the files and folders the user picks in the
// Google Picker (Picker.html) and the ones it creates itself. Drive answers "not found" both for
// an item the user did not pick and for an ID that does not exist, so one message covers both.
const NO_ACCESS_ITEM_ = 'FileFlow can only open files and folders you pick or that it created. Use "Pick files and folders" to give it access.';
const NO_ACCESS_TARGET_ = 'FileFlow can only use target folders you pick or that it created. Select the row and use "Pick target folder".';
const NO_ACCESS_PARENT_ = 'FileFlow can only create folders inside folders you pick or that it created. Select the row and use "Pick parent folder".';

// Google Picker. The publisher sets two script properties once: PICKER_API_KEY (an API key
// restricted to the Google Picker API) and PICKER_APP_ID (the Google Cloud project number).
const PICKER_NOT_SET_UP_ = 'The file picker is not set up yet. The add-on\'s publisher needs to add PICKER_API_KEY and PICKER_APP_ID to the script properties (see PUBLISHING.md).';
// Picking grants access only when PICKER_APP_ID matches the script's Cloud project.
const PICKED_NOT_OPENED_HINT_ = 'If this keeps happening, the add-on\'s publisher should check that PICKER_APP_ID is the project number of the add-on\'s Google Cloud project (see PUBLISHING.md).';
const PICKER_SIZE_ = { width: 600, height: 425 }; // the dialog size of Google's Apps Script Picker sample
const PICKED_ID_PATTERN_ = /^[A-Za-z0-9_-]{10,}$/;
const MAX_PICKED_ITEMS_ = 500;
const PICK_PURPOSES_ = {
  list: {
    title: 'Pick files and folders to list',
    maxItems: MAX_PICKED_ITEMS_,
    foldersOnly: false,
    hint: 'Select the files and folders to list. Shift-click or Ctrl-click selects several (Cmd-click on a Mac). ' +
      'A folder is listed without its contents: to list its files, open the folder and select them.'
  },
  target: {
    title: 'Pick the target folder',
    maxItems: 1,
    foldersOnly: true,
    hint: 'Select the folder to move or copy the items of the selected rows to.'
  },
  parent: {
    title: 'Pick the parent folder',
    maxItems: 1,
    foldersOnly: true,
    hint: 'Select the folder to create the folders of the selected rows in.'
  }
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
    'FileFlow v1.2\n\n' +
    'Google Drive file management tool for Google Sheets.\n\n' +
    'Features:\n' +
    '• List Files: pick files and folders in the Google file picker and list them in a new sheet\n' +
    '• Operations: move, copy, rename or trash the files you mark in a sheet, after confirming the exact list\n' +
    '• Create Folders: create the folders named in a sheet (use / for nested folders)\n\n' +
    'Access: FileFlow can only open the files and folders you pick and the folders it creates; it never sees the rest of your Drive. ' +
    'Select several items in the picker with Shift-click or Ctrl-click (Cmd-click on a Mac). ' +
    'Picking a folder lets FileFlow move, rename or trash it and create folders in it, but not see the files inside: ' +
    'to list those, open the folder in the picker and select its files.\n\n' +
    'Open File Manager for all options.\n\n' +
    'Author: Isreal Oyarinde\n' +
    'https://github.com/Primus-Izzy/FileFlow',
    ui.ButtonSet.OK);
}

// ---------------------------------------------------------------------------
// Google Picker
//
// FileFlow can open only what the user picks (and what it creates), so every action that needs a
// Drive item opens the Picker in a dialog (Picker.html). The dialog gets the token, API key and
// app ID from getPickerConfig, and sends the picked items to usePickedItems, which checks them and
// reads every name and type from Drive again instead of trusting the page.
// ---------------------------------------------------------------------------

/**
 * Opens the Google Picker in a dialog.
 * request: { purpose: 'list', fileTypes } | { purpose: 'target', column, idColumn } | { purpose: 'parent', column, nameColumn }
 * 'target' and 'parent' fill a column of the selected rows, so the selection is checked first.
 * @return {Object} { success, message } or { success: false, error }
 */
function showPicker(request) {
  return respond_(() => {
    const checked = checkPickRequest_(request);
    let message = 'Pick the files and folders in the window that opened. FileFlow lists them in a new sheet.';
    if (checked.purpose !== 'list') {
      const rows = selectedRowsFor_(checked).rows.length;
      message = 'Pick the ' + checked.purpose + ' folder in the window that opened. FileFlow writes its ID into the "' + checked.column + '" column of ' + plural_(rows, 'selected row') + '.';
    }
    openPickerDialog_(checked);
    return { success: true, message: message };
  });
}

/**
 * What the Picker dialog needs: the user's OAuth token (handed to the dialog only, never logged or
 * stored), the publisher's API key and the Cloud project number as app ID.
 */
function getPickerConfig() {
  const properties = PropertiesService.getScriptProperties();
  const apiKey = String(properties.getProperty('PICKER_API_KEY') || '').trim();
  const appId = String(properties.getProperty('PICKER_APP_ID') || '').trim();
  if (!apiKey || !appId) throw userError_(PICKER_NOT_SET_UP_);
  return { token: ScriptApp.getOAuthToken(), apiKey: apiKey, appId: appId };
}

/**
 * Receives the items picked in Picker.html ({ id, name, mimeType, url } each) and does what the
 * request asked for. Only the IDs are used: names and types are read from Drive.
 * @return {Object} { success, message, problems[] } or { success: false, error, problems[] }
 */
function usePickedItems(request, items) {
  return respond_(() => {
    const checked = checkPickRequest_(request);
    const ids = checkPickedItems_(items, PICK_PURPOSES_[checked.purpose].maxItems);
    if (checked.purpose === 'list') return listPickedItems_(ids, checked);
    return withDocumentLock_(() => setPickedFolder_(checked, ids[0]));
  });
}

function openPickerDialog_(request) {
  const purpose = PICK_PURPOSES_[request.purpose];
  const template = HtmlService.createTemplateFromFile('Picker');
  template.settings = JSON.stringify({
    request: request,
    foldersOnly: purpose.foldersOnly,
    multiselect: purpose.maxItems > 1,
    maxItems: purpose.maxItems,
    width: PICKER_SIZE_.width,
    height: PICKER_SIZE_.height,
    hint: purpose.hint
  });
  const html = template.evaluate()
    .setWidth(PICKER_SIZE_.width)
    .setHeight(PICKER_SIZE_.height)
    .setSandboxMode(HtmlService.SandboxMode.IFRAME);
  SpreadsheetApp.getUi().showModalDialog(html, purpose.title);
}

/** A pick request from the sidebar or the dialog, reduced to the fields its purpose uses. */
function checkPickRequest_(request) {
  const source = request && typeof request === 'object' ? request : {};
  const purpose = typeof source.purpose === 'string' && Object.prototype.hasOwnProperty.call(PICK_PURPOSES_, source.purpose) ? source.purpose : '';
  if (!purpose) throw userError_('Unknown picker request. Nothing was changed.');
  const text = (value, fallback) => String(value === undefined || value === null ? '' : value).trim().slice(0, 200) || fallback;
  if (purpose === 'list') return { purpose: purpose, fileTypes: text(source.fileTypes, '') };
  if (purpose === 'target') return { purpose: purpose, column: text(source.column, 'Target Folder'), idColumn: text(source.idColumn, 'File ID') };
  return { purpose: purpose, column: text(source.column, 'Parent Folder ID'), nameColumn: text(source.nameColumn, 'Folder Name') };
}

/** The IDs of the picked items (duplicates removed); anything unexpected is refused. */
function checkPickedItems_(items, maxItems) {
  if (!Array.isArray(items) || !items.length) throw userError_('Nothing was picked. Nothing was changed.');
  if (items.length > maxItems) {
    throw userError_(maxItems === 1 ? 'Pick one folder. Nothing was changed.' : 'Pick at most ' + maxItems + ' items at a time. Nothing was changed.');
  }
  const ids = [];
  const seen = {};
  items.forEach(item => {
    const id = item && typeof item === 'object' && typeof item.id === 'string' ? item.id : '';
    if (!PICKED_ID_PATTERN_.test(id)) throw userError_('The picker sent an item FileFlow does not recognise. Nothing was changed; pick again.');
    if (!seen[id]) ids.push(id);
    seen[id] = true;
  });
  return ids;
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

/**
 * Lists the picked items in a new sheet. A picked folder is one row: FileFlow cannot see the files
 * inside a folder unless they were picked too.
 * request: { fileTypes: 'pdf, image' } (optional; folders are left out when it is set)
 */
function listPickedItems_(ids, request) {
  const filter = parseTypeFilter_(request.fileTypes);
  const started = Date.now();
  const paths = {};
  const rows = [];
  const problems = [];
  let files = 0;
  let folders = 0;
  let totalSize = 0;
  let filtered = 0;
  let unopened = 0;
  let notListed = 0;
  for (let i = 0; i < ids.length; i++) {
    if (Date.now() - started > TIME_BUDGET_MS_) {
      notListed = ids.length - i;
      break;
    }
    let row;
    try {
      row = listingRow_(getItem_(ids[i]), filter, paths);
    } catch (error) {
      unopened++;
      if (problems.length < MAX_REPORTED_ERRORS_) problems.push('Item ' + ids[i] + ': ' + (error && error.userFacing ? 'FileFlow could not open it.' : friendlyDriveError_(error)));
      continue;
    }
    if (!row) {
      filtered++;
      continue;
    }
    rows.push(row);
    if (row[10]) folders++;
    else files++;
    if (row[5]) totalSize += row[5];
  }

  const notes = [];
  if (folders) notes.push((folders === 1 ? 'The folder is' : 'Folders are') + ' listed without ' + (folders === 1 ? 'its' : 'their') + ' contents: to list the files in a folder, open it in the picker and select them.');
  if (filtered) notes.push(plural_(filtered, 'picked item') + ' did not match the types "' + request.fileTypes + '" and ' + (filtered === 1 ? 'was' : 'were') + ' left out (folders are left out when you filter by type).');
  if (unopened) notes.push('FileFlow could not open ' + plural_(unopened, 'picked item') + ' (see below).');
  if (unopened === ids.length) notes.push(PICKED_NOT_OPENED_HINT_);
  if (notListed) notes.push(plural_(notListed, 'picked item') + (notListed === 1 ? ' was' : ' were') + ' not listed because of the Apps Script time limit; pick ' + (notListed === 1 ? 'it' : 'them') + ' again.');
  if (!rows.length) return { success: false, error: ['Nothing was listed.'].concat(notes).join(' '), problems: problems };

  const sheet = writeListing_(LISTING_SHEET_NAME_, rows);
  const counts = [files ? plural_(files, 'file') : '', folders ? plural_(folders, 'folder') : ''].filter(Boolean).join(' and ');
  const message = ['Listed ' + counts + ' in the sheet "' + sheet.getName() + '"' + (files ? ' (' + formatBytes_(totalSize) + ')' : '') + '.'].concat(notes).join(' ');
  SpreadsheetApp.getActive().toast(message, 'FileFlow', 10);
  return {
    success: true,
    sheetName: sheet.getName(),
    files: files,
    folders: folders,
    totalSize: totalSize,
    problems: problems,
    message: message
  };
}

/** The listing row of a picked item ({ file } or { folder }), or null when the type filter leaves it out. */
function listingRow_(found, filter, paths) {
  const item = found.file || found.folder;
  const isFolder = !found.file;
  const name = item.getName();
  // getMimeType() reads metadata; getBlob() would download the whole file.
  const mimeType = isFolder ? FOLDER_MIME_ : item.getMimeType();
  if (filter.length && (isFolder || !matchesTypeFilter_(name, mimeType, filter))) return null;
  const size = isFolder || /^application\/vnd\.google-apps\./.test(mimeType) ? '' : item.getSize();
  const parent = parentOf_(item, paths);
  return [name, item.getId(), item.getUrl(), typeLabel_(mimeType, name), mimeType, size, item.getLastUpdated(),
    ownerEmail_(item), parent.path, parent.id, isFolder, '', '', ''];
}

/** The first parent's ID and the folder path above an item, as far as FileFlow can open those folders. */
function parentOf_(item, paths) {
  const parent = firstParent_(item);
  if (!parent) return { id: '', path: '' };
  let id = '';
  try {
    id = parent.getId();
  } catch (error) {
    return { id: '', path: '' };
  }
  return { id: id, path: folderPath_(parent, id, paths, 0) };
}

function firstParent_(item) {
  try {
    const parents = item.getParents();
    return parents.hasNext() ? parents.next() : null;
  } catch (error) {
    return null; // a parent folder FileFlow cannot open
  }
}

/** "Clients/Acme": the folder's name after those of the folders above it that FileFlow can open. */
function folderPath_(folder, id, paths, depth) {
  if (Object.prototype.hasOwnProperty.call(paths, id)) return paths[id];
  let name = '';
  try {
    name = folder.getName();
  } catch (error) {
    name = ''; // a folder the user did not pick: its name, and anything above it, stays unknown
  }
  paths[id] = name; // also stops a loop in the parents
  if (!name || depth >= MAX_PATH_DEPTH_) return name;
  const parent = firstParent_(folder);
  let parentId = '';
  try {
    parentId = parent ? parent.getId() : '';
  } catch (error) {
    parentId = '';
  }
  const above = parentId ? folderPath_(parent, parentId, paths, depth + 1) : '';
  paths[id] = above ? above + '/' + name : name;
  return paths[id];
}

/** Writes the listing to a new sheet; existing sheets are never cleared. */
function writeListing_(sheetName, rows) {
  const ss = SpreadsheetApp.getActive();
  const sheet = ss.insertSheet(uniqueSheetName_(ss, sheetName));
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
// Picked target and parent folders
// ---------------------------------------------------------------------------

/** Writes the picked folder's ID into the target or parent column of the selected rows. */
function setPickedFolder_(request, id) {
  let found;
  try {
    found = getItem_(id);
  } catch (error) {
    throw userError_('FileFlow could not open the picked folder. Nothing was changed. ' + PICKED_NOT_OPENED_HINT_);
  }
  if (!found.folder) throw userError_('"' + truncate_(found.file.getName(), 60) + '" is a file. Pick a folder. Nothing was changed.');
  const folder = found.folder;
  const selection = selectedRowsFor_(request);
  let column = findColumn_(selection.table, request.column);
  if (column < 0) column = appendColumn_(selection.sheet, selection.table, request.column);
  const updates = {};
  selection.rows.forEach(index => {
    updates[index] = folder.getId();
  });
  writeColumnCells_(selection.sheet, column, selection.table.rows.length, updates);
  const message = (request.purpose === 'target' ? 'Target' : 'Parent') + ' folder "' + folder.getName() + '" set for ' +
    plural_(selection.rows.length, 'row') + ' in the "' + selection.table.headers[column] + '" column.';
  SpreadsheetApp.getActive().toast(message, 'FileFlow', 8);
  return { success: true, folderName: folder.getName(), rows: selection.rows.length, problems: [], message: message };
}

/**
 * The active sheet and the selected data rows (0 = first row below the header) a target or parent
 * folder can be set for: rows with an item ID (target) or a folder name (parent).
 */
function selectedRowsFor_(request) {
  const sheet = SpreadsheetApp.getActiveSheet();
  const table = readTable_(sheet);
  const isTarget = request.purpose === 'target';
  const keyColumn = requireColumn_(table, isTarget ? request.idColumn : request.nameColumn);
  const rangeList = SpreadsheetApp.getActiveSpreadsheet().getActiveRangeList();
  const seen = {};
  const rows = [];
  (rangeList ? rangeList.getRanges() : []).forEach(range => {
    const last = Math.min(range.getLastRow(), table.rows.length + 1);
    for (let row = Math.max(range.getRow(), 2); row <= last; row++) {
      const value = table.rows[row - 2][keyColumn];
      if (seen[row] || !(isTarget ? itemIdFrom_(value) : String(value).trim())) continue;
      seen[row] = true;
      rows.push(row - 2);
    }
  });
  if (!rows.length) {
    throw userError_(isTarget ?
      'Select the rows of the items to move or copy first (rows with a ' + table.headers[keyColumn] + '), then click Pick target folder.' :
      'Select the rows of the folders to create first (rows with a ' + table.headers[keyColumn] + '), then click Pick parent folder.');
  }
  rows.sort((a, b) => a - b);
  return { sheet: sheet, table: table, rows: rows };
}

// ---------------------------------------------------------------------------
// Bulk operations on the files listed in the active sheet
//
// Every operation is two calls. previewFileOperation reads the sheet, looks every item up in
// Drive and returns the exact plan (sheet, row, item ID and the value that asks for the change)
// with the real names for the user to confirm; it changes nothing in Drive, and only writes the
// reason into the FileFlow Result column of rows it has to leave out. applyFileOperation then acts
// only on that plan, and only on rows that still hold the same item and the same value, so rows
// added or edited after the confirmation (by the user or a collaborator) are never touched.
// ---------------------------------------------------------------------------

/**
 * Works out what an operation would change, without changing anything in Drive.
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
    const leftOut = [];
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
        const message = friendlyDriveError_(error);
        if (problems.length < MAX_REPORTED_ERRORS_) problems.push('Row ' + job.row + ': ' + message);
        leftOut.push({ row: job.row, id: job.id, result: 'Not done: ' + message });
      }
    }
    // The rows left out keep their reason in the sheet, for example an item FileFlow cannot open.
    if (leftOut.length) {
      try {
        withDocumentLock_(() => writeResults_(sheet, table.headers[columns.id], leftOut));
      } catch (error) {
        if (!error || !error.userFacing) throw error; // another run holds the lock: the reasons are still listed below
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
    if (failed) notes.push(plural_(failed, 'row') + (failed === 1 ? ' has a problem and is' : ' have problems and are') + ' left out (see below and the ' + RESULT_HEADER_ + ' column).');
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
  if (!folders[targetId]) folders[targetId] = getFolder_(targetId, NO_ACCESS_TARGET_);
  return folders[targetId];
}

/** True when the item's only parent is the given folder. */
function isOnlyIn_(item, folderId) {
  try {
    const parents = item.getParents();
    let count = 0;
    let inside = false;
    while (parents.hasNext()) {
      count++;
      if (parents.next().getId() === folderId) inside = true;
    }
    return inside && count === 1;
  } catch (error) {
    return false; // a parent FileFlow cannot open: not known to be done, so the row stays in the plan
  }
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
  if (operation === 'move' || operation === 'copy') {
    return 'No rows have both a File ID and a ' + (config.targetFolderColumn || 'Target Folder') + '. Select the rows of the files to ' + operation +
      ' and click Pick target folder (or type the ID of a folder you picked or that FileFlow created).';
  }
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
  if (column < 0) column = appendColumn_(sheet, table, RESULT_HEADER_);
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

/** Adds a column with this header after the last one and returns its index. */
function appendColumn_(sheet, table, header) {
  const column = table.headers.length;
  if (column + 1 > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), column + 1 - sheet.getMaxColumns());
  sheet.getRange(1, column + 1).setValue(cellValue_(header)).setFontWeight('bold');
  table.headers.push(header);
  return column;
}

// ---------------------------------------------------------------------------
// Folder creation
// ---------------------------------------------------------------------------

/**
 * Creates the folders named in the active sheet. "Clients/Acme" creates nested folders. A row's
 * folders go into the folder in its parent column (one the user picked or FileFlow created) or,
 * when that is empty, into My Drive. Rows that already have a Folder ID are skipped, so running
 * again creates no duplicates, and folders FileFlow made for those rows are reused for new rows
 * with the same path. The folder IDs are written to a "Folder ID" column; when a row fails, every
 * processed row gets a result in the "FileFlow Result" column.
 * config: { folderNameColumn, parentFolderColumn }
 */
function createFolders(config) {
  return respond_(() => withDocumentLock_(() => {
    config = config || {};
    const sheet = SpreadsheetApp.getActiveSheet();
    const table = readTable_(sheet);
    const nameColumnName = config.folderNameColumn || 'Folder Name';
    const nameCol = requireColumn_(table, nameColumnName);
    const parentCol = findColumn_(table, config.parentFolderColumn || 'Parent Folder ID');
    let idCol = findColumn_(table, 'Folder ID');
    if (idCol < 0) idCol = findColumn_(table, 'New Folder ID');

    const done = [];
    const pending = [];
    table.rows.forEach((row, i) => {
      const path = String(row[nameCol]).split('/').map(part => part.trim()).filter(Boolean);
      if (!path.length) return;
      const parentText = parentCol >= 0 ? String(row[parentCol]).trim() : '';
      const folderId = idCol >= 0 ? folderIdFrom_(row[idCol]) : '';
      if (folderId) done.push({ path: path, parentKey: parentKeyOf_(parentText), id: folderId });
      else pending.push({ index: i, path: path, parentText: parentText });
    });
    if (!done.length && !pending.length) throw userError_('The ' + nameColumnName + ' column has no folder names.');

    const state = { parents: {}, known: {}, done: done, created: 0, reused: 0 };
    const ids = {};
    const results = {};
    const errors = [];
    let failed = 0;
    pending.forEach(job => {
      const before = state.created;
      try {
        ids[job.index] = createPath_(job, state).getId();
        const made = state.created - before;
        results[job.index] = made ? 'Created' + (made > 1 ? ' (' + made + ' folders)' : '') : 'Already existed';
      } catch (error) {
        failed++;
        const message = friendlyDriveError_(error);
        results[job.index] = 'Error: ' + message;
        if (errors.length < MAX_REPORTED_ERRORS_) errors.push('Row ' + (job.index + 2) + ': ' + message);
      }
    });

    const rowsDone = pending.length - failed;
    if (rowsDone) {
      if (idCol < 0) idCol = appendColumn_(sheet, table, 'Folder ID');
      writeColumnCells_(sheet, idCol, table.rows.length, ids);
    }
    let resultCol = findColumn_(table, RESULT_HEADER_);
    if (resultCol < 0 && failed) resultCol = appendColumn_(sheet, table, RESULT_HEADER_);
    if (resultCol >= 0) writeColumnCells_(sheet, resultCol, table.rows.length, results);

    const parts = ['Created ' + plural_(state.created, 'folder') + (state.reused ? '; ' + plural_(state.reused, 'folder') + ' already existed and ' + (state.reused === 1 ? 'was' : 'were') + ' reused' : '') + '.'];
    if (done.length) parts.push(plural_(done.length, 'row') + (done.length === 1 ? ' already has a Folder ID and was' : ' already have a Folder ID and were') + ' skipped (clear the Folder ID to create a folder again).');
    if (failed) parts.push(plural_(failed, 'row') + ' failed.');
    if (rowsDone) parts.push('Folder IDs are in the "' + table.headers[idCol] + '" column.');
    const message = parts.join(' ');
    const success = rowsDone + done.length > 0 || !failed;
    return { success: success, created: state.created, reused: state.reused, skipped: done.length, errors: errors, message: message, error: success ? undefined : message };
  }));
}

/** 'root' for My Drive, the folder ID for a parent ID or link, or null when the text is neither. */
function parentKeyOf_(parentText) {
  if (!parentText) return 'root';
  return folderIdFrom_(parentText) || null;
}

/** Creates (or reuses) the folders of one row's path and returns the last one. */
function createPath_(job, state) {
  const parentKey = parentKeyOf_(job.parentText);
  if (!parentKey) throw userError_('"' + truncate_(job.parentText, 60) + '" is not a folder ID or link.');
  let parent = null; // null: My Drive
  if (parentKey !== 'root') {
    if (!state.parents[parentKey]) state.parents[parentKey] = getFolder_(parentKey, NO_ACCESS_PARENT_);
    parent = state.parents[parentKey];
  }
  job.path.forEach((name, depth) => {
    const prefix = job.path.slice(0, depth + 1);
    const key = JSON.stringify([parentKey].concat(prefix));
    let folder = state.known[key] || createdEarlier_(state.done, parentKey, prefix);
    if (folder) {
      state.reused++;
    } else {
      folder = parent ? parent.createFolder(name) : DriveApp.createFolder(name);
      state.created++;
    }
    state.known[key] = folder;
    parent = folder;
  });
  return parent;
}

/**
 * The folder FileFlow made in an earlier run for this path (prefix of folder names under the same
 * parent), found through a row that already has a Folder ID: from that row's folder up through its
 * parents. FileFlow cannot search Drive for it.
 */
function createdEarlier_(done, parentKey, prefix) {
  for (let i = 0; i < done.length; i++) {
    const row = done[i];
    if (row.parentKey !== parentKey || row.path.length < prefix.length || prefix.some((name, k) => row.path[k] !== name)) continue;
    let folder = openFolder_(row.id);
    for (let level = row.path.length - 1; folder && level >= prefix.length; level--) {
      folder = firstParent_(folder);
      if (folder && nameOf_(folder) !== row.path[level - 1]) folder = null;
    }
    if (folder && !isTrashed_(folder)) return folder;
  }
  return null;
}

function openFolder_(id) {
  try {
    return DriveApp.getFolderById(id);
  } catch (error) {
    return null;
  }
}

function nameOf_(item) {
  try {
    return item.getName();
  } catch (error) {
    return '';
  }
}

function isTrashed_(item) {
  try {
    return item.isTrashed();
  } catch (error) {
    return true; // unknown: do not build on it
  }
}

// ---------------------------------------------------------------------------
// Quick menu functions
// ---------------------------------------------------------------------------

function quickListFiles() {
  openPickerDialog_(checkPickRequest_({ purpose: 'list' }));
}

function quickCreateFolders() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (findColumn_(readTable_(sheet), 'Folder Name') < 0) {
    ui.alert('Create Folders',
      'Put the names of the folders to create in a column with the header "Folder Name" (row 1) of the active sheet, one per row. ' +
      'Use / for nested folders (for example Clients/Acme). The folders are created in My Drive. To create them in another folder, ' +
      'open the File Manager, select their rows and click Pick parent folder on the Organize tab: it fills in a "Parent Folder ID" column. ' +
      'Then choose Create Folders again, or use the Organize tab.',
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

/** A folder by ID; noAccessMessage explains a folder FileFlow cannot open. */
function getFolder_(id, noAccessMessage) {
  try {
    return DriveApp.getFolderById(id);
  } catch (error) {
    let file = null;
    try {
      file = DriveApp.getFileById(id);
    } catch (fileError) {
      file = null;
    }
    if (file && file.getMimeType() !== FOLDER_MIME_) throw userError_('"' + truncate_(file.getName(), 60) + '" is a file, not a folder.');
    throw userError_(noAccessMessage);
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
    throw userError_(NO_ACCESS_ITEM_);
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
