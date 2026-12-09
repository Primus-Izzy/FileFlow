# FileFlow

Manage Google Drive files from Google Sheets: pick files and folders to list them in a sheet, then move, copy, rename or trash them in bulk after checking the exact list, and create folders from a list.

**Author:** [Isreal Oyarinde](https://github.com/Primus-Izzy) · **Repository:** https://github.com/Primus-Izzy/FileFlow · **Website:** https://primus-izzy.github.io/FileFlow/

## Features

- **List Files**: pick files and folders in the Google file picker (several at once with Shift-click or Ctrl-click, Cmd-click on a Mac, up to 500 per pick) and FileFlow lists them in a new sheet: name, ID, link, readable type (Google Sheets, PDF, Microsoft Word, Image, ...), MIME type, size, last updated, owner, folder path, parent folder ID and whether it is a folder, plus empty **Target Folder**, **New Name** and **Delete Confirm** columns for the operations. An optional type filter (for example `pdf, docx, image`) leaves out other picked items. Each listing goes to a new sheet; existing sheets are never cleared or overwritten.
- **Bulk operations** on the active sheet, using its File ID column:
  - **Move** each file or folder to the folder in its Target Folder cell. A folder moves with everything inside it.
  - **Copy** each file to its Target Folder, optionally with the name in its New Name cell. Rows already copied are not copied twice. (Drive cannot copy folders.)
  - **Rename** each file or folder to its New Name.
  - **Move to Trash** every file or folder with DELETE typed in its Delete Confirm cell. Trashed items can be restored from the Drive trash for 30 days.
- **Pick target folder**: select rows in the sheet, click the button and pick a folder; its ID goes into the Target Folder cells of those rows.
- **You see exactly what will change**: **Execute Operation** looks every filled-in row up in Drive and lists the items by their names in Drive, with their destination or new name, and the rows that have a problem. Nothing changes in Drive until you click **Yes, Run It**, and then only the items in that list: a row that is filled in, changed or moved after the confirmation is left alone. Trashing a folder is announced with its contents. One confirmation covers at most 200 items; run the operation again for the rest (rows already done are left out).
- A **FileFlow Result** column records the outcome of every processed row (for example "Moved to Archive", or the reason a row failed or was left out); other cells, including formulas, are not touched.
- **Create Folders** from a column of names, with `/` for nested folders (`Clients/Acme`). Folders are created in My Drive, or in a parent folder you pick for the selected rows (**Pick parent folder**). The folder IDs are written to a **Folder ID** column; rows that already have one are skipped, so running it again creates no duplicates. Folders FileFlow created can be used as target folders right away.
- **Menu shortcuts**: **List Files** opens the file picker; **Create Folders** creates the folders named in the active sheet (or explains the layout it needs).
- Column names can be changed in the sidebar, and are matched without regard to letter case.
- File names that look like formulas, numbers or dates are written as text, so a shared file named `=IMPORTXML(...)` cannot run in your sheet.

## What FileFlow can open

FileFlow uses Google's `drive.file` permission. In plain words:

- FileFlow can open **only the files and folders you pick** in the Google file picker, and the folders it creates itself. It never sees the rest of your Drive, and it cannot search your Drive.
- Picking a folder lets FileFlow use that folder: move, rename or trash it, move picked files into it, copy picked files into it and create folders in it. It does **not** let FileFlow see the files inside the folder. To list or change those files, open the folder in the picker and select them.
- What you pick stays available to FileFlow, so you pick each item once. You can remove FileFlow's access in your Google Account settings.
- A file or folder ID typed or pasted into the sheet works only if you picked that item, or FileFlow created it. Otherwise the row gets a clear message in the **FileFlow Result** column, for example "FileFlow can only open files and folders you pick or that it created. Use "Pick files and folders" to give it access."

## Install

**Google Workspace Marketplace:** coming soon.

### Try it from source

**(a) Without any tools**

1. Create a new Google Sheets spreadsheet.
2. Open **Extensions > Apps Script**.
3. For each file in [`src/`](src/), create a file with the same name in the Apps Script editor and paste its contents: `Code.gs` (script file), `Sidebar.html` and `Picker.html` (HTML files; enter the names without `.html`).
4. Open **Project Settings**, tick **Show "appsscript.json" manifest file in editor**, then replace the contents of `appsscript.json` with [`src/appsscript.json`](src/appsscript.json).
5. Set up the file picker (next section).
6. Save, then reload the spreadsheet. The FileFlow menu appears under **Extensions**.

**(b) With clasp**

```bash
npm install
npm run deploy -- login     # sign in to Google once
npm run deploy -- setup     # creates the Apps Script project and .clasp.json
npm run deploy -- push      # uploads src/
```

Then set up the file picker (next section), and in the Apps Script editor (`npm run deploy -- open`) choose **Deploy > Test deployments > Install** and open a spreadsheet to try it.

### Set up the file picker

The Google file picker needs an API key and the number of the Google Cloud project the script runs in. Without them, the picker window says "The file picker is not set up yet". Whoever publishes or installs the script does this once (see also [PUBLISHING.md](PUBLISHING.md)):

1. In the [Google Cloud console](https://console.cloud.google.com/), create or choose a project and enable the **Google Picker API** in it.
2. Under **APIs & Services > Credentials**, create an **API key** and restrict it to the Google Picker API.
3. Note the project's **project number** (on the project's dashboard; it is a number, not the project ID).
4. In the Apps Script editor, open **Project Settings > Google Cloud Platform (GCP) Project** and switch the script to that project (the project's OAuth consent screen must be configured).
5. Still in **Project Settings**, under **Script Properties**, add `PICKER_API_KEY` (the API key) and `PICKER_APP_ID` (the project number).

The key and number are kept in the script properties, never in the code. If the picker opens but FileFlow says it could not open what you picked, `PICKER_APP_ID` is usually not the number of the script's Cloud project.

## Usage

1. **Extensions > FileFlow > Open File Manager.**
2. **List Files** tab: optionally enter file types, click **Pick files and folders**, select the items in the picker (Shift-click or Ctrl-click to select several; open a folder to select the files inside it) and click **Select**. A new sheet named "Picked Files" opens with one row per item, and a message at the bottom right says what was listed.
3. In that sheet, fill in the green columns for the items you want to change: **Target Folder** to move or copy, **New Name** to rename (or to name a copy), **Delete Confirm** = `DELETE` to move to the trash. To fill in Target Folder, select the rows, open the **Operations** tab, choose Move Files or Copy Files and click **Pick target folder**.
4. **Operations** tab: choose Move Files, Copy Files, Rename Files or Move to Trash (change the column names if your sheet uses others) and click **Execute Operation**. Check the list of items and click **Yes, Run It**, or **Cancel**. The result of every row appears in the **FileFlow Result** column, and problems are listed in the sidebar.
5. **Organize** tab: put folder names in a **Folder Name** column (one per row, `/` for nested folders). They are created in My Drive; to create some of them in another folder, select their rows and click **Pick parent folder** (this fills a **Parent Folder ID** column). Click **Create Folders**.
6. **Extensions > FileFlow > List Files** opens the picker directly; **Create Folders** creates the folders with the default column names.

A run stops after about four and a half minutes (Apps Script allows six); FileFlow says when it stopped early, and the next run continues with the rows that are not done yet.

## Permissions

| Scope | Why |
|---|---|
| `https://www.googleapis.com/auth/spreadsheets.currentonly` | Write listings to new sheets, read the File ID, Target Folder, New Name, Delete Confirm and Folder Name columns, and write the Target Folder, Parent Folder ID, FileFlow Result and Folder ID columns, in the spreadsheet where you use the add-on only. |
| `https://www.googleapis.com/auth/script.container.ui` | Show the FileFlow menu, the File Manager sidebar, the file picker window and messages inside Google Sheets. |
| `https://www.googleapis.com/auth/drive.file` | Open the files and folders you pick in the Google file picker, and the folders FileFlow creates: list them, move, copy, rename and trash the ones you confirm, and create folders. FileFlow cannot see or change anything else in your Drive. |

## Privacy

FileFlow runs entirely in your Google account and has no server of its own. It reads the names, IDs, links, types, sizes, dates, owners and parent folders of the items you pick and writes them to sheets in your spreadsheet. It changes Drive items only when you confirm an operation, and only the items in the confirmation. File contents are never read or sent anywhere, and FileFlow collects no analytics.

The file picker window loads Google's picker from `apis.google.com`, and Google shows the picker itself. To show your Drive in it, FileFlow hands the picker a short-lived access token for your account, in that window only; the token is not stored, logged or written anywhere. The window sends FileFlow only the ID, name, type and link of each item you pick, and FileFlow reads the details from Drive again.

The sidebar loads the Roboto font and Material Icons from Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`); no spreadsheet or Drive data is sent with these requests.

## Development

```bash
npm install
npm test          # static checks, runtime smoke tests and unit tests (node:test)
npm run test:ui   # renders the sidebar and the picker window in headless Chromium (needs: npx playwright install chromium)
npm run check     # readable static-check report
```

Layout:

- `src/` - the add-on: `Code.gs` (server), `Sidebar.html` (sidebar with its styles), `Picker.html` (Google file picker window), `appsscript.json`
- `test/` - unit tests (`fileflow.test.mjs`, including a model of the `drive.file` scope on top of the mock Drive) plus the generic static and smoke tests
- `test-ui/` - browser tests (`ui.test.mjs`, generic; `fileflow-flows.test.mjs`, the main flows with a stand-in for Google's picker)
- `tools/` - static checker, Apps Script mock runtime, UI harness and clasp deploy helper
- `specs/` - original design notes; they describe a larger product (scheduled rules, sharing management, content processing) than this add-on implements

See [TESTING.md](TESTING.md) for the test report and [CHANGELOG.md](CHANGELOG.md) for changes.

## Contributing

Issues and pull requests are welcome on GitHub: https://github.com/Primus-Izzy/FileFlow. Please run `npm test` and `npm run test:ui` before opening a pull request.

## License

MIT. See [LICENSE](LICENSE).
