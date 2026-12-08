# FileFlow test report

Version 1.1.0, tested 2026-12-08. Built on the owner's latest version of FileFlow (`/home/user/gsheet/FileFlow`), with the fixes and features of our review of the January copy ported onto it. Line numbers in the tables refer to the owner's files.

## Decision for the owner: the restricted `drive` scope

FileFlow keeps `https://www.googleapis.com/auth/drive`, a **restricted** scope. Publishing an add-on that requests it publicly needs Google's OAuth verification plus a yearly third-party security assessment (CASA); an add-on published only inside one Google Workspace organisation does not.

Why it is needed: FileFlow's features all work on files the user already has: List Files reads any folder the user names, and the operations move, copy, rename and trash those files. Alternatives considered:

| Alternative | Why it does not work |
|---|---|
| `drive.file` | Only covers files the add-on created or the user opened with it. FileFlow could list and change none of the user's existing files; only Create Folders would still work. |
| `drive.file` + Google Picker | The user would pick files in a Google Picker to grant access to them. Whether picking a folder grants access to everything inside it is not something DriveApp documents; it needs a Cloud project, an API key and a new UI, and it replaces the sheet-driven workflow (list a folder, mark rows, run). A separate product. |
| `drive.readonly` or `drive.metadata.readonly` | Both are restricted too and allow no changes. They would only make sense for a listing-only edition. |

Options: (1) keep `drive` and go through verification and the assessment; (2) publish privately to your own Workspace domain, where the restricted scope needs no verification; (3) ship a listing-only edition with `drive.metadata.readonly` (still restricted). The README and `marketplace.json` say plainly that FileFlow can see and change all of the user's Drive files.

## How it was tested

| Layer | Command | What it covers | Result |
|---|---|---|---|
| Static checks | `npm run check` (also part of `npm test`) | Syntax, sidebar to server wiring, menu handlers, Apps Script API usage typechecked against `@types/google-apps-script`, manifest scopes, inline handlers, unescaped `innerHTML` | 0 errors, 0 warnings (the owner's version: 0 errors, 0 warnings) |
| Runtime smoke tests | `npm test` | The add-on loads, `onOpen` builds the menu in `AuthMode.NONE` and `FULL` with `createAddonMenu()`, `onInstall` works, every menu item runs on a sample spreadsheet, alone and one after another | pass |
| Unit tests | `npm test` (`test/fileflow.test.mjs`) | 15 tests, listed below | 15/15 pass |
| Browser test (generic) | `npm run test:ui` (`test-ui/ui.test.mjs`) | Renders the sidebar in headless Chromium with `google.script.run` wired to the real server code, fills fields and clicks every visible button | pass |
| Browser test (flows) | `npm run test:ui` (`test-ui/fileflow-flows.test.mjs`) | Two scripted sessions, described below | pass |

Totals: `npm test` 27 tests (static, smoke and unit), 27 pass, 0 fail; `npm run test:ui` 4 tests, 4 pass, 0 fail.

The generic suites alone would pass even on the original code, because the mock Drive they use is empty: with no files, the listing returned no `Date` values and the broken sidebar path never ran. The unit and flow tests build a real folder tree in the mock Drive first.

### Unit tests (`test/fileflow.test.mjs`)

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

### Browser flow tests (`test-ui/fileflow-flows.test.mjs`)

1. In a 300 x 600 px sidebar: the folder browser shows a folder named `Projects <img src=x onerror=...>` as text (no script runs), opens it and fills in its ID; **List Files** writes and activates the listing sheet. With a Target Folder filled in, **Move** shows "Move 1 item ..." and the file's name and destination, and moves nothing until **Yes, Run It**; a row a collaborator fills in while the confirmation is open is not moved. The confirmation, the result and error messages are scrolled fully into view. Editing a column field withdraws the confirmation. **Move to Trash** with no DELETE marks and **Rename** with a wrong column name show clear messages. Trashing a folder says its contents go too; **Cancel** trashes nothing. No horizontal scrolling, page errors or console errors.
2. On the Organize tab the browser picks the parent folder and **Create Folders** creates `Team/Design` and `Team/Sales` (3 folders, 1 reused) and writes the folder IDs.

### Mutation check

Each of these was re-introduced in a scratch copy and made at least one unit test fail (12 of 12): the run not re-checking planned rows, the run using the active sheet, no "already done" check, no folder warning on trash, results overwriting formulas, no plan validation, no 200-item limit, no DELETE check, copied rows copied again, file names written unguarded, the listing clearing the active sheet, and results written to rows that changed. In the browser test, taking out the scrolling of N8 made flow test 1 fail.

## What the owner's version had already fixed

Compared with the January original: the MIME type comes from `getMimeType()` instead of downloading every file with `getBlob()` (`Code.gs:85-86`, `583-584`, our bug 3); moving uses `moveTo` instead of the deprecated `removeFile`/`addFile` (`Code.gs:234-236`, `528-530`, our bug 6); copying uses `makeCopy(name, folder)` (`Code.gs:288-292`, our bug 7); sidebar messages are escaped (`Sidebar.html:136`, `224`, part of our bug 18); the menu is built with `createAddonMenu()`, `onInstall` builds it, and form labels have `for` attributes. All of this is kept.

## Our bugs, checked against the owner's version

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

## New bugs found in this review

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

## Features ported from our review

- One-call listing to a new sheet with readable type, MIME type, folder path, parent ID and empty Target Folder, New Name and Delete Confirm columns; type filter; maximum items; time budget.
- Folder browser in the sidebar; folder links accepted everywhere.
- Copy and Move to Trash wired up; folders handled; the **FileFlow Result** column; problems listed by sheet row.
- Create Folders with nested paths, reuse of existing folders, a default parent and a **Folder ID** column; the menu item creates the folders.
- Busy state, persistent errors and warnings, icons hidden when the icon font cannot load.

## Owner features changed or removed

- `listFiles` and `writeFilesToSheet` are replaced by `listFilesToSheet` (bugs 1, 2).
- `moveFiles`, `copyFiles`, `renameFiles` and `deleteFiles` are replaced by `previewFileOperation` and `applyFileOperation`, so no server function changes Drive without a confirmed plan (N1).
- `organizeFiles` is removed: no page or menu called it, and it moved every file matching a raw Drive search query with no preview. `getFolderTree`/`buildFolderTree` (replaced by the folder browser), `getFileStatistics`/`analyzeFolder` (the listing message gives the file count and total size) and `include` are removed as unused.
- "Delete Files" is labelled **Move to Trash**, which is what it always did.
- The sidebar loads Roboto instead of the Google Sans stylesheet and keeps 'Google Sans' first in the font list.
- Our earlier version's separate `Styles.html` is folded back into the owner's single-file `Sidebar.html`.

## Checkers

- `npm run check`: 0 errors, 0 warnings.
- The owner's checkers (`/home/user/gsheet/tools`, copied to a scratch folder and run on the final `src/` laid out as `FileFlow/`): `addon`, `apisig`, `blast`, `callgraph`, `crud`, `dead`, `finance`, `formula`, `honesty`, `idtest`, `injection`, `locale`, `logic`, `run`, `scopes`, `silent`, `stub`, `tz`, `undo`, `ux`, `wiring`, `xss` report no findings. Notes and disagreements:
  - `preview`: "previewFileOperation: Choose an operation" (not exercised: it needs an operation and a sheet of file IDs); unit tests 6-13 check that the preview changes nothing and that the run does exactly what it showed.
  - `smoke`: "Files that made no bridge call on load: FileFlow/Sidebar.html" is informational (the sidebar calls the server when a button is used).
  - On the owner's version their checkers report only the five unreachable functions (`dead`, agreeing with bugs 5 and 16). `injection` only feeds add/create functions, so it cannot see Drive names reaching the listing (bug 15); `ux` does not flag `setWidth(400)` (N5) or the listing clearing the active sheet (bug 2); none of them can see the `Date` values that break the sidebar listing (bug 1), because their mock Drive is empty.

## Mock gaps worked around (not edited)

- The mock's `DriveApp.getFileById` refuses folder IDs; in real Drive it may return the folder as a `File`. `getItem_` checks the MIME type and falls back to `getFolderById`, so both behave the same; the tests use the mock's behaviour.
- The mock's `getOwner()` always returns the current user, so the Owner column is only checked for being filled; shared drive items (no owner) are a manual check.
- The mock Drive is empty unless a test creates files; the generic suites therefore never list real files (see "How it was tested").

## Known limitations

- **Restricted `drive` scope** (see the decision above).
- One confirmation covers at most 200 items and a run stops after about four and a half minutes; run the operation again for the rest (done rows are left out). A listing has at most 5,000 items; list subfolders separately for very large Drives.
- The confirmation shows the Drive names at the time of the preview; rows changed afterwards are left alone, but a file renamed in Drive meanwhile is still processed.
- Drive cannot copy folders; FileFlow copies files only.
- Move to Trash moves items to the Drive trash (restorable for 30 days); FileFlow never deletes permanently.
- Items in shared drives have no owner, so their Owner cell is empty; moving items between shared drives follows Drive's permissions.
- Shortcuts are listed as items of type Shortcut; operations act on the shortcut, not on its target.

## Manual checklist (real Google Sheets)

1. Install from source and reload: **Extensions > FileFlow** shows Open File Manager, List Files, Create Folders and About FileFlow. Authorization lists "See, edit, create and delete all of your Google Drive files".
2. Create a test folder with a PDF, a Google Doc and a subfolder. In the sidebar, **Browse** to it, **Use This Folder**, **List Files**: a new sheet "Files - <folder>" appears with types, sizes, dates in the spreadsheet's time zone and folder paths. The sheet that was open before is unchanged. Create a sheet with that name yourself first: it is left alone and the listing is "(2)".
3. Name a file `=1+1` and list the folder: the sheet shows the text `=1+1`, not `2` (LIVE_TEST_FINDINGS.md, formula injection).
4. Fill **Target Folder** with another folder's link for two rows; **Operations > Move Files > Execute Operation** lists both files by name with their destination. Before confirming, fill in a third row: only the two listed files move. Check Drive and the **FileFlow Result** column.
5. **Copy Files** with a **New Name**; run it twice: only one copy exists.
6. **Rename Files** for one row; type `DELETE` in **Delete Confirm** for a file and for the subfolder and run **Move to Trash**: the confirmation says the folder's contents go too; after confirming, both are in the Drive trash and can be restored.
7. In a new sheet, enter **Folder Name** values `Clients/Acme` and `Clients/Globex`, run **Extensions > FileFlow > Create Folders**: one `Clients` folder with two subfolders, IDs in **Folder ID**. Run it again: no duplicates.
8. **Extensions > FileFlow > List Files** with a pasted folder link lists it in a new sheet.
9. Use a folder in a shared drive: listing works with an empty Owner, and a move to a folder you cannot edit shows the reason in **FileFlow Result**.
