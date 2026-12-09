# FileFlow test report

Version 1.2.0, tested 2026-12-09. This version replaces the restricted `https://www.googleapis.com/auth/drive` scope with `https://www.googleapis.com/auth/drive.file` and the Google Picker. The review of version 1.1.0 (bugs found in the owner's code and their fixes) follows in [Version 1.1.0 review](#version-110-review-2026-12-08).

## Version 1.2.0: `drive.file` and the Google Picker

### What `drive.file` allows

With `drive.file`, FileFlow can open only the Drive items the user picks in the Google Picker (opened with FileFlow's app ID) and the items FileFlow creates. Opening any other ID fails as if it did not exist. Picking a folder gives access to the folder itself (open, rename, move, trash, create folders in it, move picked files into it), not to its contents. FileFlow cannot list a folder's contents, search Drive or see My Drive as a whole. Access to picked items lasts, so each item is picked once.

### What changed for users

| Feature | 1.1.0 (`drive`) | 1.2.0 (`drive.file` + Picker) |
|---|---|---|
| List Files | A folder's contents (optionally with subfolders) or all of My Drive, chosen in a folder browser or by pasting a link | The files and folders picked in the Google Picker (multi-select, up to 500 per pick), in a new "Picked Files" sheet with the same 14 columns. A picked folder is one row, without its contents; to list its files, open it in the picker and select them. The type filter is kept. |
| Folder Path / Parent ID columns | Path below the listed folder | Path made of the folders FileFlow can open (picked or created); empty when it cannot see the parent. Parent ID as before. |
| Move, Copy, Rename, Move to Trash | Any item in the user's Drive | Unchanged for items FileFlow can open (picked or created), with the same preview, confirmation and FileFlow Result column. New **Pick target folder** fills the Target Folder of the selected rows. Rows with an item or target FileFlow cannot open get "Not done: FileFlow can only open files and folders you pick or that it created. ..." in FileFlow Result at preview time (or "Error: ..." if access disappears before the run). |
| Create Folders | In My Drive, a per-row parent or a default parent; existing folders with the same name reused | In My Drive, or in a picked folder (**Pick parent folder** fills the Parent Folder ID of the selected rows). A per-row parent must be picked or created by FileFlow. Rows with a Folder ID are skipped; folders made for earlier rows are reused for new rows with the same path. |
| List Files menu item | Prompt for a folder | Opens the picker |
| Folder browser, Include subfolders, Maximum items, Create in | Present | Removed |

### Whole-Drive behaviour that could not be replaced

- Listing the contents of a folder (with or without subfolders) and listing all of My Drive: `drive.file` gives no access to a folder's children, and listing or searching Drive is not allowed. The picker is the replacement: the user opens the folder in the picker and selects its files.
- The folder browser (it listed subfolders).
- Reusing a folder that already exists in Drive under the same name when it was not created by FileFlow for the sheet: FileFlow cannot search for it.
- Using a pasted file or folder ID the user never picked: the row gets the message above instead.
- The full folder path of a listed item when the folders above it were not picked.

### How the picker works

- `src/appsscript.json`: `drive` replaced by `drive.file`; the other two scopes are unchanged and no scope was added.
- The publisher sets two script properties, `PICKER_API_KEY` (an API key restricted to the Google Picker API) and `PICKER_APP_ID` (the number of the Cloud project the script uses). Nothing is hard-coded. `getPickerConfig()` returns `{ token: ScriptApp.getOAuthToken(), apiKey, appId }` and, when either property is missing or blank, throws "The file picker is not set up yet. The add-on's publisher needs to add PICKER_API_KEY and PICKER_APP_ID to the script properties (see PUBLISHING.md)." The token is not logged, stored or written anywhere.
- `showPicker(request)` (sidebar buttons) and the List Files menu item open `src/Picker.html` as a 600 x 425 modal dialog (`SandboxMode.IFRAME`), with the purpose (`list`, `target` or `parent`) and the dialog title set by the server. Target and parent requests check first that rows are selected.
- `Picker.html` loads `https://apis.google.com/js/api.js`, calls `getPickerConfig()`, loads the picker library and builds a `PickerBuilder` with `setOAuthToken`, `setDeveloperKey`, `setAppId`, `setOrigin(google.script.host.origin)`, `hideTitleBar()`, `setSize(598, 423)` and a Docs view with folders (folders only for target and parent), plus a shared drives view where the library offers it. Listing enables `MULTISELECT_ENABLED` with at most 500 items. On PICKED it sends only `{ id, name, mimeType, url }` per item to `usePickedItems()`; on CANCEL it closes. Messages are set with `textContent`. When the server refuses a pick (for example a file picked as a folder), the dialog shows why and offers **Open the picker again** (with a fresh token).
- `usePickedItems(request, items)` accepts only a known purpose, at most 500 items for a listing and one for a folder, and IDs matching `/^[A-Za-z0-9_-]{10,}$/`; anything else is refused before anything happens. Names and types are read from Drive again; the names sent by the page are ignored.

## How it was tested

| Layer | Command | What it covers | Result |
|---|---|---|---|
| Static checks | `npm run check` (also part of `npm test`) | Syntax, sidebar and dialog to server wiring, menu handlers, Apps Script API usage typechecked against `@types/google-apps-script`, manifest scopes (DriveApp is satisfied by `drive.file`), inline handlers, unescaped `innerHTML`, secrets | 0 errors, 0 warnings |
| Runtime smoke tests | `npm test` | The add-on loads, `onOpen` builds the menu in `AuthMode.NONE` and `FULL`, `onInstall` works, every menu item runs on a sample spreadsheet | pass |
| Unit tests | `npm test` (`test/fileflow.test.mjs`) | 21 tests, listed below | 21/21 pass |
| Browser test (generic) | `npm run test:ui` (`test-ui/ui.test.mjs`) | Renders the sidebar and the picker dialog in headless Chromium with `google.script.run` wired to the real server code, fills fields and clicks every visible button (Google's api.js is blocked, so the dialog shows its "could not be loaded" message) | pass |
| Browser test (flows) | `npm run test:ui` (`test-ui/fileflow-flows.test.mjs`) | Three scripted sessions with a stand-in for Google's picker library, described below | 3/3 pass |

Totals: `npm test` 33 tests (static, smoke and unit), 33 pass, 0 fail; `npm run test:ui` 6 tests (3 flows, the generic test and its 2 pages), 6 pass, 0 fail.

The mock's `DriveApp` can open every item. Most unit tests therefore put a model of `drive.file` in front of it (`restrictToPickedItems` in the test file): `getFileById`/`getFolderById` open only items "picked" in the test or created by the script and fail like Drive otherwise, an unpicked parent folder can be named by its ID but not read, and every call that lists or searches Drive (`getRootFolder`, `getFiles`, `getFolders`, `searchFiles`, `searchFolders`, `get...ByName`, ...) is refused and recorded; each of those tests ends by asserting that nothing was recorded.

### Unit tests (`test/fileflow.test.mjs`)

1. `onOpen` builds the add-on menu in `AuthMode.NONE`; the sidebar calls `showPicker`, `previewFileOperation`, `applyFileOperation` and `createFolders`, has the three Pick buttons and no folder browser; About shows version 1.2 and explains what FileFlow can open.
2. Static: the manifest has `drive.file` and no full Drive scope; no file in `src/` calls a Drive listing or search method or the Drive advanced service, or contains an API key or token; `Picker.html` loads api.js and sets the token, key, app ID, origin and multi-select, uses no `innerHTML`, `console` or browser storage.
3. `getPickerConfig` throws the exact "not set up" message with no properties, with only one of them and with a blank key; with both it returns the token, key and app ID (trimmed). After a whole pick, the token is in no log, property, sheet, toast, alert or page, and nothing else was stored.
4. `showPicker` for a listing opens a 600 x 425 modal "Picker" dialog titled "Pick files and folders to list" whose settings carry only the purpose's fields (escaped in the page: a `<img>` in the type filter does not appear as markup), multi-select and 500 items; for a target folder it reports the number of selected rows and asks for one folder; unknown purposes (including `toString`) are refused by both `showPicker` and `usePickedItems` and open nothing; the List Files menu item opens the picker without a prompt.
5. Picked items are checked: a missing or non-array list, an empty list, an ID with a path, a short ID, spaces, a number or an object as ID, a bare string, 501 items, and two folders for a target are each refused with a clear message; no sheet is added and no toast shown.
6. Listing picked items: a new "Picked Files" sheet with the 14 headers, names, types and MIME types read from Drive (the picker's names are wrong on purpose), sizes, folder paths, parent IDs, a real date, empty operation columns; a duplicate pick listed once; a file named `=HYPERLINK("x")` stays text; the sheet becomes active; the toast; the previously active sheet untouched; listing again creates "Picked Files (2)"; a user's own "Picked Files" sheet is never overwritten.
7. Under `drive.file`: the type filter (by extension or type, folders left out, with a note); folder paths only from picked folders; a listing with one item FileFlow cannot open lists the rest and reports the item; a listing where nothing can be opened adds no sheet and hints at `PICKER_APP_ID`.
8. Under `drive.file`: **Pick target folder** writes the folder's ID into the selected rows only, with a toast; the move of those rows then works; a picked file instead of a folder, a folder FileFlow cannot open and a selection without File IDs are refused; a sheet without a Target Folder column gets one, keeping a formula.
9. Under `drive.file`: a row whose file was not picked and a row whose target was not picked are left out of the preview with "Not done: ..." in FileFlow Result; access to the planned file disappearing before the run gives "Error: ..." with the same message; no raw Drive errors or stack traces anywhere.
10. Move: the preview lists items by their Drive names (not the File Name cell), changes neither Drive nor the sheet; the run moves a file (target as a link) and a folder (target as an ID) and writes FileFlow Result; a second preview finds nothing to change.
11. Never more than confirmed: rows marked, unmarked or shifted after the confirmation, and another active sheet, are left alone.
12. Refusal paths for invalid, tampered or outdated plans (missing column or sheet) change nothing.
13. Copy: new names, folders refused with "Not done: Folders cannot be copied; only files." in FileFlow Result, no second copy when previewed or applied again.
14. Rename and trash: only filled-in rows, DELETE in any case, a folder announced with its contents, items already done left out.
15. 205 rows: one confirmation covers 200, the next run the remaining 5.
16. Missing columns explained; bad rows (an unknown file, an invalid target, an unknown target, a folder moved into itself, a file as target) reported by sheet row with their reasons kept in FileFlow Result; the "nothing to do" message for Move and Copy points to Pick target folder.
17. Results keep formulas and hand-typed values in rows that were not processed.
18. Under `drive.file`: Create Folders builds `Clients/Acme` and `Clients/Globex` in My Drive (one `Clients`), `Reports` in a picked parent given as a link; an invalid parent and a parent that was not picked fail with clear messages in FileFlow Result; Folder IDs written, keeping a formula and old values; a second run skips the rows with a Folder ID; a new row `Clients/Initech` reuses the `Clients` folder made earlier.
19. Under `drive.file`: Create Folders reuses a folder it made for an earlier row only while that folder is out of the trash and its path still matches: with the earlier `Clients` in the trash, a new `Clients/Beta` row gets a new `Clients`; with `Design` moved into a folder named `Old`, a new `Team/Sales` row gets a new `Team` and nothing is created in `Old`.
20. Under `drive.file`: **Pick parent folder** fills a new Parent Folder ID column for the selected rows; Create Folders makes `Team/Design` and `Team/Sales` in the picked folder and `Other` in My Drive; a created folder works as a move target; no selection is refused.
21. Menu shortcuts: List Files opens the picker (no prompt, no sheet); Create Folders explains the layout (My Drive by default, Pick parent folder) and creates the folders; a second run skips them.

### Browser flow tests (`test-ui/fileflow-flows.test.mjs`)

Google's `api.js` is replaced by a small stand-in that records how the picker is built and lets the test pick items or cancel.

1. In a 300 x 600 px sidebar: **Pick files and folders** opens the dialog; the picker gets the user's token, the API key, the app ID, the origin, the size 598 x 423, multi-select with 500 items and views with folders in My Drive and shared drives; the token is not in the page. Picking two files and a folder sends only ID, name, type and link per item, closes the dialog and writes the "Picked Files" sheet. With one row selected, **Pick target folder** opens a folders-only, single-item picker; the picked folder lands in the row's Target Folder; **Move** shows the file by its Drive name as text (a name with `<img onerror>` runs no script) and moves only after **Yes, Run It**. Pick target folder without a selected row explains what to do and opens nothing. No horizontal scrolling, page errors or console errors.
2. The dialog explains problems as text: the exact "not set up" message (no picker is built and the picker cannot be reopened); Google's api.js blocked; Cancel closes without a server call (a picker library without shared drives gets one view and a hidden navigation); a file picked as the target folder is refused with its name as text, the dialog stays open and **Open the picker again** builds a new picker with a fresh token; a listing with an item FileFlow could not open stays open with a warning and the item listed.
3. On the Organize tab, **Pick parent folder** fills a Parent Folder ID column for the two selected rows; **Create Folders** creates `Team/Design` and `Team/Sales` in the picked folder; a second click creates nothing and says the rows were skipped.

### Mutation check

Each change below was made in a scratch copy and made at least one test fail. Server (unit tests, 13 of 13): picked IDs not checked; no cap on picked items; the app ID not required; left-out rows not written to FileFlow Result; rows with a Folder ID created again; a file accepted as target folder; Drive's raw error for an item or a target FileFlow cannot open (2); the purpose looked up without `hasOwnProperty`; the selection ignored; the token logged; a whole-Drive call added; the picker's names trusted. Dialog (flow tests, 4 of 4): whole picker documents sent; Cancel not closing; status written with `innerHTML`; no app ID.

A second, independent run of 22 mutations (17 in the server code, 5 in the dialog) first left three alive: an earlier folder reused while in the trash, an earlier folder reused without checking the names of the folders above it, and the dialog's problem list written with `innerHTML`. Unit test 19 and a problem line with markup in browser test 2 were added for them; all 22 are now caught.

## Mock gaps worked around (not edited)

- The mock's `DriveApp` opens every item and lists everything; `drive.file` is modelled in the unit tests by a proxy in front of it (see above). How real Drive answers `getParents()` for a picked item whose parent was not picked is not known here: FileFlow treats every parent lookup as optional (empty path, and an item is never assumed to be "already in" its target).
- The mock's `DriveApp.getFileById` refuses folder IDs; real Drive may return the folder as a `File`. `getItem_` checks the MIME type and falls back to `getFolderById`, so both behave the same.
- The mock's `getActiveRangeList()` holds only the active range, so a selection of several separate ranges is a manual check (FileFlow reads every range of the list).
- The mock's `getOwner()` always returns the current user; shared drive items (no owner) are a manual check.
- There is no real Google Picker in the tests: the flow tests use a stand-in for `api.js`. The picker's look, the grant of access through `setAppId`, and the real token are manual checks (below). Google's documentation (developers.google.com) could not be reached from the test machine; the dialog follows Google's Apps Script picker sample as remembered (600 x 425 dialog, `setSize(width - 2, height - 2)`, `hideTitleBar()`, `setOrigin(google.script.host.origin)`, `setAppId`), and the shared drives view (`setEnableDrives`, `Feature.SUPPORT_DRIVES`) is only added when the library has them.

## Known limitations

- FileFlow sees only what the user picks and the folders it creates: no listing of a folder's contents, no subfolder or My Drive listing, no Drive search. Pasted IDs of other items get a clear "Not done" or "Error" message.
- The Folder Path column is often empty or short: it only contains folders FileFlow can open.
- Create Folders cannot find folders it did not create for that sheet; clearing a Folder ID and running again creates a new folder.
- A pick covers at most 500 items, one confirmation at most 200, and a run stops after about four and a half minutes; run again for the rest.
- The confirmation shows the Drive names at the time of the preview; rows changed afterwards are left alone, but a file renamed in Drive meanwhile is still processed.
- Drive cannot copy folders; FileFlow copies files only. Move to Trash is restorable for 30 days; FileFlow never deletes permanently.
- The picker needs the publisher's API key and Cloud project number in the script properties, and the script must use that Cloud project.
- Items in shared drives have no owner, so their Owner cell is empty. Shortcuts are listed as items of type Shortcut; operations act on the shortcut.

## Manual checklist (real Google Sheets)

1. Set up the picker as in the README ("Set up the file picker"): a Cloud project with the Google Picker API enabled, an API key restricted to it, the script switched to that project, and the script properties `PICKER_API_KEY` and `PICKER_APP_ID` (the project number). Before adding them, **List Files** shows "The file picker is not set up yet. ..." in the dialog.
2. Install from source and reload: **Extensions > FileFlow** shows Open File Manager, List Files, Create Folders and About FileFlow. For Drive, the authorization screen asks only for the specific Drive files you use with the app, not for all of your Google Drive files.
3. **Open File Manager > Pick files and folders**: the Google picker opens in a dialog. Shift-click or Ctrl-click two files and a folder, open another folder and select a file in it, click **Select**: the dialog closes, a "Picked Files" sheet lists exactly those items (the folder as one row), and a message at the bottom right says what was listed. Name a file `=1+1` first: the sheet shows the text `=1+1`.
4. Select two rows of that sheet, **Operations > Move Files > Pick target folder**, pick a folder: its ID is in their Target Folder cells. **Execute Operation** lists both files by name; **Yes, Run It** moves them; check Drive and **FileFlow Result**. Use files whose current folder you did not pick: each must leave its old folder (not stay in both). This is the one Drive behaviour under `drive.file` the tests could not model.
5. Pasted ID without access: in a new row, paste the ID of a file you have never picked (and that FileFlow did not create) with a picked target folder, then **Execute Operation**: the row is left out and its FileFlow Result reads "Not done: FileFlow can only open files and folders you pick or that it created. Use "Pick files and folders" to give it access." Pick that file with **Pick files and folders** and run again: it moves.
6. **Copy Files** with a **New Name**; run it twice: one copy. **Rename Files**; **Move to Trash** with `DELETE` on a picked folder: the confirmation says its contents go too, and it can be restored from the trash.
7. In a new sheet, enter **Folder Name** values `Clients/Acme` and `Clients/Globex`, run **Extensions > FileFlow > Create Folders**: one `Clients` folder in My Drive with two subfolders, IDs in **Folder ID**. Run it again: no duplicates. Add `Clients/Initech` and run: it goes into the same `Clients`. Select a row, **Organize > Pick parent folder**, pick a folder and **Create Folders**: that row's folder is created there.
8. Pick a file in a shared drive (shared drives view of the picker): listing works with an empty Owner; moving it to a folder you cannot edit shows the reason in **FileFlow Result**.

## Version 1.1.0 review (2026-12-08)

Built on the owner's latest version of FileFlow, with the fixes and features of our review of the January copy ported onto it. Line numbers refer to the owner's files, and test numbers to the 1.1.0 test files. Version 1.1.0 kept the restricted `drive` scope; version 1.2.0 (above) replaced it, together with the folder browser and folder listing described here.

### How it was tested

| Layer | Command | What it covers | Result |
|---|---|---|---|
| Static checks | `npm run check` (also part of `npm test`) | Syntax, sidebar to server wiring, menu handlers, Apps Script API usage typechecked against `@types/google-apps-script`, manifest scopes, inline handlers, unescaped `innerHTML` | 0 errors, 0 warnings (the owner's version: 0 errors, 0 warnings) |
| Runtime smoke tests | `npm test` | The add-on loads, `onOpen` builds the menu in `AuthMode.NONE` and `FULL` with `createAddonMenu()`, `onInstall` works, every menu item runs on a sample spreadsheet, alone and one after another | pass |
| Unit tests | `npm test` (`test/fileflow.test.mjs`) | 15 tests, listed below | 15/15 pass |
| Browser test (generic) | `npm run test:ui` (`test-ui/ui.test.mjs`) | Renders the sidebar in headless Chromium with `google.script.run` wired to the real server code, fills fields and clicks every visible button | pass |
| Browser test (flows) | `npm run test:ui` (`test-ui/fileflow-flows.test.mjs`) | Two scripted sessions, described below | pass |

Totals: `npm test` 27 tests (static, smoke and unit), 27 pass, 0 fail; `npm run test:ui` 4 tests, 4 pass, 0 fail.

The generic suites alone would pass even on the original code, because the mock Drive they use is empty: with no files, the listing returned no `Date` values and the broken sidebar path never ran. The unit and flow tests build a real folder tree in the mock Drive first.

#### Unit tests (`test/fileflow.test.mjs`)

1. `onOpen` builds the add-on menu in `AuthMode.NONE`; the sidebar calls `listFilesToSheet`, `previewFileOperation` and `applyFileOperation` and sets no width; About shows version 1.1 and the author.
2. Listing a folder by its link (Tokyo time zone): the result reaches the sidebar (no `Date` objects); a new sheet "Files - Projects" with the 14 headers, readable types (Microsoft Excel, Text, Folder, PDF, Google Docs), sizes (blank for Google files and folders), folder paths, parent IDs, real dates with a date format; a file named `=HYPERLINK("x")` stays text; the listing sheet becomes active; the previously active sheet is untouched; listing again creates "Files - Projects (2)".
3. Extra rule 1: a sheet of the user already called "Files - Projects" is left exactly as it was; the listing goes to "Files - Projects (2)".
4. Listing options: the type filter (by extension or type label, folders left out), no subfolders, the item limit with its message, My Drive; errors for invalid input, a file ID instead of a folder, an empty folder and an out-of-range limit.
5. The folder browser: My Drive's subfolders sorted by name, a subfolder's parent, top-level folders going up to My Drive, invalid input.
6. Move: the preview lists the items by their names in Drive (not the File Name cell, which is changed to "Harmless old draft" in the test), says that folders move with their contents, returns the plan and changes neither Drive nor the sheet; the run moves the file (target given as a link) and the folder (target given as an ID), leaves rows without a target alone and writes **FileFlow Result**; a second preview finds nothing to change ("already done").
7. Never more than confirmed: after the trash preview, a collaborator marks another row DELETE, unmarks a planned row, and the user switches to another sheet; the run trashes only the planned, unchanged row on the planned sheet, leaves the other two alone and says why. A planned move whose row now holds another item (a row inserted above) is left alone.
8. Refusal paths: a missing plan, an unknown operation, an empty plan, a header row, a bad ID and more than 200 items are refused with "Nothing was changed"; a plan naming another file than the row holds changes nothing; a plan whose column or sheet was deleted is refused.
9. Copy: the preview lists both files (one with its new name) and reports the folder row as a problem; the run copies into the target, the original keeps its name, the result holds the new ID; a second preview finds nothing to copy, and applying the same confirmation again copies nothing.
10. Rename and trash: only rows with a different new name are renamed (an unchanged name is "already done"); only rows marked `delete`/`Delete` are trashed, another mark does nothing; a folder in the trash preview is announced with "everything inside it goes to the trash too" and the 30-day restore window; items already in the trash are left out.
11. 205 rows to rename: the preview covers 200 and says from which row the rest starts; after the run the next preview covers the remaining 5 (the 200 done ones are "already done").
12. Missing columns are explained with the sheet's columns; a lower-case `file id` header is found; unknown operations; unknown file IDs, invalid and unknown target folders and a folder moved into itself are listed by sheet row in the preview, and the preview writes nothing.
13. Writing results keeps a formula and a hand-typed value in rows that were not processed; a row that holds another item by the time results are written gets no result.
14. Create Folders: `Clients/Acme` and `Clients/Globex` create a shared `Clients` folder once; a parent given as a link; a blank row skipped; an invalid parent reported; folder IDs written to the **Folder ID** column, keeping a formula and an old value in rows that were not created; running again creates no duplicates; a default parent; a missing column explained.
15. Menu shortcuts: **List Files** with an empty answer lists My Drive in a new sheet and leaves the active sheet alone; Cancel does nothing; invalid input gets an alert; **Create Folders** explains the layout when the column is missing and creates the folders when it exists.

#### Browser flow tests (`test-ui/fileflow-flows.test.mjs`)

1. In a 300 x 600 px sidebar: the folder browser shows a folder named `Projects <img src=x onerror=...>` as text (no script runs), opens it and fills in its ID; **List Files** writes and activates the listing sheet. With a Target Folder filled in, **Move** shows "Move 1 item ..." and the file's name and destination, and moves nothing until **Yes, Run It**; a row a collaborator fills in while the confirmation is open is not moved. The confirmation, the result and error messages are scrolled fully into view. Editing a column field withdraws the confirmation. **Move to Trash** with no DELETE marks and **Rename** with a wrong column name show clear messages. Trashing a folder says its contents go too; **Cancel** trashes nothing. No horizontal scrolling, page errors or console errors.
2. On the Organize tab the browser picks the parent folder and **Create Folders** creates `Team/Design` and `Team/Sales` (3 folders, 1 reused) and writes the folder IDs.

#### Mutation check

Each of these was re-introduced in a scratch copy and made at least one unit test fail (12 of 12): the run not re-checking planned rows, the run using the active sheet, no "already done" check, no folder warning on trash, results overwriting formulas, no plan validation, no 200-item limit, no DELETE check, copied rows copied again, file names written unguarded, the listing clearing the active sheet, and results written to rows that changed. In the browser test, taking out the scrolling of N8 made flow test 1 fail.

### What the owner's version had already fixed

Compared with the January original: the MIME type comes from `getMimeType()` instead of downloading every file with `getBlob()` (`Code.gs:85-86`, `583-584`, our bug 3); moving uses `moveTo` instead of the deprecated `removeFile`/`addFile` (`Code.gs:234-236`, `528-530`, our bug 6); copying uses `makeCopy(name, folder)` (`Code.gs:288-292`, our bug 7); sidebar messages are escaped (`Sidebar.html:136`, `224`, part of our bug 18); the menu is built with `createAddonMenu()`, `onInstall` builds it, and form labels have `for` attributes. All of this is kept.

### Our bugs, checked against the owner's version

| # | Where (owner) | Symptom | Decision |
|---|---|---|---|
| 1 | `Code.gs:105`, `127`, `60-65`; `Sidebar.html:153-171` | `listFiles` returns each file's `lastUpdated` as a `Date`, so `google.script.run` delivers `null` and the sidebar fails reading `result.success`: **List Files** in the sidebar never works for a folder with files. The page would then send the whole list back to `writeFilesToSheet`. | Still present; fixed: one server call, `listFilesToSheet`, lists the folder, writes the sheet and returns a plain summary. Test 2. |
| 2 | `Code.gs:152-153`, `616`; `Sidebar.html:165` | Both the menu and the sidebar pass `clearSheet: true`, so listing erases the active sheet, contents and formatting. | Still present; fixed: every listing goes to a new sheet named after the folder; no sheet is ever cleared. Tests 2, 3. |
| 3 | `Code.gs:85-86`, `583-584` | MIME type read with `getBlob()`. | Already fixed by the owner; kept. |
| 4 | `Code.gs:45`, `48`, `76-138` | Listing walks all of My Drive by default with up to 1,000 items and no time check, so large Drives hit the 6-minute limit with nothing written. | Still present; fixed: a maximum (500 by default, up to 5,000) and a time budget; the sheet gets what was found and the message says it stopped early. Test 4. |
| 5 | `Sidebar.html:184-201` | **Copy Files** and **Delete Files** do nothing: `executeOperation` only handles move and rename. | Still present; fixed: every operation goes through the preview and the run. Tests 9, 10. |
| 6 | `Code.gs:234-236`, `528-530` | Deprecated `removeFile`/`addFile` for moving. | Already fixed by the owner (`moveTo`); kept. |
| 7 | `Code.gs:288-292` | Copies placed with `removeFile`/`addFile`. | Already fixed by the owner (`makeCopy(name, folder)`); kept. |
| 8 | `Code.gs:231`, `285`, `340`, `389` | Every row is opened with `getFileById` only. Folder rows (which the listing includes) depend on how Drive answers that call for a folder (the mock refuses it), copying a folder fails with Drive's raw error, and trashing a folder takes its contents along unannounced. | Still present; fixed: files and folders are both found (`getItem_` checks the MIME type); folders can be moved, renamed and trashed, the confirmation says what happens to their contents, and copying a folder is refused with a clear reason before the run. Tests 6, 9, 10. |
| 9 | `Code.gs:244`, `301`, `349`, `398`; `Sidebar.html:214-221` | The errors of individual rows are returned but never shown; the sidebar displays "Operation completed: N items processed" using whichever key comes first. | Still present; fixed: problems are listed by sheet row in the confirmation and the result, and every processed row gets a result in **FileFlow Result**. Tests 6, 12. |
| 10 | `Code.gs:372`, `383-386`, `398` | Without a Delete Confirm column, `values[i][-1]` is undefined, nothing is deleted and success is reported. | Still present; fixed: missing columns are explained, listing the sheet's columns. Test 12. |
| 11 | `Code.gs:214-215`, `266-268`, `323-324`, `371-372`, `420-421` | Column names have to match exactly (case and spaces). | Still present; fixed: case-insensitive, trimmed matching. Test 12. |
| 12 | `Code.gs:444-449`, `454-458` | Create Folders reports existing folders as errors and writes no ID, so it cannot be run twice. | Still present; fixed: existing folders are reused and their IDs written. Test 14. |
| 13 | `Code.gs:421`, `438-442` | The parent column defaults to "Parent Folder", the name of the listing's column of folder names, and only accepts IDs. | Still present; fixed: default "Parent Folder ID", accepting IDs or links, plus a default parent. Test 14. |
| 14 | `Code.gs:628-633` | **Create Folders** in the menu only shows a message pointing to the sidebar. | Still present; fixed: it creates the folders named in the active sheet, or explains the layout. Test 15. |
| 15 | `Code.gs:163-181` | File names are written as typed values: `=HYPERLINK(...)` becomes a formula (a shared file can carry such a name), `001` a number, `TRUE` a boolean (LIVE_TEST_FINDINGS.md, formula injection). | Still present; fixed: text that Sheets would convert is written with a leading apostrophe. Test 2. |
| 16 | `Code.gs:476-601` | Dead code: `organizeFiles` moves every file matching a raw Drive search query with no preview (a public server function the browser can call); `getFolderTree`, `getFileStatistics` and `analyzeFolder` are never called (and return `Date` values). The owner's `dead` checker reports them too. | Still present; removed (see "Owner features changed or removed"). |
| 17 | `Sidebar.html:140-145`, `174-177` | Tabs and operation cards use the global `event`: clicking a card's icon puts the selected style on the icon. | Still present; fixed: selected by data attributes. Flow test 1. |
| 18 | `Sidebar.html:225`, `228-230` | Messages vanish after 5 seconds, errors included, and read "Error: Error: ...". (The owner already escaped them.) | Partly present; fixed: errors and warnings stay, the server's message is shown once. Flow test 1. |
| 19 | `Sidebar.html:147-212` | No busy state: buttons stay active during long operations, so a second click runs an operation twice. | Still present; fixed: buttons are disabled while a request runs, and a confirmation is used once. |
| 20 | `Code.gs:52-55`, `608-612` | Folder links are rejected ("Invalid folder ID or insufficient permissions"). | Still present; fixed: folder IDs and links are accepted everywhere. Tests 2, 4. |

Summary: the owner's version had fixed 3 of our 20 bugs (3, 6, 7) and part of an 18th; 16 were still present, plus the rest of bug 18. All are fixed.

### New bugs found in this review

| # | Where (owner) | Symptom | Fix |
|---|---|---|---|
| N1 | `Sidebar.html:194-199`; `Code.gs:203-250`, `312-355` | Move and Rename run as soon as **Execute Operation** is clicked, on whatever the active sheet holds at that moment; there is no confirmation. (Our earlier review added a confirmation that only showed a count, and the run then re-read the active sheet, so rows marked after the confirmation, or another sheet activated meanwhile, were processed too.) | Two steps: `previewFileOperation` looks every row up in Drive and returns the exact plan (sheet ID, row, item ID and the value that asks for the change) with the Drive names; `applyFileOperation` acts on that plan only, on the planned sheet, and leaves any row that no longer holds the same item and value. At most 200 items per confirmation. Tests 6-8, 11; flow test 1. |
| N2 | `Code.gs:388-391` | Trashing a folder row trashes everything inside it, and nothing says so. | The confirmation counts the folders and says their contents go to the trash too, and that the trash keeps items for 30 days. Test 10; flow test 1. |
| N3 | `Code.gs:255-307`, `203-404` | Nothing records what was done: running Copy again makes another copy of every row, and the other operations redo and recount rows that are already done. | Rows already done (a "Copied" result, an item already in its target folder, already named or already in the trash) are left out as "already done", which also lets the next run continue after the 200-item limit. Tests 6, 9, 10, 11. |
| N4 | `Code.gs:231-236` | Moving a folder into itself fails with Drive's raw error. | Reported in the preview. Test 12. |
| N5 | `Code.gs:21` | `setWidth(400)` on a sidebar is ignored (sidebars are 300 px). | Removed; layout checked at 300 px. Test 1; flow test 1. |
| N6 | `appsscript.json:2` | Manifest time zone `Africa/Lagos`. | `Etc/UTC` (FileFlow formats no dates as text; listed dates are real date cells shown in the spreadsheet's time zone). |
| N7 | `Code.gs:635-637` | `include()` is never used. | Removed. |
| N8 | `Sidebar.html:132`, `223-226` | Messages are added at the end of the page, below the visible part of a short sidebar. (In our earlier copy, and in the first screenshot of this version, the confirmation appeared below the **Execute Operation** button, half out of view.) | The confirmation, results, errors and warnings are scrolled into view when they appear. Flow test 1. |

Our earlier review copy also rewrote the whole result and Folder ID columns from their values, which would have replaced a formula in those columns with its result; only the cells FileFlow sets are changed now (tests 13, 14).

### Features ported from our review

- One-call listing to a new sheet with readable type, MIME type, folder path, parent ID and empty Target Folder, New Name and Delete Confirm columns; type filter; maximum items; time budget.
- Folder browser in the sidebar; folder links accepted everywhere.
- Copy and Move to Trash wired up; folders handled; the **FileFlow Result** column; problems listed by sheet row.
- Create Folders with nested paths, reuse of existing folders, a default parent and a **Folder ID** column; the menu item creates the folders.
- Busy state, persistent errors and warnings, icons hidden when the icon font cannot load.

### Owner features changed or removed

- `listFiles` and `writeFilesToSheet` are replaced by `listFilesToSheet` (bugs 1, 2).
- `moveFiles`, `copyFiles`, `renameFiles` and `deleteFiles` are replaced by `previewFileOperation` and `applyFileOperation`, so no server function changes Drive without a confirmed plan (N1).
- `organizeFiles` is removed: no page or menu called it, and it moved every file matching a raw Drive search query with no preview. `getFolderTree`/`buildFolderTree` (replaced by the folder browser), `getFileStatistics`/`analyzeFolder` (the listing message gives the file count and total size) and `include` are removed as unused.
- "Delete Files" is labelled **Move to Trash**, which is what it always did.
- The sidebar loads Roboto instead of the Google Sans stylesheet and keeps 'Google Sans' first in the font list.
- Our earlier version's separate `Styles.html` is folded back into the owner's single-file `Sidebar.html`.

### Checkers

- `npm run check`: 0 errors, 0 warnings.
- The owner's checkers (`/home/user/gsheet/tools`, copied to a scratch folder and run on the final `src/` laid out as `FileFlow/`): `addon`, `apisig`, `blast`, `callgraph`, `crud`, `dead`, `finance`, `formula`, `honesty`, `idtest`, `injection`, `locale`, `logic`, `run`, `scopes`, `silent`, `stub`, `tz`, `undo`, `ux`, `wiring`, `xss` report no findings. Notes and disagreements:
  - `preview`: "previewFileOperation: Choose an operation" (not exercised: it needs an operation and a sheet of file IDs); unit tests 6-13 check that the preview changes nothing and that the run does exactly what it showed.
  - `smoke`: "Files that made no bridge call on load: FileFlow/Sidebar.html" is informational (the sidebar calls the server when a button is used).
  - On the owner's version their checkers report only the five unreachable functions (`dead`, agreeing with bugs 5 and 16). `injection` only feeds add/create functions, so it cannot see Drive names reaching the listing (bug 15); `ux` does not flag `setWidth(400)` (N5) or the listing clearing the active sheet (bug 2); none of them can see the `Date` values that break the sidebar listing (bug 1), because their mock Drive is empty.

### Mock gaps worked around (not edited)

- The mock's `DriveApp.getFileById` refuses folder IDs; in real Drive it may return the folder as a `File`. `getItem_` checks the MIME type and falls back to `getFolderById`, so both behave the same; the tests use the mock's behaviour.
- The mock's `getOwner()` always returns the current user, so the Owner column is only checked for being filled; shared drive items (no owner) are a manual check.
- The mock Drive is empty unless a test creates files; the generic suites therefore never list real files (see "How it was tested").
