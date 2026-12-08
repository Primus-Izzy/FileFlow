# FileFlow

Manage Google Drive files from Google Sheets: list a folder's files in a sheet, then move, copy, rename or trash them in bulk after checking the exact list, and create folders from a list.

**Author:** [Isreal Oyarinde](https://github.com/Primus-Izzy) · **Repository:** https://github.com/Primus-Izzy/FileFlow · **Website:** https://primus-izzy.github.io/FileFlow/

## Features

- **List Files**: lists the files (and optionally the subfolders) of any Drive folder, or all of My Drive, in a new sheet: name, ID, link, readable type (Google Sheets, PDF, Microsoft Word, Image, ...), MIME type, size, last updated, owner, folder path, parent folder ID and whether it is a folder, plus empty **Target Folder**, **New Name** and **Delete Confirm** columns for the operations. Filter by type (for example `pdf, docx, image`) and set a maximum number of items (500 by default, up to 5,000). Each listing goes to a new sheet; existing sheets are never cleared or overwritten.
- **Folder browser**: choose a folder by clicking through your Drive instead of copying IDs. Folder links and IDs can also be pasted.
- **Bulk operations** on the active sheet, using its File ID column:
  - **Move** each file or folder to the folder in its Target Folder cell (a folder ID or link). A folder moves with everything inside it.
  - **Copy** each file to its Target Folder, optionally with the name in its New Name cell. Rows already copied are not copied twice. (Drive cannot copy folders.)
  - **Rename** each file or folder to its New Name.
  - **Move to Trash** every file or folder with DELETE typed in its Delete Confirm cell. Trashed items can be restored from the Drive trash for 30 days.
- **You see exactly what will change**: **Execute Operation** looks every filled-in row up in Drive and lists the items by their names in Drive, with their destination or new name, and the rows that have a problem. Nothing changes until you click **Yes, Run It**, and then only the items in that list: a row that is filled in, changed or moved after the confirmation is left alone. Trashing a folder is announced with its contents. One confirmation covers at most 200 items; run the operation again for the rest (rows already done are left out).
- A **FileFlow Result** column records the outcome of every processed row (for example "Moved to Archive" or the reason a row failed); other cells, including formulas, are not touched.
- **Create Folders** from a column of names, with `/` for nested folders (`Clients/Acme`), an optional parent folder per row and a default parent. Existing folders are reused, so running it again creates no duplicates; the folder IDs are written to a **Folder ID** column.
- **Menu shortcuts**: **List Files** asks for a folder and lists it in a new sheet; **Create Folders** creates the folders named in the active sheet (or explains the layout it needs).
- Column names can be changed in the sidebar, and are matched without regard to letter case.
- File names that look like formulas, numbers or dates are written as text, so a shared file named `=IMPORTXML(...)` cannot run in your sheet.

## Install

**Google Workspace Marketplace:** coming soon.

### Try it from source

**(a) Without any tools**

1. Create a new Google Sheets spreadsheet.
2. Open **Extensions > Apps Script**.
3. For each file in [`src/`](src/), create a file with the same name in the Apps Script editor and paste its contents: `Code.gs` (script file) and `Sidebar.html` (HTML file; enter the name without `.html`).
4. Open **Project Settings**, tick **Show "appsscript.json" manifest file in editor**, then replace the contents of `appsscript.json` with [`src/appsscript.json`](src/appsscript.json).
5. Save, then reload the spreadsheet. The FileFlow menu appears under **Extensions**.

**(b) With clasp**

```bash
npm install
npm run deploy -- login     # sign in to Google once
npm run deploy -- setup     # creates the Apps Script project and .clasp.json
npm run deploy -- push      # uploads src/
```

Then, in the Apps Script editor (`npm run deploy -- open`), choose **Deploy > Test deployments > Install** and open a spreadsheet to try it.

## Usage

1. **Extensions > FileFlow > Open File Manager.**
2. **List Files** tab: paste a folder link, or click **Browse** to pick a folder (leave it empty for My Drive), choose whether to include subfolders, optionally enter file types and a maximum, and click **List Files**. A new sheet named after the folder opens with one row per item.
3. In that sheet, fill in the green columns for the items you want to change: **Target Folder** (a folder ID or link) to move or copy, **New Name** to rename (or to name a copy), **Delete Confirm** = `DELETE` to move to the trash.
4. **Operations** tab: choose Move Files, Copy Files, Rename Files or Move to Trash (change the column names if your sheet uses others) and click **Execute Operation**. Check the list of items and click **Yes, Run It**, or **Cancel**. The result of every row appears in the **FileFlow Result** column, and problems are listed in the sidebar.
5. **Organize** tab: put folder names in a **Folder Name** column (one per row, `/` for nested folders), optionally a **Parent Folder ID** column, choose where to create them (**Create in**), and click **Create Folders**.
6. **Extensions > FileFlow > List Files** and **Create Folders** do the same from the menu with the default settings.

A run stops after about four and a half minutes (Apps Script allows six); FileFlow says when it stopped early, and the next run continues with the rows that are not done yet.

## Permissions

| Scope | Why |
|---|---|
| `https://www.googleapis.com/auth/spreadsheets.currentonly` | Write file listings to new sheets, read the File ID, Target Folder, New Name, Delete Confirm and Folder Name columns, and write the FileFlow Result and Folder ID columns, in the spreadsheet where you use the add-on only. |
| `https://www.googleapis.com/auth/script.container.ui` | Show the FileFlow menu, the File Manager sidebar, prompts and result messages inside Google Sheets. |
| `https://www.googleapis.com/auth/drive` | List the files and folders in the Drive folders you choose; move, copy, rename and trash the items you confirm; and create folders. These are files you already have in Drive, so the narrower `drive.file` scope (which only covers files the add-on itself creates or that you open with it) cannot be used. |

The `drive` scope lets FileFlow see and change all of your Drive files; it only changes the items you confirm. It is a restricted scope: Google reviews it (including a yearly security assessment) before the add-on can be published publicly on the Marketplace.

## Privacy

FileFlow runs entirely in your Google account and has no server of its own. It reads the names, IDs, links, types, sizes, dates, owners and folder paths of the Drive folders you list and writes them to sheets in your spreadsheet. It changes Drive items only when you confirm an operation, and only the items in the confirmation. File contents are never read or sent anywhere, and FileFlow collects no analytics.

The sidebar loads the Roboto font and Material Icons from Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`); no spreadsheet or Drive data is sent with these requests.

## Development

```bash
npm install
npm test          # static checks, runtime smoke tests and unit tests (node:test)
npm run test:ui   # renders the sidebar in headless Chromium (needs: npx playwright install chromium)
npm run check     # readable static-check report
```

Layout:

- `src/` - the add-on: `Code.gs` (server), `Sidebar.html` (sidebar with its styles), `appsscript.json`
- `test/` - unit tests (`fileflow.test.mjs`) plus the generic static and smoke tests
- `test-ui/` - browser tests for the sidebar (`ui.test.mjs`, generic; `fileflow-flows.test.mjs`, the main flows)
- `tools/` - static checker, Apps Script mock runtime, UI harness and clasp deploy helper
- `specs/` - original design notes; they describe a larger product (scheduled rules, sharing management, content processing) than this add-on implements

See [TESTING.md](TESTING.md) for the test report and [CHANGELOG.md](CHANGELOG.md) for changes.

## Contributing

Issues and pull requests are welcome on GitHub: https://github.com/Primus-Izzy/FileFlow. Please run `npm test` and `npm run test:ui` before opening a pull request.

## License

MIT. See [LICENSE](LICENSE).
