# Changelog

## 1.2.0 - 2026-12-09

FileFlow no longer asks for access to your whole Google Drive. It now uses the narrower `drive.file` permission: it can open only the files and folders you pick in the Google file picker, and the folders it creates itself. Details are in [TESTING.md](TESTING.md).

### Changed

- **Permission**: `https://www.googleapis.com/auth/drive` (see, edit and delete all your Drive files) is replaced by `https://www.googleapis.com/auth/drive.file` (only the files you pick and the ones FileFlow creates). `drive.file` is not a restricted scope, so publishing FileFlow no longer needs the yearly security assessment Google requires for restricted scopes.
- **List Files** (sidebar and menu) opens the Google file picker. Select the files and folders to list, several at once with Shift-click or Ctrl-click (Cmd-click on a Mac); they are listed in a new sheet, "Picked Files", with the same columns as before. A picked folder is listed as one row, without its contents: to list the files inside a folder, open the folder in the picker and select them. The type filter still works.
- The **Folder Path** column shows only the folders FileFlow can open (folders you picked or it created); it is empty when it cannot see the folder a file is in. The **Parent ID** column is filled in as before.
- **Create Folders** creates folders in My Drive, or in a parent folder you pick. A per-row **Parent Folder ID** must be a folder you picked or that FileFlow created.
- **Create Folders** now skips rows that already have a **Folder ID**, so running it again creates no duplicates; a new row with the same path reuses the folders FileFlow made for an earlier row. (FileFlow can no longer search your Drive for a folder with the same name.)
- When an operation has to leave a row out (for example a file FileFlow cannot open), the reason is written to the row's **FileFlow Result** cell as "Not done: ..." as soon as you click Execute Operation, as well as listed in the sidebar. Nothing else in the sheet or in Drive changes before you confirm.
- Rows with a file or folder FileFlow cannot open get a plain message instead of Drive's error, for example "FileFlow can only open files and folders you pick or that it created. Use "Pick files and folders" to give it access."
- About shows version 1.2 and explains what FileFlow can open.

### Added

- **Pick files and folders** button on the List Files tab, **Pick target folder** on the Operations tab (Move and Copy) and **Pick parent folder** on the Organize tab. The last two write the picked folder's ID into the selected rows of the sheet (the column is added when it is missing).
- The picker dialog (`src/Picker.html`). The add-on's publisher sets it up once with two script properties, `PICKER_API_KEY` and `PICKER_APP_ID`; until then the dialog says so. Problems in the dialog (picker not set up, picker blocked, a file picked where a folder is needed, picked items FileFlow could not open) are shown as plain text, and the picker can be opened again.

### Removed

- Listing a folder's contents, including subfolders, and listing all of My Drive: `drive.file` does not allow FileFlow to see what is inside a folder or to search Drive.
- The folder browser and the folder box on the List Files tab, the **Include subfolders** and **Maximum items** options, and the folder prompt of the List Files menu item (it opens the picker instead).
- The **Create in** box (default parent folder) on the Organize tab: select the rows and use **Pick parent folder** instead. Rows with an empty parent are created in My Drive.
- Reusing folders that already existed in Drive but were not created by FileFlow for that sheet.
- Server functions `listFilesToSheet` and `browseFolder`, replaced by `showPicker`, `getPickerConfig` and `usePickedItems`.

## 1.1.0 - 2026-12-08

Built on the owner's latest version. Details, with the owner's line numbers, are in [TESTING.md](TESTING.md).

### Fixed

- **List Files** in the sidebar never worked with real files: the server returned the file list with `Date` values, which `google.script.run` turns into `null`, so the page failed and nothing was written. Listing now happens in one server call that writes the sheet and returns a summary.
- Listing cleared the active sheet (contents and formatting) without warning, from the sidebar and from the menu. Each listing now goes to a new sheet named after the folder; no sheet is ever cleared or overwritten, not even one with the listing's name.
- Listing walked all of My Drive by default with up to 1,000 items and no time check, so large Drives hit the Apps Script time limit with nothing written. Listings now have a maximum (500 by default, up to 5,000) and stop cleanly before the limit, saying so.
- **Copy Files** and **Delete Files** in the sidebar did nothing (the buttons were never connected).
- Move and Rename ran as soon as **Execute Operation** was clicked, with no confirmation. Every operation now lists the items it will change, by their names in Drive, and changes nothing until you confirm; it then changes only those items, on the sheet that was checked, and leaves alone any row that was filled in, changed or moved after the confirmation. One confirmation covers at most 200 items.
- Trashing a folder row trashed everything inside it without saying so; the confirmation now announces folders and their contents, and that the trash keeps items for 30 days.
- Running Copy again made another copy of every row, and the other operations redid rows that were already done. Rows already done are now left out, so a run can also continue after the 200-item limit.
- Folder rows in the File ID column were opened as files only; folders can now be moved, renamed and trashed, and copying a folder (which Drive cannot do) is refused with a clear reason before anything runs. Moving a folder into itself is reported the same way.
- Errors of individual rows were never shown: the sidebar only reported "N items processed". Problems are now listed with their sheet row and the reason, and every processed row gets a result in the sheet. Results are written only to the cells FileFlow sets, so formulas elsewhere in the sheet are kept.
- Without the Delete Confirm column, Delete reported success and deleted nothing; missing columns are now explained, with the columns the sheet does have.
- **Create Folders** reported existing folders as errors; it now reuses them, so it can be run again safely. It also read parent folders from a column named like the listing's folder-name column, and only wrote IDs to a "New Folder ID" column if one existed.
- **Create Folders** in the menu only showed a message pointing to the sidebar; it now creates the folders named in the active sheet.
- File names that look like formulas, numbers or booleans (for example `=HYPERLINK(...)`, `001`, `TRUE`) were turned into formulas or values when listed; they are now written as text.
- Column names had to match exactly, including letter case and spaces; folder links were rejected everywhere.
- Sidebar: messages, including errors, disappeared after 5 seconds and read "Error: Error: ..."; tabs and operation cards relied on the global `event`, so clicking a card's icon highlighted the icon instead of the card; buttons stayed active during long operations, so a second click could run an operation twice; messages could appear below the visible part of the sidebar (the confirmation, results and errors are now scrolled into view); the ignored `setWidth(400)` is removed.
- The manifest time zone is `Etc/UTC`; listed dates are real date cells shown in the spreadsheet's time zone.

### Added

- Folder browser in the sidebar for choosing folders, and support for folder links as well as IDs.
- File type filter (by extension or readable type) and a maximum number of items for listings.
- Listing columns: readable type, MIME type, folder path and empty Target Folder, New Name and Delete Confirm columns ready for the operations.
- A **FileFlow Result** column with the outcome of each processed row.
- Nested folder paths (`Clients/Acme`), a default parent folder, and a **Folder ID** column for created folders.
- Unit tests (`test/fileflow.test.mjs`), browser flow tests (`test-ui/fileflow-flows.test.mjs`), TESTING.md and marketplace listing data.

### Changed

- "Delete Files" is now **Move to Trash**, which is what it always did (items can be restored from the Drive trash). DELETE is accepted in any letter case.
- The default parent column for Create Folders is **Parent Folder ID** (folder IDs or links).
- The sidebar loads Roboto from Google Fonts; icons are hidden if the icon font cannot load. About shows version 1.1 and the actual features.
- The full Drive scope is kept: FileFlow works on files the user already has, which `drive.file` does not allow (see TESTING.md for the alternatives).

### Removed

- `organizeFiles`, a server function no page called, which moved every file matching a raw Drive search query with no preview.
- Unused `getFolderTree`/`buildFolderTree` (replaced by the folder browser), `getFileStatistics`/`analyzeFolder` (the listing message gives the file count and total size) and `include`.
- `listFiles` and `writeFilesToSheet` (replaced by `listFilesToSheet`), and `moveFiles`, `copyFiles`, `renameFiles` and `deleteFiles` (replaced by `previewFileOperation` and `applyFileOperation`, so no server function changes Drive without a confirmed list).

## 1.0.0

- Original release.
