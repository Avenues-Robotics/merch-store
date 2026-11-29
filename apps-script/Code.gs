/**
 * Avenues Robotics Store + Hat Survey — backend (Google Apps Script)
 *
 * Paste into Extensions → Apps Script of the Google Sheet that should
 * collect orders and hat survey votes. See README.md for the full setup steps.
 * One deployment URL serves both pages: paste it into orderEndpoint (store.json)
 * and voteEndpoint (hat_survey/survey.json).
 *
 * Store orders:
 *  - Re-prices every item from the live store.json (so prices can't be edited in the browser)
 *  - Writes one row per item to the "Orders" tab
 *  - Emails the family a confirmation and (optionally) emails you a copy
 *  - Keeps "Billing" (per order) and "Size Totals" (for the vendor) tabs up to date
 *
 * Hat survey votes:
 *  - Checks each pick against the live survey.json (valid hat ids, max picks, team list)
 *  - Writes one row per picked hat to the "Votes" tab
 *  - Keeps a "Hat Results" tab with totals per hat: overall, Student vs Parent/family, and per team,
 *    plus how many people said they're Likely / Probably / Maybe / Unlikely to buy a hat
 */

const CONFIG = {
  // Full URL of store.json on your GitHub Pages site:
  CATALOG_URL: 'https://avenues-robotics.github.io/merch-store/store.json',
  // Full URL of the hat survey's survey.json:
  SURVEY_URL: 'https://avenues-robotics.github.io/merch-store/hat_survey/survey.json',
  // Where a copy of every order is sent (leave '' to skip):
  ADMIN_EMAIL: '',
  // Name on emails sent to families:
  FROM_NAME: 'Avenues Robotics',
  SEND_CONFIRMATION: true,
  ORDER_PREFIX: 'AR',
  VOTE_PREFIX: 'H',
  MAX_LINES: 60,
};

const ORDER_HEADERS = ['Timestamp', 'Order ID', 'Parent / Guardian', 'Email', 'Phone', 'Student', 'Team',
  'Item', 'Size', 'Qty', 'Unit Price', 'Line Total', 'Order Total', 'Notes', 'Status'];
const STATUS_OPTIONS = ['New', 'Billed', 'Paid', 'Delivered', 'Cancelled'];
// New columns go at the END so existing Votes rows and Hat Results formulas keep lining up.
const VOTE_HEADERS = ['Timestamp', 'Response ID', 'Name', 'Student / Parent', 'Team', 'Hat #', 'Hat', 'Color', 'Likely to Buy'];
const LIKELY_DEFAULT = ['Likely', 'Probably', 'Maybe', 'Unlikely'];
const RESULTS_TAB = 'Hat Results';

/* ------------------------------------------------------------------ */
/* Web app entry points                                                */
/* ------------------------------------------------------------------ */

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return fail_('Something went wrong. Please try again.');
  }
  // The hat survey sends "picks"; the store sends cart "items".
  return Array.isArray(body.picks) ? handleVote_(body) : handleOrder_(body);
}

function doGet() {
  return json_({ ok: true, service: 'Avenues Robotics store orders + hat survey' });
}

/* ------------------------------------------------------------------ */
/* Store orders                                                        */
/* ------------------------------------------------------------------ */

function handleOrder_(body) {
  try {
    // Spam honeypot: real people never fill this hidden field. Pretend success.
    if (body.website) return json_({ ok: true, orderId: 'X', total: 0 });

    const clientKey = String(body.clientKey || '').slice(0, 64);
    const cache = CacheService.getScriptCache();
    if (clientKey) {
      const prior = cache.get('order:' + clientKey);
      if (prior) return json_(JSON.parse(prior)); // retry of an order we already saved
    }

    const catalog = getCatalog_();
    const s = catalog.settings || {};
    if (s.preview) return fail_('Ordering hasn\'t started yet.');
    if (s.storeOpen === false) return fail_('Ordering is closed.');
    if (s.orderDeadline) {
      const d = new Date(s.orderDeadline);
      if (!isNaN(d) && Date.now() > d.getTime() + 5 * 60 * 1000) return fail_('Ordering has closed.');
    }

    const b = body.buyer || {};
    const buyer = {
      parentName: clean_(b.parentName, 100),
      email: clean_(b.email, 120).toLowerCase(),
      phone: clean_(b.phone, 30),
      studentName: clean_(b.studentName, 100),
      team: clean_(b.team, 60),
      notes: clean_(b.notes, 500),
    };
    if (!buyer.parentName || !buyer.studentName || !buyer.team) return fail_('Please fill in all required fields.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email)) return fail_('Please enter a valid email address.');
    if ((s.teams || []).length && s.teams.indexOf(buyer.team) === -1) return fail_('Please choose a team from the list.');

    const byId = {};
    (catalog.products || []).forEach(function (p) { byId[p.id] = p; });
    const maxQty = Number(s.maxQtyPerLine) || 20;
    const items = Array.isArray(body.items) ? body.items.slice(0, CONFIG.MAX_LINES) : [];
    const lines = [];
    items.forEach(function (it) {
      const p = byId[it.id];
      if (!p) throw new UserError_('An item in your cart is no longer available. Please refresh the page.');
      const sizes = (catalog.sizeSets || {})[p.sizeSet] || [];
      if (sizes.indexOf(it.size) === -1) throw new UserError_('Size "' + it.size + '" isn\'t available for ' + p.name + '.');
      const qty = Math.floor(Number(it.qty));
      if (!(qty >= 1 && qty <= maxQty)) throw new UserError_('Quantity must be between 1 and ' + maxQty + '.');
      const unit = Number(p.price) + Number((p.upcharge || {})[it.size] || 0);
      lines.push({ name: p.name, size: it.size, qty: qty, unit: unit, total: unit * qty });
    });
    if (!lines.length) return fail_('Your cart is empty.');
    const orderTotal = lines.reduce(function (a, l) { return a + l.total; }, 0);

    // Write under a lock so order numbers stay unique.
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    let orderId;
    try {
      if (clientKey) { // re-check inside the lock
        const prior2 = cache.get('order:' + clientKey);
        if (prior2) return json_(JSON.parse(prior2));
      }
      const props = PropertiesService.getScriptProperties();
      const seq = Number(props.getProperty('ORDER_SEQ') || 1000) + 1;
      props.setProperty('ORDER_SEQ', String(seq));
      orderId = CONFIG.ORDER_PREFIX + '-' + seq;

      const sheet = ordersSheet_();
      const now = new Date();
      const rows = lines.map(function (l) {
        return [now, orderId, safe_(buyer.parentName), buyer.email, safe_(buyer.phone), safe_(buyer.studentName),
          safe_(buyer.team), l.name, l.size, l.qty, l.unit, l.total, orderTotal, safe_(buyer.notes), 'New'];
      });
      sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, ORDER_HEADERS.length).setValues(rows);
      SpreadsheetApp.flush();
      const result = { ok: true, orderId: orderId, total: orderTotal };
      if (clientKey) cache.put('order:' + clientKey, JSON.stringify(result), 6 * 60 * 60);
    } finally {
      lock.releaseLock();
    }

    try { sendEmails_(orderId, buyer, lines, orderTotal, s); } catch (mailErr) { console.error('Email failed', mailErr); }
    return json_({ ok: true, orderId: orderId, total: orderTotal });

  } catch (err) {
    if (err instanceof UserError_) return fail_(err.message);
    console.error(err && err.stack || err);
    return fail_('Something went wrong saving your order. Please try again in a minute.');
  }
}

/* ------------------------------------------------------------------ */
/* Hat survey votes                                                    */
/* ------------------------------------------------------------------ */

function handleVote_(body) {
  try {
    // Spam honeypot: real people never fill this hidden field. Pretend success.
    if (body.website) return json_({ ok: true, responseId: 'X' });

    const clientKey = String(body.clientKey || '').slice(0, 64);
    const cache = CacheService.getScriptCache();
    if (clientKey) {
      const prior = cache.get('vote:' + clientKey);
      if (prior) return json_(JSON.parse(prior)); // retry of a vote we already saved
    }

    const survey = getSurvey_();
    const s = survey.settings || {};
    if (s.surveyOpen === false) return fail_('Voting is closed.');
    if (s.deadline) {
      const d = new Date(s.deadline);
      if (!isNaN(d) && Date.now() > d.getTime() + 5 * 60 * 1000) return fail_('Voting has closed.');
    }

    const name = clean_(body.name, 100);
    const role = clean_(body.role, 30);
    const team = clean_(body.team, 60);
    if (!name) return fail_('Please enter your name.');
    const roles = s.roles || ['Student', 'Parent or other family member'];
    if (roles.indexOf(role) === -1) return fail_('Please choose Student or Parent/family member.');
    const teams = (s.teams || []).map(function (t) { return typeof t === 'string' ? t : t.name; });
    if (teams.length && teams.indexOf(team) === -1) return fail_('Please choose a team from the list.');
    // Blank is allowed so pages loaded before this question was added can still submit.
    const likely = clean_(body.likely, 30);
    if (likely && (s.likelyChoices || LIKELY_DEFAULT).indexOf(likely) === -1) return fail_('Please choose how likely you are to buy a hat.');

    const byId = {};
    (survey.hats || []).forEach(function (h) { byId[h.id] = h; });
    const max = Number(s.maxPicks) || 5;
    const seen = {};
    const picks = [];
    (Array.isArray(body.picks) ? body.picks : []).forEach(function (raw) {
      const id = Number(raw);
      if (!byId[id] || seen[id]) return;
      seen[id] = true;
      picks.push(byId[id]);
    });
    if (!picks.length) return fail_('Please pick at least one hat.');
    if (picks.length > max) return fail_('Please pick no more than ' + max + ' hats.');

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    let responseId;
    try {
      if (clientKey) { // re-check inside the lock
        const prior2 = cache.get('vote:' + clientKey);
        if (prior2) return json_(JSON.parse(prior2));
      }
      const props = PropertiesService.getScriptProperties();
      const seq = Number(props.getProperty('RESPONSE_SEQ') || 1000) + 1;
      props.setProperty('RESPONSE_SEQ', String(seq));
      responseId = CONFIG.VOTE_PREFIX + '-' + seq;

      const sheet = votesSheet_();
      const now = new Date();
      const rows = picks.map(function (h) {
        return [now, responseId, safe_(name), role, team, h.id, h.name, h.color || '', likely];
      });
      sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, VOTE_HEADERS.length).setValues(rows);
      SpreadsheetApp.flush();
      const result = { ok: true, responseId: responseId };
      if (clientKey) cache.put('vote:' + clientKey, JSON.stringify(result), 6 * 60 * 60);
    } finally {
      lock.releaseLock();
    }
    return json_({ ok: true, responseId: responseId });

  } catch (err) {
    console.error(err && err.stack || err);
    return fail_('Something went wrong saving your vote. Please try again in a minute.');
  }
}

/* ------------------------------------------------------------------ */
/* One-time setup + menu                                               */
/* ------------------------------------------------------------------ */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Store + Survey')
    .addItem('Set up / repair all tabs', 'setup')
    .addItem('Rebuild Size Totals from store.json', 'buildSizeTotals')
    .addItem('Rebuild Hat Results from survey.json', 'buildHatResults')
    .addItem('Send a test order email to me', 'testEmail')
    .addToUi();
}

/** Run once after pasting the script. Safe to run again. */
function setup() {
  ordersSheet_();
  buildBilling_();
  buildSizeTotals();
  votesSheet_();
  buildHatResults();
}

function ordersSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('Orders');
  if (!sh) {
    sh = ss.getSheets().length === 1 && ss.getSheets()[0].getLastRow() === 0 ? ss.getSheets()[0].setName('Orders') : ss.insertSheet('Orders', 0);
  }
  if (sh.getRange(1, 1).getValue() !== ORDER_HEADERS[0]) {
    sh.getRange(1, 1, 1, ORDER_HEADERS.length).setValues([ORDER_HEADERS]).setFontWeight('bold').setBackground('#111').setFontColor('#fff');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('yyyy-mm-dd h:mm am/pm');
    sh.getRange('K:M').setNumberFormat('$#,##0.00');
    sh.getRange('O2:O').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUS_OPTIONS, true).build());
    sh.autoResizeColumns(1, ORDER_HEADERS.length);
  }
  return sh;
}

/** One row per order: who to bill and how much. */
function buildBilling_() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName('Billing') || ss.insertSheet('Billing');
  sh.clear();
  sh.getRange('A1').setFormula(
    '=IFERROR(QUERY(Orders!A:O,"select B, min(A), C, D, E, F, G, sum(J), sum(L) ' +
    'where B is not null and O <> \'Cancelled\' group by B, C, D, E, F, G order by min(A) ' +
    'label B \'Order ID\', min(A) \'Placed\', C \'Parent / Guardian\', D \'Email\', E \'Phone\', F \'Student\', G \'Team\', sum(J) \'Items\', sum(L) \'Amount Due\'",1),"No orders yet")');
  sh.getRange('B:B').setNumberFormat('yyyy-mm-dd');
  sh.getRange('I:I').setNumberFormat('$#,##0.00');
  sh.getRange('1:1').setFontWeight('bold');
  sh.setFrozenRows(1);
}

/** Grid of item × size quantities, in the same size order as the store. Re-run if you add items or sizes. */
function buildSizeTotals() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName('Size Totals') || ss.insertSheet('Size Totals');
  sh.clear();
  const cat = getCatalog_(true);
  const allSizes = [];
  Object.keys(cat.sizeSets || {}).forEach(function (k) {
    cat.sizeSets[k].forEach(function (sz) { if (allSizes.indexOf(sz) === -1) allSizes.push(sz); });
  });
  const header = ['Item'].concat(allSizes, ['Total']);
  sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#111').setFontColor('#fff');
  const products = cat.products || [];
  const lastSizeCol = colLetter_(allSizes.length + 1);
  products.forEach(function (p, i) {
    const r = i + 2;
    const row = [p.name];
    allSizes.forEach(function (sz, j) {
      const col = colLetter_(j + 2);
      row.push('=SUMIFS(Orders!$J:$J,Orders!$H:$H,$A' + r + ',Orders!$I:$I,' + col + '$1,Orders!$O:$O,"<>Cancelled")');
    });
    row.push('=SUM(B' + r + ':' + lastSizeCol + r + ')');
    sh.getRange(r, 1, 1, row.length).setValues([row]);
  });
  const tr = products.length + 2;
  const totals = ['Total'];
  for (let c = 2; c <= header.length; c++) totals.push('=SUM(' + colLetter_(c) + '2:' + colLetter_(c) + (tr - 1) + ')');
  sh.getRange(tr, 1, 1, totals.length).setValues([totals]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);
  sh.autoResizeColumns(1, header.length);
}

function testEmail() {
  const me = Session.getActiveUser().getEmail() || CONFIG.ADMIN_EMAIL;
  sendEmails_('AR-TEST', { parentName: 'Test Parent', email: me, phone: '', studentName: 'Test Student', team: 'Ruckus (14712)', notes: '' },
    [{ name: 'Ruckus T-shirt', size: 'Adult M', qty: 2, unit: 20, total: 40 }], 40, getCatalog_().settings || {});
  SpreadsheetApp.getUi().alert('Test email sent to ' + me);
}

function votesSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('Votes');
  if (!sh) {
    sh = ss.insertSheet('Votes');
    sh.getRange(1, 1, 1, VOTE_HEADERS.length).setValues([VOTE_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('yyyy-mm-dd h:mm am/pm');
    sh.setColumnWidth(7, 280);
  }
  // Older Votes tabs were made before later columns existed: add any missing headers (never moves data).
  const top = sh.getRange(1, 1, 1, VOTE_HEADERS.length).getValues()[0];
  VOTE_HEADERS.forEach(function (hdr, i) {
    if (top[i] === '') sh.getRange(1, i + 1).setValue(hdr).setFontWeight('bold');
  });
  return sh;
}

/** Per-hat vote totals plus a ranked list. Re-run if you add or rename hats in survey.json. */
function buildHatResults() {
  const survey = getSurvey_(true);
  const s = survey.settings || {};
  const roles = s.roles || ['Student', 'Parent or other family member'];
  const teams = (s.teams || []).map(function (t) { return typeof t === 'string' ? t : t.name; });
  const hats = survey.hats || [];

  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(RESULTS_TAB) || ss.insertSheet(RESULTS_TAB);
  sh.clear();

  // Summary line
  sh.getRange('A1').setValue('People who voted:').setFontWeight('bold');
  sh.getRange('B1').setFormula('=COUNTUNIQUE(Votes!B2:B)');
  sh.getRange('C1').setValue('Ranked by total votes in columns ' + colLetter_(5 + roles.length + teams.length) + '–' + colLetter_(7 + roles.length + teams.length) + ' →').setFontColor('#888888');

  // Per-hat table (row 3 = headers)
  const headers = ['Hat #', 'Hat', 'Total'].concat(roles, teams);
  sh.getRange(3, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  const rows = hats.map(function (h, i) {
    const r = 4 + i;
    const row = [h.id, h.name + (h.color ? ' — ' + h.color : ''), '=COUNTIF(Votes!F:F,A' + r + ')'];
    roles.forEach(function (role) { row.push('=COUNTIFS(Votes!F:F,$A' + r + ',Votes!D:D,"' + role + '")'); });
    teams.forEach(function (team) { row.push('=COUNTIFS(Votes!F:F,$A' + r + ',Votes!E:E,"' + team.replace(/"/g, '""') + '")'); });
    return row;
  });
  if (rows.length) sh.getRange(4, 1, rows.length, headers.length).setValues(rows);

  // Ranked view to the right
  const rc = headers.length + 2; // leave one blank column
  sh.getRange(3, rc, 1, 3).setValues([['Rank', 'Hat', 'Votes']]).setFontWeight('bold');
  if (rows.length) {
    const last = 3 + rows.length;
    sh.getRange(4, rc).setFormula('=SEQUENCE(' + rows.length + ')');
    sh.getRange(4, rc + 1).setFormula('=SORT(B4:C' + last + ',2,FALSE,1,TRUE)');
  }

  // How likely people are to buy, counted once per person (Votes has one row per hat picked)
  const lc = rc + 4;
  const likelyChoices = s.likelyChoices || LIKELY_DEFAULT;
  sh.getRange(3, lc, 1, 2).setValues([['Likely to buy a hat?', 'People']]).setFontWeight('bold');
  const lrows = likelyChoices.map(function (c) {
    return [c, '=COUNTUNIQUEIFS(Votes!B2:B,Votes!I2:I,"' + c.replace(/"/g, '""') + '")'];
  });
  const lend = 4 + lrows.length;
  lrows.push(['Not answered', '=B1-SUM(' + colLetter_(lc + 1) + '4:' + colLetter_(lc + 1) + (lend - 1) + ')']);
  sh.getRange(4, lc, lrows.length, 2).setValues(lrows);
  sh.getRange(lend, lc, 1, 2).setFontColor('#888888');
  sh.setColumnWidth(lc, 160);

  sh.setFrozenRows(3);
  sh.setColumnWidth(2, 340);
  sh.setColumnWidth(rc + 1, 340);
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function getCatalog_(skipCache) {
  const cache = CacheService.getScriptCache();
  if (!skipCache) {
    const hit = cache.get('catalog');
    if (hit) return JSON.parse(hit);
  }
  const res = UrlFetchApp.fetch(CONFIG.CATALOG_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Could not load store.json (' + res.getResponseCode() + ') from ' + CONFIG.CATALOG_URL);
  const text = res.getContentText();
  const data = JSON.parse(text);
  if (text.length < 90000) cache.put('catalog', text, 300); // 5 minutes
  return data;
}

function getSurvey_(fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    const hit = cache.get('survey');
    if (hit) return JSON.parse(hit);
  }
  const res = UrlFetchApp.fetch(CONFIG.SURVEY_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Could not load survey.json (' + res.getResponseCode() + ')');
  const text = res.getContentText();
  const data = JSON.parse(text);
  try { cache.put('survey', text, 300); } catch (e) { /* too big to cache; fine */ }
  return data;
}

function sendEmails_(orderId, buyer, lines, total, settings) {
  const fmt = function (n) { return '$' + Number(n).toFixed(2); };
  const rows = lines.map(function (l) {
    return '<tr><td style="padding:4px 12px 4px 0">' + l.qty + ' × ' + h_(l.name) + ' (' + h_(l.size) + ')</td>' +
      '<td style="padding:4px 0;text-align:right">' + fmt(l.total) + '</td></tr>';
  }).join('');
  const html =
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#111;max-width:520px">' +
    '<p>Hi ' + h_(buyer.parentName) + ',</p>' +
    '<p>Thanks for your Avenues Robotics merch order for <b>' + h_(buyer.studentName) + '</b> (' + h_(buyer.team) + ').</p>' +
    '<p style="font-size:18px"><b>Order ' + h_(orderId) + '</b></p>' +
    '<table style="border-collapse:collapse;width:100%">' + rows +
    '<tr><td style="padding:8px 12px 0 0;border-top:1px solid #ccc"><b>Total to be billed</b></td>' +
    '<td style="padding:8px 0 0;border-top:1px solid #ccc;text-align:right"><b>' + fmt(total) + '</b></td></tr></table>' +
    '<p>' + h_(settings.billingNote || 'No payment is collected now. We\'ll send you a bill after orders close.') + '</p>' +
    (buyer.notes ? '<p><i>Your note:</i> ' + h_(buyer.notes) + '</p>' : '') +
    '<p>If anything looks wrong, just reply to this email.</p>' +
    '<p>Go Avenues Robotics!</p></div>';
  const replyTo = CONFIG.ADMIN_EMAIL || settings.contactEmail || '';

  if (CONFIG.SEND_CONFIRMATION) {
    const msg = { to: buyer.email, subject: 'Your Avenues Robotics order ' + orderId, htmlBody: html, name: CONFIG.FROM_NAME };
    if (replyTo) msg.replyTo = replyTo;
    MailApp.sendEmail(msg);
  }
  if (CONFIG.ADMIN_EMAIL) {
    MailApp.sendEmail({
      to: CONFIG.ADMIN_EMAIL, replyTo: buyer.email, name: 'Team Store',
      subject: 'New order ' + orderId + ' · ' + buyer.studentName + ' · ' + fmt(total),
      htmlBody: '<p>' + h_(buyer.parentName) + ' &lt;' + h_(buyer.email) + '&gt; ' + h_(buyer.phone) + '</p>' + html,
    });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(msg) { return json_({ ok: false, error: msg }); }
function UserError_(msg) { this.message = msg; }
function clean_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max); }
/** Stop text starting with = + - @ from being treated as a spreadsheet formula. */
function safe_(v) { return /^[=+\-@]/.test(v) ? "'" + v : v; }
function h_(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function colLetter_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
