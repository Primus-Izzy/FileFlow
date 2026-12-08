// Browser test of FileFlow's main flows in a 300 px sidebar: browse to a folder, list it, run an
// operation through its confirmation (and see that rows marked after the confirmation are left
// alone), cancel a trash of a folder, and create folders. google.script.run is wired to the real
// server code (tools/gas-mock).
//
// Requires Playwright with Chromium: npx playwright install chromium
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createAddonRuntime } from '../tools/gas-mock/index.mjs';
import { loadPlaywright, bridgeScript } from '../tools/ui-harness.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const pw = loadPlaywright();
const XSS_NAME = 'Projects <img src=x onerror="window.__xss=1">';

async function openSidebar(browser, rt, height = 900) {
  rt.call('showSidebar');
  const page = await browser.newPage({ viewport: { width: 300, height } });
  const errors = [];
  page.on('pageerror', e => errors.push(`page error: ${e.message}`));
  page.on('console', m => m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text()) && errors.push(`console.error: ${m.text()}`));
  page.on('dialog', dialog => {
    errors.push(`unexpected browser dialog: ${dialog.message()}`);
    dialog.dismiss();
  });
  // Nothing leaves the machine: the Google Fonts stylesheets are not loaded (icons are then hidden).
  await page.route('**/*', route => (/^(data|blob|about):/.test(route.request().url()) ? route.continue() : route.abort()));
  await page.exposeBinding('__gasCall', async (_source, name, argsJson) => {
    try {
      const value = rt.callFromClient(name, ...JSON.parse(argsJson));
      for (const p of rt.state.clientProblems.splice(0)) errors.push(`unsendable: ${p.problems.join('; ')}`);
      return JSON.stringify({ ok: true, value: value === undefined ? null : value });
    } catch (e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  });
  await page.exposeBinding('__gasHost', async () => {});
  const bridge = `<script>${bridgeScript(rt.functionNames().filter(n => !n.endsWith('_')))}</script>`;
  await page.setContent(rt.lastUi().html.replace(/<head[^>]*>/i, m => m + bridge), { waitUntil: 'load' });
  return { page, errors };
}

function runtime() {
  const rt = createAddonRuntime(SRC, { spreadsheet: { name: 'Drive admin', sheets: { Notes: [['My notes']] } } });
  rt.open('FULL');
  const ids = JSON.parse(rt.eval(`(function () {
    var projects = DriveApp.createFolder(${JSON.stringify(XSS_NAME)});
    var old = projects.createFolder('Old drafts');
    var archive = DriveApp.createFolder('Archive');
    var quote = projects.createFile('Quote.pdf', 'pdf', 'application/pdf');
    var terms = projects.createFile('Terms.pdf', 'pdf', 'application/pdf');
    old.createFile('Draft 1.txt', 'draft', 'text/plain');
    return JSON.stringify({ projects: projects.getId(), old: old.getId(), archive: archive.getId(), quote: quote.getId(), terms: terms.getId() });
  })()`));
  return { rt, ids };
}

const parentName = (rt, id) => rt.eval(`DriveApp.getFileById('${id}').getParents().next().getName()`);
const setCell = (rt, sheet, row, col, value) => rt.eval(`SpreadsheetApp.getActive().getSheetByName(${JSON.stringify(sheet)}).getRange(${row}, ${col}).setValue(${JSON.stringify(value)})`);
const rowOf = (rt, sheet, name) => rt.values(sheet).findIndex(r => r[0] === name) + 1;
const fullyInView = (page, selector) => page.$eval(selector, el => {
  const box = el.getBoundingClientRect();
  return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
});

test('browse, list, move after an exact confirmation, and cancel a trash of a folder', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const { rt, ids } = runtime();
  const browser = await pw.chromium.launch();
  try {
    // A short sidebar, so that the confirmation and the results start below the visible part.
    const { page, errors } = await openSidebar(browser, rt, 600);
    const text = selector => page.textContent(selector);

    // The folder browser shows folder names as text and fills in the chosen folder.
    await page.click('#list-tab button:has-text("Browse")');
    await page.waitForSelector('.folder-row');
    assert.deepEqual(await page.locator('.folder-row').allTextContents(), ['Archive', XSS_NAME]);
    await page.click(`.folder-row:has-text("Projects")`);
    await page.waitForFunction(() => document.getElementById('browser-title').textContent.startsWith('Projects'));
    await page.click('button:has-text("Use This Folder")');
    assert.equal(await page.inputValue('#folder-id'), ids.projects);
    assert.equal(await page.evaluate(() => window.__xss), undefined, 'no script ran');

    // List Files writes a new sheet and makes it active.
    await page.click('#list-btn');
    await page.waitForSelector('#status-message .success');
    assert.match(await text('#status-message'), /Listed 3 files and 1 folder from "Projects <img/);
    const sheet = rt.spreadsheet.getActiveSheet().getName();
    assert.match(sheet, /^Files - Projects/);
    assert.deepEqual(rt.values('Notes'), [['My notes']]);

    // Move one file: the confirmation lists it by its Drive name and nothing moves before Yes.
    setCell(rt, sheet, rowOf(rt, sheet, 'Quote.pdf'), 12, ids.archive);
    await page.click('.tab[data-tab="operations"]');
    await page.click('.operation-card[data-operation="move"]');
    await page.click('#execute-btn');
    await page.waitForSelector('#operation-confirm:not(.hidden)');
    assert.match(await text('#operation-confirm-text'), /^Move 1 item listed in "Files - Projects/);
    assert.deepEqual(await page.locator('#operation-confirm-items li').allTextContents(), [`Row ${rowOf(rt, sheet, 'Quote.pdf')}: "Quote.pdf" to Archive`]);
    assert.equal(await fullyInView(page, '#operation-confirm'), true, 'the whole confirmation is scrolled into view');
    assert.equal(parentName(rt, ids.quote), XSS_NAME);
    // A collaborator fills in another row while the confirmation is open: it is not part of the run.
    setCell(rt, sheet, rowOf(rt, sheet, 'Terms.pdf'), 12, ids.archive);
    await page.click('#confirm-run-btn');
    await page.waitForSelector('#operation-results .success');
    assert.equal(await text('#operation-results'), 'Moved 1 item.');
    assert.equal(await fullyInView(page, '#operation-results'), true, 'the result is scrolled into view');
    assert.equal(parentName(rt, ids.quote), 'Archive');
    assert.equal(parentName(rt, ids.terms), XSS_NAME);

    // Changing a setting after the preview withdraws the confirmation.
    await page.click('#execute-btn');
    await page.waitForSelector('#operation-confirm:not(.hidden)');
    await page.fill('#target-folder-column', 'Destination');
    assert.equal(await page.isVisible('#operation-confirm'), false);

    // Trash with nothing marked, and rename with a wrong column, get clear messages.
    await page.click('.operation-card[data-operation="trash"]');
    await page.click('#execute-btn');
    await page.waitForSelector('#status-message .error');
    assert.match(await text('#status-message'), /No rows are marked for deletion\. Type DELETE in the Delete Confirm column/);
    assert.equal(await fullyInView(page, '#status-message'), true, 'the error is scrolled into view');
    await page.click('.operation-card[data-operation="rename"]');
    await page.fill('#new-name-column', 'Renamed To');
    await page.click('#execute-btn');
    await page.waitForFunction(() => /no "Renamed To" column/.test(document.getElementById('status-message').textContent));

    // Trashing a folder says that its contents go too; Cancel changes nothing.
    setCell(rt, sheet, rowOf(rt, sheet, 'Old drafts'), 14, 'DELETE');
    await page.click('.operation-card[data-operation="trash"]');
    await page.click('#execute-btn');
    await page.waitForSelector('#operation-confirm:not(.hidden)');
    assert.match(await text('#operation-confirm-text'), /1 of them is a folder: everything inside it goes to the trash too\./);
    assert.deepEqual(await page.locator('#operation-confirm-items li').allTextContents(), [`Row ${rowOf(rt, sheet, 'Old drafts')}: folder "Old drafts" and everything inside it`]);
    await page.click('#operation-confirm button:has-text("Cancel")');
    assert.equal(await page.isVisible('#operation-confirm'), false);
    assert.equal(rt.eval(`DriveApp.getFolderById('${ids.old}').isTrashed()`), false);

    // The sidebar fits 300 px.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Create Folders from the Organize tab with a parent chosen in the browser', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const { rt, ids } = runtime();
  rt.setValues('Plan', [['Folder Name', 'Notes'], ['Team/Design', 'a'], ['Team/Sales', 'b']]);
  rt.select('Plan!A1');
  const browser = await pw.chromium.launch();
  try {
    const { page, errors } = await openSidebar(browser, rt);
    await page.click('.tab[data-tab="organize"]');
    await page.click('#organize-tab button:has-text("Browse")');
    await page.click('.folder-row:has-text("Archive")');
    await page.waitForFunction(() => document.getElementById('browser-title').textContent === 'Archive');
    await page.click('button:has-text("Use This Folder")');
    assert.equal(await page.inputValue('#default-parent'), ids.archive);
    await page.click('#create-btn');
    await page.waitForSelector('#organize-results .success');
    assert.equal(await page.textContent('#organize-results'), 'Created 3 folders; 1 folder already existed and was reused. Folder IDs are in the "Folder ID" column.');
    const tree = rt.eval(`(function walk(f, d) { var out = [d + f.getName()]; var it = f.getFolders(); while (it.hasNext()) out = out.concat(walk(it.next(), d + '-')); return out; })(DriveApp.getFolderById('${ids.archive}'), '').join('|')`);
    assert.equal(tree, 'Archive|-Team|--Design|--Sales');
    assert.deepEqual(rt.values('Plan').map(r => r.length), [3, 3, 3]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
