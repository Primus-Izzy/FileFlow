# Publishing FileFlow on the Google Workspace Marketplace

This guide takes FileFlow from this repository to a public listing on the
[Google Workspace Marketplace](https://workspace.google.com/marketplace). Steps 1 to 3 are done once
per Google account; the rest once per add-on. Google's reference:
[Publish an add-on](https://developers.google.com/workspace/add-ons/how-tos/publish-add-on-overview),
[Configure the Marketplace SDK](https://developers.google.com/workspace/marketplace/enable-configure-sdk),
[Create a store listing](https://developers.google.com/workspace/marketplace/create-listing).

**OAuth verification needed:** yes, sensitive-scope verification (free; Google asks for a demo video and it typically takes up to about 10 days).
Check the classification Google shows for each scope on the consent screen's Data Access page; it is authoritative.

## 1. Prepare your computer (once)

1. Install [Node.js](https://nodejs.org) 22 or later and [Git](https://git-scm.com).
2. Turn on the Apps Script API for your Google account: <https://script.google.com/home/usersettings>.
3. In this folder: `npm install`, then `npm run deploy -- login` (opens a browser to sign in).

## 2. Website and domain (once for all add-ons)

The listing needs a homepage, privacy policy, terms of service and support URL. They are already
written for FileFlow and served by GitHub Pages:

| Page | URL |
|---|---|
| Homepage | https://primus-izzy.github.io/FileFlow/ |
| Privacy policy | https://primus-izzy.github.io/FileFlow/privacy.html |
| Terms of service | https://primus-izzy.github.io/FileFlow/terms.html |
| Support | https://github.com/Primus-Izzy/FileFlow/issues |

They are published from the `Primus-Izzy.github.io` repository (Settings > Pages > Deploy from
branch `main`, folder `/`). For the OAuth consent screen, Google must see that you own the domain:
in [Google Search Console](https://search.google.com/search-console) add the URL-prefix property
`https://primus-izzy.github.io/`, choose *HTML file* verification, and put the downloaded file in `publish/site-extra/` of
the GSheet-Addons repository (the website is rebuilt from that repository each time it is published,
so a file committed straight to `Primus-Izzy.github.io` would be removed). Once the website has been
published again with the file, press Verify. One verification covers all add-ons.

## 3. Create the Apps Script project

```bash
npm run deploy -- setup
npm run deploy -- push
```

`setup` creates a standalone Apps Script project called "FileFlow" and writes `.clasp.json`
(keep it; it is ignored by git). To try the add-on before publishing: `npm run deploy -- open`, then
in the Apps Script editor **Deploy > Test deployments > Install**, open any spreadsheet and use
**Extensions > FileFlow**.
The file picker works only after step 4, which sets it up.

## 4. Google Cloud project

1. In the [Google Cloud console](https://console.cloud.google.com/projectcreate) create a project
   named `fileflow`. Note its **project number** (Dashboard).
   Publishing needs this *standard* project; the default one Apps Script creates cannot be used.
2. In the Apps Script editor: **Project Settings > Google Cloud Platform (GCP) Project > Change
   project**, paste the project number, and confirm.
3. The file picker. FileFlow asks only for the files people pick with the Google Picker, so it needs
   the Picker API and two script properties:
   - **APIs & Services > Library**: enable **Google Picker API**.
   - **APIs & Services > Credentials > Create credentials > API key**. Edit the key and, under
     **API restrictions**, choose *Restrict key* and select only **Google Picker API**. This key is
     sent to people's browsers with the picker, so it must not be able to call anything else.
   - In the Apps Script editor: **Project Settings > Script properties > Add script property**, add
     `PICKER_API_KEY` (the API key) and `PICKER_APP_ID` (the project number from step 1). Script
     properties stay in your Apps Script project and are not part of this repository.

## 5. OAuth consent screen (Google Auth Platform)

In the Cloud console open **Google Auth Platform** (formerly *OAuth consent screen*):

- **Branding**: App name `FileFlow` (50 characters max, must not contain "Google"); user support
  email; app logo `docs/assets/logo-120.png`; app homepage, privacy policy and terms links from the
  table above; authorized domain `primus-izzy.github.io`; developer contact email.
- **Audience**: User type **External**, then **Publish app** so the status is *In production* (an app
  left in *Testing* or set to *Internal* is a common rejection reason).
- **Data access**: add exactly these scopes (the same list as `src/appsscript.json`):

| Scope | What users see | Justification to paste |
|---|---|---|
| `https://www.googleapis.com/auth/spreadsheets.currentonly` | View and manage the spreadsheet you use the add-on in | Writes listings of the picked items to new sheets and reads and updates the operation columns (File ID, Target Folder, New Name, Delete Confirm, Folder Name, Parent Folder ID, Folder ID, results) in the spreadsheet where the add-on is used. It cannot access any other spreadsheet. |
| `https://www.googleapis.com/auth/script.container.ui` | Display and run third-party web content in prompts and sidebars inside Google applications | Shows the FileFlow menu, the File Manager sidebar, the Google file picker window and result messages inside Google Sheets. |
| `https://www.googleapis.com/auth/drive.file` | See, edit, create, and delete only the specific Google Drive files the add-on uses | Opens only the Drive files and folders the user picks in the Google file picker, and the folders FileFlow creates: lists them, moves, copies, renames and trashes the items the user confirms, and creates folders. FileFlow cannot see, search or change any other file in the user's Drive, and it never reads file contents. |

- **Verification**: submit the app for verification. Record a short screen video (unlisted YouTube
  link) that shows installing FileFlow, the consent screen with the scopes above, and each feature
  that uses them.
  You can configure the Marketplace listing while verification is pending, but cannot publish until
  it is approved.

## 6. Google Workspace Marketplace SDK

1. **APIs & Services > Library**: enable **Google Workspace Marketplace SDK**.
2. Create a version to publish:
   ```bash
   npm run deploy -- release "FileFlow 1.2.0"
   ```
   It prints the **Script ID** and **version number**.
3. Marketplace SDK > **App Configuration**:
   - App visibility: **Public**. This choice is permanent.
   - Installation settings: Individual + Admin install.
   - App integration: **Google Workspace add-on > Editor add-on > Sheets add-on**: enter the Script
     ID and the version number.
   - OAuth scopes: the same scopes as in step 5.
   - Developer information: name, website `https://primus-izzy.github.io/FileFlow/`, email.
4. Marketplace SDK > **Store Listing**:

| Field | Value |
|---|---|
| App name | FileFlow |
| Short description (200 characters max) | Pick Google Drive files and folders to list them in a sheet, move, copy, rename or trash the ones you mark after checking the exact list, and create folders from a list. |
| Detailed description | the `description` text in `marketplace.json` (copy below) |
| Category | Office applications |
| Application icon 128x128 | `docs/assets/icon-128.png` |
| Application icon 32x32 | `docs/assets/icon-32.png` |
| Card banner 220x140 | `docs/assets/banner-220x140.png` |
| Screenshots (1280x800) | `docs/assets/screenshot-1.png`; add real screenshots from your own spreadsheets too |
| Terms of service URL | https://primus-izzy.github.io/FileFlow/terms.html |
| Privacy policy URL | https://primus-izzy.github.io/FileFlow/privacy.html |
| Support URL | https://github.com/Primus-Izzy/FileFlow/issues |

Detailed description to paste:

```text
FileFlow turns Google Sheets into a control panel for your Google Drive files. Pick files and folders in the Google file picker, several at once, and FileFlow lists them in a new sheet: names, links, readable types, sizes, last updated dates, owners and parent folders. An optional type filter keeps only the kinds of files you want.

FileFlow only works with what you pick. It can open the files and folders you select in the picker and the folders it creates itself, and nothing else in your Drive: it cannot browse or search your Drive. Picking a folder lets FileFlow move, rename or trash it, move or copy picked files into it and create folders in it; to work with the files inside a folder, open it in the picker and select them.

The listing comes with Target Folder, New Name and Delete Confirm columns. Fill them in for the files you want to change (select rows and pick a target folder to fill in Target Folder), then move, copy, rename or move them to the trash in one run.

Before anything changes, FileFlow looks every filled-in row up in Drive and shows the exact list of items, by their names in Drive, with their destination or new name and any rows that have a problem. Only the items in that list are changed, and only after you confirm: a row filled in or changed after the confirmation is left alone. Trashing a folder is announced together with its contents, and one confirmation covers at most 200 items. The result of every row is written to the sheet, including the reason when a row fails or is left out.

Create whole folder structures from a list of names, with slashes for nested folders, in My Drive or in a folder you pick. The new folder IDs are written back to your sheet, rows that already have one are skipped so a second run creates no duplicates, and the new folders can be used as target folders right away.

FileFlow moves items to the Drive trash instead of deleting them, never clears an existing sheet and never reads file contents. It works in your Google account and has no server of its own.

Features:
- Pick files and folders in the Google file picker and list them in a new sheet
- Works only with the items you pick and the folders it creates (drive.file)
- Readable file types, sizes, dates, owners and parent folders, with an optional type filter
- Bulk move, copy, rename and move to trash from the sheet
- Pick a target folder for the selected rows instead of copying folder IDs
- The exact list of items, by their Drive names, before anything changes
- Only confirmed items change; rows edited after the confirmation are left alone
- Trashing a folder is announced with its contents; up to 200 items per confirmation
- Rows already done are skipped, so a copy is never made twice
- A result for every row, with a plain reason when a row fails or is left out
- Create nested folders from a list, in My Drive or a picked folder, with IDs written back and no duplicates on a second run
- Never clears existing sheets; trash instead of permanent deletion

How to use:
1. Open a spreadsheet and choose Extensions > FileFlow > Open File Manager.
2. On the List Files tab, click Pick files and folders, select the items in the Google file picker (Shift-click or Ctrl-click for several; open a folder to select the files inside it) and click Select. They are listed in a new sheet.
3. In the new sheet, fill in Target Folder, New Name or Delete Confirm (DELETE) for the files to change. To fill in Target Folder, select the rows and click Pick target folder on the Operations tab.
4. On the Operations tab, choose Move, Copy, Rename or Move to Trash and click Execute Operation; check the list of items and click Yes, Run It.
5. To create folders, list their names in a Folder Name column and click Create Folders on the Organize tab (select rows and click Pick parent folder to create them in another folder than My Drive).

FileFlow is free and open source: https://github.com/Primus-Izzy/FileFlow
```

5. Press **Publish**. Google reviews the listing (and the OAuth verification if needed) and emails
   you the result.

## 7. Releasing updates

```bash
npm test && npm run test:ui
npm run deploy -- release "What changed"
```

Then change the version number on the Marketplace SDK **App Configuration** page and save. Do not
create a new *deployment* for updates; editor add-ons are published by version number.
