/**
 * SLPC 2027 Venue Date Requests
 * Google Apps Script web app. Deploy as: Execute as "Me", Access "Anyone".
 *
 * Privacy rules this file enforces:
 *  - Only the Date and Status columns of "2027 Calendar" are ever read for the
 *    public, plus the header row to find Status. Venue, Region, Notes and the
 *    rest are never read, so they cannot reach the browser.
 *  - Private party requests append to "Requests", and mark Open dates as
 *    Requested on "2027 Calendar" with the person's name and details. The
 *    public page shows Requested as Open until you change it to Held or
 *    Confirmed.
 *  - Venue submissions append to the "Requests" tab, and mark requested dates that
 *    are Open as Held on "2027 Calendar", filling in Time of Day, Venue,
 *    Region, Notes and Start Time from the form. Confirmed and Blocked dates
 *    are never touched. A daily cap stops one visitor from holding the year.
 *  - Every Confirmed date gets an event on the availability calendar, titled
 *    with the venue and city, 3 hours from its Start Time (all day if there is
 *    no time). The event follows the sheet and is deleted if the date stops
 *    being Confirmed. Moving the event in Google Calendar updates the sheet:
 *    a new time rewrites Start Time, and a new day moves the booking there
 *    if that day is Open (otherwise the event goes back).
 */

var CONFIG = {
  SPREADSHEET_ID: '1IjS0Q3LZquHFwZlL509BwkoVcBA6zALLu-Cg8ZSKWTs',
  CALENDAR_TAB: '2027 Calendar',
  REQUESTS_TAB: 'Requests',
  NOTIFY_TO: 'aaron@secondlinepleasure.club',
  // Emails are sent as this address. It must be listed under Gmail Settings >
  // Accounts > Send mail as, for the account that deploys the script.
  SEND_AS: 'aaron@secondlinepleasure.club',
  SENDER_NAME: 'SLPC Date Requests',
  YEAR: 2027,
  FIRST_ROW: 2,
  LAST_ROW: 366,
  CACHE_SECONDS: 45,          // calendar refreshes within a minute of a sheet edit
  MAX_SUBMITS_PER_HOUR: 30,   // protects the daily mail quota from abuse
  MAX_DATES_PER_REQUEST: 15,
  MAX_AUTO_HOLDS_PER_DAY: 40, // past this, requests still save but dates stay Open
  // Any event on this calendar blocks its day(s). Deleting the event reopens them.
  // Found by ID, so renaming the calendar does not break anything.
  AVAILABILITY_CAL_ID: 'c_b16d77170420f284bb25013770a569d1b98bdea8f10ee02fbd1907e12c8d2b78@group.calendar.google.com',
  SYNC_TAG: '[Availability cal]',
  EVENT_HOURS: 3,     // length of a confirmed event
  EVENT_TAG: 'slpc'   // marks events this script made, so the sync never blocks on them
};

var REQUEST_HEADERS = [
  'Submitted At', 'Venue', 'Contact Name', 'Email', 'Phone', 'City',
  'Requested Dates', 'Start Times', 'Event Type', 'Headcount', 'Has Music',
  'Notes', 'Status',
  // Added later. Kept at the end so rows already in the tab stay lined up.
  'Request Type', 'Company', 'Location'
];

// Columns of 2027 Calendar the script uses, found by header name so columns can
// be added or moved. Every row the code handles is in this order:
// 0 Status, 1 Time of Day, 2 Venue, 3 Region, 4 Notes, 5 Start Time.
var SHEET_COLS = ['Status', 'Time of Day', 'Venue', 'Region', 'Notes', 'Start Time'];
var VALID_STATUS = { Open: 1, Blocked: 1, Held: 1, Confirmed: 1 };
var WAS_REQUESTED = ' (was Requested)'; // so a date the sync blocked goes back to Requested
var REQUESTABLE = { Open: 1, Held: 1 };
// Start times a venue can pick for each date: 10:00 AM to 8:00 PM in half hours, or Flexible.
var START_TIMES = (function () {
  var out = [];
  for (var m = 10 * 60; m <= 20 * 60; m += 30) {
    var h = Math.floor(m / 60), mm = m % 60;
    out.push(((h + 11) % 12 + 1) + ':' + (mm ? '30' : '00') + ' ' + (h < 12 ? 'AM' : 'PM'));
  }
  out.push('Flexible');
  return out;
})();
var EVENT_OPTIONS = ['Crawfish boil', 'Crab party', 'Block party', 'Not sure yet'];
var MUSIC_OPTIONS = ['Yes', 'No', 'Could book some', 'Not sure yet'];

/* ───────────── Web app entry ───────────── */

function doGet(e) {
  // Data endpoint used by secondlinepleasure.club/book-a-boil.html.
  if (e && e.parameter && e.parameter.action === 'calendar') {
    try {
      return json_({ ok: true, days: getCalendar() });
    } catch (err) {
      console.error('Calendar read failed: ' + err);
      return json_({ ok: false, error: 'The calendar did not load.' });
    }
  }
  // The script URL on its own still shows the full page.
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Request a 2027 Date | Second Line Pleasure Club')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// Submissions from secondlinepleasure.club/book-a-boil.html. The page sends JSON as
// text/plain with no cookies, so visitors signed in to several Google accounts
// never hit Google's account picker or its "unable to open the file" error.
function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (raw.length > 20000) return json_({ ok: false, error: 'That request is too long.' });
    var body = JSON.parse(raw);
    if (body && body.action === 'submit') return json_(submitRequest(body.form));
    return json_({ ok: false, error: 'Unknown request.' });
  } catch (err) {
    console.error('Submit failed: ' + err);
    return json_({ ok: false, error: 'That did not go through. Try again, or email ' + CONFIG.NOTIFY_TO + '.' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ───────────── Public read: date + status only ───────────── */

/**
 * Returns [{d: 'YYYY-MM-DD', s: 'Open'|'Blocked'|'Held'|'Confirmed'}, ...].
 * Nothing else leaves this function.
 */
function getCalendar() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('cal');
  if (hit) return JSON.parse(hit);
  var out = readCalendar_();
  cache.put('cal', JSON.stringify(out), CONFIG.CACHE_SECONDS);
  return out;
}

function readCalendar_() {
  var sh = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.CALENDAR_TAB);
  if (!sh) throw new Error('Calendar tab not found');
  var n = CONFIG.LAST_ROW - CONFIG.FIRST_ROW + 1;
  // Column A only, then the Status column only. Nothing else is read.
  var dates = sh.getRange(CONFIG.FIRST_ROW, 1, n, 1).getValues();
  var stats = sh.getRange(CONFIG.FIRST_ROW, headerCol_(sh, 'Status'), n, 1).getDisplayValues();
  var tz = Session.getScriptTimeZone();
  var out = [];
  for (var i = 0; i < n; i++) {
    var iso = toIso_(dates[i][0], i, tz);
    if (!iso) continue;
    var s = String(stats[i][0] || '').trim();
    s = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    if (s === 'Requested') s = 'Open'; // a party asked. Private to the sheet until approved.
    if (!VALID_STATUS[s]) s = 'Blocked'; // blank or unknown: treat as not available
    out.push({ d: iso, s: s });
  }
  return out;
}

function toIso_(v, i, tz) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  if (v) {
    var p = new Date(String(v));
    if (!isNaN(p)) return Utilities.formatDate(p, tz, 'yyyy-MM-dd');
  }
  // Fallback: row 2 is Jan 1, row 366 is Dec 31.
  var d = new Date(CONFIG.YEAR, 0, 1 + i);
  return d.getFullYear() === CONFIG.YEAR ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : null;
}

/* ───────────── Submission: append to Requests only ───────────── */

function submitRequest(form) {
  form = form || {};

  // Honeypot. Bots fill hidden fields. Pretend success, store nothing.
  if (clean_(form.website, 200)) return { ok: true, dates: [] };

  var f = {
    venue: clean_(form.venue, 200),
    contact: clean_(form.contact, 200),
    email: clean_(form.email, 200),
    phone: clean_(form.phone, 50),
    city: clean_(form.city, 120),
    eventType: pick_(form.eventType, EVENT_OPTIONS),
    headcount: clean_(form.headcount, 50),
    music: pick_(form.music, MUSIC_OPTIONS),
    notes: clean_(form.notes, 3000)
  };
  // Anything other than 'party' is a venue. For a party, f.venue holds the
  // occasion, such as "Graduation party".
  f.party = form.kind === 'party';
  f.company = f.party ? clean_(form.company, 200) : '';
  f.location = f.party ? clean_(form.location, 200) : '';

  var missing = [];
  if (!f.venue) missing.push(f.party ? 'The occasion' : 'Venue name');
  if (!f.contact) missing.push(f.party ? 'Your name' : 'Your name and role');
  if (!f.email) missing.push('Email');
  if (!f.city) missing.push('City');
  if (missing.length) return { ok: false, error: 'Please fill in: ' + missing.join(', ') + '.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email)) {
    return { ok: false, error: 'That email address does not look right.' };
  }

  // Dates: must be real 2027 dates that are currently Open or Held.
  var asked = Array.isArray(form.dates) ? form.dates : [];
  var seen = {};
  var wanted = [];
  asked.forEach(function (d) {
    d = String(d);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !seen[d]) { seen[d] = 1; wanted.push(d); }
  });
  if (!wanted.length) return { ok: false, error: 'Pick at least one date.' };
  if (wanted.length > CONFIG.MAX_DATES_PER_REQUEST) {
    return { ok: false, error: 'Please pick ' + CONFIG.MAX_DATES_PER_REQUEST + ' dates or fewer.' };
  }
  var statusByDate = {};
  readCalendar_().forEach(function (r) { statusByDate[r.d] = r.s; });
  var gone = wanted.filter(function (d) { return !REQUESTABLE[statusByDate[d]]; });
  if (gone.length) {
    return {
      ok: false,
      error: 'These dates were just taken: ' + gone.map(pretty_).join(', ') + '. Remove them and send again.',
      gone: gone
    };
  }
  wanted.sort();

  // One start time per date.
  var rawTimes = (form.times && typeof form.times === 'object') ? form.times : {};
  var times = {};
  var noTime = [];
  wanted.forEach(function (d) {
    times[d] = pick_(rawTimes[d], START_TIMES);
    if (!times[d]) noTime.push(pretty_(d));
  });
  if (noTime.length) return { ok: false, error: 'Pick a start time for ' + noTime.join(', ') + '.' };
  f.times = times;

  // Rate limit across all visitors.
  var cache = CacheService.getScriptCache();
  var hourKey = 'n' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
  var count = Number(cache.get(hourKey) || 0);
  if (count >= CONFIG.MAX_SUBMITS_PER_HOUR) {
    return { ok: false, error: 'We are getting a lot of requests right now. Please email ' + CONFIG.NOTIFY_TO + ' directly.' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = requestsSheet_();
    var prettyDates = wanted.map(function (d) { return pretty_(d); }).join(', ');
    var startTimes = wanted.map(function (d) { return pretty_(d) + ': ' + times[d]; }).join('; ');
    sh.appendRow([
      new Date(), f.venue, f.contact, f.email, f.phone, f.city, prettyDates,
      startTimes, f.eventType, f.headcount, f.music, f.notes, 'New',
      f.party ? 'Private party' : 'Venue', f.company, f.location
    ].map(safeCell_));
    cache.put(hourKey, String(count + 1), 3600);
    try {
      f.held = holdDates_(f, wanted, times);
    } catch (err) {
      // The request is already saved. A party date is not promised as held, so
      // carry on and let the email say the sheet was not marked.
      if (!f.party) throw err;
      console.error('Could not mark Requested: ' + err);
    }
    cache.remove('cal'); // show the new holds on the page right away
  } finally {
    lock.releaseLock();
  }

  try {
    sendNotice_(f, wanted);
  } catch (err) {
    // The row is saved. A mail failure should not lose the request or scare the venue.
    console.error('Mail failed: ' + err);
  }

  // Copy to the venue. Limited to one per address per hour, so the form
  // cannot be used to flood someone else's inbox from our account.
  var confirmed = false;
  var mailKey = 'c' + Utilities.base64EncodeWebSafe(f.email.toLowerCase()).slice(0, 200);
  if (!cache.get(mailKey)) {
    try {
      sendConfirmation_(f, wanted);
      cache.put(mailKey, '1', 3600);
      confirmed = true;
    } catch (err) {
      console.error('Confirmation mail failed: ' + err);
    }
  }

  return { ok: true, dates: wanted.map(function (d) { return dateLine_(d, times[d]); }), confirmed: confirmed };
}

function requestsSheet_() {
  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var sh = ss.getSheetByName(CONFIG.REQUESTS_TAB);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.REQUESTS_TAB);
    sh.getRange(1, 1, 1, REQUEST_HEADERS.length).setValues([REQUEST_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, REQUEST_HEADERS.length).setValues([REQUEST_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (!sh.getRange(1, 14).getValue()) {
    sh.getRange(1, 14, 1, 3).setValues([REQUEST_HEADERS.slice(13)]).setFontWeight('bold');
  }
  return sh;
}

function sendNotice_(f, dates) {
  var lines = [
    f.party ? 'New PRIVATE PARTY request from the 2027 calendar page.' : 'New VENUE request from the 2027 calendar page.',
    'They were told you will reach out within 48 hours.',
    '',
    'REQUESTED DATES AND START TIMES',
    dates.map(function (d) { return '  ' + dateLine_(d, f.times[d], true); }).join('\n'),
    '',
    holdSummary_(f, dates),
    '',
    (f.party ? 'Occasion:         ' : 'Venue:            ') + f.venue
  ].concat(f.party ? [
    'Company:          ' + (f.company || 'not given'),
    'Location:         ' + (f.location || 'not given')
  ] : [], [
    'Contact:          ' + f.contact,
    'Email:            ' + f.email,
    'Phone:            ' + (f.phone || 'not given'),
    'City:             ' + f.city,
    'Event type:       ' + (f.eventType || 'not given'),
    'Headcount:        ' + (f.headcount || 'not given'),
    'Live music:       ' + (f.music || 'not given'),
    '',
    'Anything else:',
    f.notes || '(nothing)',
    '',
    'Saved to the Requests tab:',
    'https://docs.google.com/spreadsheets/d/' + CONFIG.SPREADSHEET_ID + '/edit',
    '',
    'Reply to this email to answer ' + f.contact + ' directly.'
  ]);
  send_(CONFIG.NOTIFY_TO, (f.party ? 'Private party request: ' : 'Venue date request: ') + f.venue, lines.join('\n'), {
    replyTo: f.email,
    name: CONFIG.SENDER_NAME
  });
}

// Only the venue's own answers go back to them. Free text from the notes box
// is left out, so nobody can use this email to carry a message of their own.
function sendConfirmation_(f, dates) {
  var first = f.contact.split(/[,(]/)[0].trim().split(/\s+/)[0] || 'there';
  var lines = [
    'Hi ' + first + ',',
    '',
    f.party
      ? 'Thanks for asking Second Line Pleasure Club about a private boil. We have your request.'
      : 'Thanks for asking about a Second Line Pleasure Club date at ' + f.venue + '. We have your request.',
    '',
    'You asked about:',
    dates.map(function (d) { return '  ' + dateLine_(d, f.times[d], true); }).join('\n'),
    '',
    'What you told us:'
  ].concat(f.party ? [
    '  Occasion: ' + f.venue,
    '  Company: ' + (f.company || 'not given'),
    '  Location: ' + (f.location || 'not given')
  ] : [], [
    '  City: ' + f.city,
    '  Event type: ' + (f.eventType || 'not given'),
    '  Headcount: ' + (f.headcount || 'not given'),
    '  Live music: ' + (f.music || 'not given'),
    '',
    'Aaron will reach out within 48 hours to talk through the details.',
    f.party
      ? 'This is a request, not a booking. Your date is not held yet. The calendar will not show it as held until we approve it.'
      : 'This is a request, not a booking. A date is yours once we confirm it with you directly.',
    'If anything changes on your end, reply to this email.',
    '',
    'Aaron Salit',
    'Second Line Pleasure Club',
    'aaron@secondlinepleasure.club',
    '415-602-0182',
    'secondlinepleasure.club',
    'Instagram @secondlinepleasureclub',
    '',
    'You got this because someone entered this address on our 2027 date request page.',
    'If that was not you, you can ignore it.'
  ]);
  send_(f.email, 'We got your date request: ' + f.venue, lines.join('\n'), {
    replyTo: CONFIG.NOTIFY_TO,
    name: 'Second Line Pleasure Club'
  });
}

// Sends as the SLPC alias when Gmail lists it as a send-as address.
// If it is missing, sends from the account's main address rather than failing.
function send_(to, subject, body, opts) {
  var aliases = GmailApp.getAliases().map(function (a) { return a.toLowerCase(); });
  if (aliases.indexOf(CONFIG.SEND_AS.toLowerCase()) >= 0) {
    opts.from = CONFIG.SEND_AS;
  } else {
    console.warn(CONFIG.SEND_AS + ' is not a send-as alias. Sent from the main address instead.');
  }
  GmailApp.sendEmail(to, subject, body, opts);
}

/* ───────────── Auto hold on the calendar ───────────── */

/**
 * For each requested date: if it is Open, set it to Held and fill in
 * Time of Day, Venue, Region and Notes from the form. If it is already Held,
 * add the request to Notes and leave everything else alone.
 * Party requests set Open dates to Requested instead, with the person's name
 * and occasion as the Venue. A venue asking for a Requested date takes the
 * hold, and the party's line stays in Notes.
 * Returns {held, requested, alsoAsked, capped, tookOver}, lists of ISO dates.
 */
function holdDates_(f, dates, times) {
  var out = { held: [], requested: [], alsoAsked: [], capped: [], tookOver: [] };
  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var sh = ss.getSheetByName(CONFIG.CALENDAR_TAB);
  ensureStartColumn_(sh);
  var cols = cols_(sh);
  var n = CONFIG.LAST_ROW - CONFIG.FIRST_ROW + 1;
  var colA = sh.getRange(CONFIG.FIRST_ROW, 1, n, 1).getValues();
  var tz = Session.getScriptTimeZone();
  var rowOf = {};
  for (var i = 0; i < n; i++) {
    var iso = toIso_(colA[i][0], i, tz);
    if (iso) rowOf[iso] = CONFIG.FIRST_ROW + i;
  }

  var props = PropertiesService.getScriptProperties();
  var dayKey = 'holds' + Utilities.formatDate(new Date(), tz, 'yyyyMMdd');
  var usedToday = Number(props.getProperty(dayKey) || 0);
  var stamp = Utilities.formatDate(new Date(), tz, 'MMM d');

  dates.forEach(function (d) {
    var row = rowOf[d];
    if (!row) return;
    var v = pickCols_(sh.getRange(row, 1, 1, sh.getMaxColumns()).getValues()[0], cols);
    var status = String(v[0] || '').trim().toLowerCase();
    var line = noteLine_(f, times[d], stamp);

    if (f.party && status === 'open') {
      writeRow_(sh, row, cols, [
        'Requested',
        v[1] || timeOfDay_(times[d]),
        v[2] ? v[2] : safeCell_(f.contact + ', ' + f.venue),
        v[3] ? v[3] : safeCell_(f.city),
        safeCell_(v[4] ? v[4] + '\n' + line : line),
        v[5] ? v[5] : times[d]
      ]);
      out.requested.push(d);
    } else if (!f.party && status === 'requested') {
      if (usedToday >= CONFIG.MAX_AUTO_HOLDS_PER_DAY) { out.capped.push(d); return; }
      writeRow_(sh, row, cols, [
        'Held', timeOfDay_(times[d]), safeCell_(f.venue), safeCell_(f.city),
        safeCell_((v[4] ? v[4] + '\n' : '') + line), times[d]
      ]);
      usedToday++;
      out.held.push(d);
      out.tookOver.push(d);
    } else if (status === 'open') {
      if (usedToday >= CONFIG.MAX_AUTO_HOLDS_PER_DAY) { out.capped.push(d); return; }
      var tod = timeOfDay_(times[d]);
      writeRow_(sh, row, cols, [
        'Held',
        v[1] || tod,
        v[2] ? v[2] : safeCell_(f.venue),
        v[3] ? v[3] : safeCell_(f.city),
        safeCell_(v[4] ? v[4] + '\n' + line : line),
        v[5] ? v[5] : times[d]
      ]);
      usedToday++;
      out.held.push(d);
    } else if (status === 'held' || status === 'requested') {
      sh.getRange(row, cols[4]).setValue(safeCell_((v[4] ? v[4] + '\n' : '') + 'Also requested. ' + line));
      // The first venue's time stays. Only fill Start Time if it is empty.
      if (!v[5]) sh.getRange(row, cols[5]).setValue(times[d]);
      out.alsoAsked.push(d);
    }
  });

  props.setProperty(dayKey, String(usedToday));
  return out;
}

function noteLine_(f, time, stamp) {
  var bits = [
    (f.party ? 'Party request ' : 'Web request ') + stamp + ': ' + f.venue + ', ' + f.city + '.',
    f.contact + ', ' + f.email + (f.phone ? ', ' + f.phone : '') + '.',
    'Start ' + (time || 'not given') + '.'
  ];
  if (f.company) bits.push('Company: ' + f.company + '.');
  if (f.location) bits.push('Location: ' + f.location + '.');
  if (f.eventType) bits.push(f.eventType + '.');
  if (f.headcount) bits.push('Headcount ' + f.headcount + '.');
  if (f.music) bits.push('Live music: ' + f.music + '.');
  if (f.notes) bits.push('Notes: ' + f.notes.replace(/\s+/g, ' '));
  return bits.join(' ');
}

// The sheet only accepts Midday, Afternoon or Evening in Time of Day.
function timeOfDay_(t) {
  var m = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(t || '');
  if (!m) return '';
  var h = Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0);
  if (h < 13) return 'Midday';     // 10:00 AM to 12:30 PM
  if (h < 17) return 'Afternoon';  // 1:00 PM to 4:30 PM
  return 'Evening';                // 5:00 PM and later
}

function holdSummary_(f, dates) {
  if (f.party) {
    var q = f.held;
    if (!q) return 'NOT held, and the sheet could not be marked Requested. Add it to 2027 Calendar by hand.';
    var out = [];
    if (q.requested.length) out.push('Marked Requested in the sheet: ' + q.requested.map(function (d) { return pretty_(d); }).join(', ') + '. The public calendar still shows it as open.');
    if (q.alsoAsked.length) out.push('Already Held or Requested, added to Notes: ' + q.alsoAsked.map(function (d) { return pretty_(d); }).join(', ') + '.');
    out.push('To approve, change Status to Held or Confirmed. To decline, set it to Open and clear the row.');
    return out.join('\n');
  }
  var h = f.held || { held: [], alsoAsked: [], capped: [] };
  var lines = [];
  if (h.held.length) lines.push('Marked Held on the calendar: ' + h.held.map(function (d) { return pretty_(d); }).join(', ') + '.');
  if (h.tookOver && h.tookOver.length) lines.push('A private party had already requested: ' + h.tookOver.map(function (d) { return pretty_(d); }).join(', ') + '. Their details are still in Notes.');
  if (h.alsoAsked.length) lines.push('Already Held, added to Notes: ' + h.alsoAsked.map(function (d) { return pretty_(d); }).join(', ') + '.');
  if (h.capped.length) lines.push('NOT held, daily auto-hold limit reached: ' + h.capped.map(function (d) { return pretty_(d); }).join(', ') + '.');
  return lines.length ? lines.join('\n') : 'No calendar changes.';
}

/* ───────────── Availability calendar sync ───────────── */

/**
 * Reads 2027 events on the availability calendar.
 *  - An Open date with an event becomes Blocked, and Notes gets a line
 *    starting with SYNC_TAG and the event titles.
 *  - A Blocked date that this sync blocked, with no event left, goes back to
 *    Open and loses that line. Dates you blocked by hand are never reopened.
 *  - Held and Confirmed dates are never changed.
 * Runs every 15 minutes once installSync() has been run.
 */
function syncAvailability() {
  var cals = [availabilityCal_()];
  var tz = Session.getScriptTimeZone();
  var start = new Date(CONFIG.YEAR, 0, 1);
  var end = new Date(CONFIG.YEAR + 1, 0, 1);

  var busy = {}; // iso -> [titles]
  cals[0].getEvents(start, end).forEach(function (ev) {
    if (isOurEvent_(ev)) return; // confirmed-date events made by this script
    var s, e;
    if (ev.isAllDayEvent()) {
      s = ev.getAllDayStartDate();
      e = new Date(ev.getAllDayEndDate().getTime() - 1); // end date is exclusive
    } else {
      s = ev.getStartTime();
      e = new Date(ev.getEndTime().getTime() - 1);
    }
    var d = new Date(s.getFullYear(), s.getMonth(), s.getDate());
    var title = String(ev.getTitle() || 'Busy').trim();
    for (var guard = 0; d <= e && guard < 400; guard++) {
      var iso = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
      (busy[iso] = busy[iso] || []).indexOf(title) < 0 && busy[iso].push(title);
      d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    }
  });

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var blocked = [], reopened = [];
  try {
    var sh = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.CALENDAR_TAB);
    var n = CONFIG.LAST_ROW - CONFIG.FIRST_ROW + 1;
    var colA = sh.getRange(CONFIG.FIRST_ROW, 1, n, 1).getValues();
    var cols = cols_(sh);
    var statusVals = sh.getRange(CONFIG.FIRST_ROW, cols[0], n, 1).getValues();
    var noteVals = sh.getRange(CONFIG.FIRST_ROW, cols[4], n, 1).getValues();
    for (var i = 0; i < n; i++) {
      var iso = toIso_(colA[i][0], i, tz);
      if (!iso) continue;
      var row = CONFIG.FIRST_ROW + i;
      var status = String(statusVals[i][0] || '').trim().toLowerCase();
      var notes = String(noteVals[i][0] || '');
      var lines = notes ? notes.split('\n') : [];
      var untagged = lines.filter(function (l) { return l.indexOf(CONFIG.SYNC_TAG) !== 0; });
      var wasSynced = untagged.length !== lines.length;

      if (busy[iso] && (status === 'open' || status === 'requested')) {
        untagged.push(CONFIG.SYNC_TAG + (status === 'requested' ? WAS_REQUESTED : '') + ' ' + busy[iso].join(', '));
        sh.getRange(row, cols[0]).setValue('Blocked');
        sh.getRange(row, cols[4]).setValue(safeCell_(untagged.join('\n')));
        blocked.push(iso);
      } else if (!busy[iso] && status === 'blocked' && wasSynced) {
        var wasAsked = lines.some(function (l) { return l.indexOf(CONFIG.SYNC_TAG + WAS_REQUESTED) === 0; });
        sh.getRange(row, cols[0]).setValue(wasAsked ? 'Requested' : 'Open');
        sh.getRange(row, cols[4]).setValue(safeCell_(untagged.join('\n')));
        reopened.push(iso);
      }
    }
  } finally {
    lock.releaseLock();
  }
  if (blocked.length || reopened.length) CacheService.getScriptCache().remove('cal');
  console.log('Availability sync. Days with events: ' + Object.keys(busy).length +
    '. Blocked: ' + (blocked.join(', ') || 'none') + '. Reopened: ' + (reopened.join(', ') || 'none') + '.');
  return { blocked: blocked, reopened: reopened };
}

// Every 15 minutes: confirmed events first, then blocked dates from the calendar.
function syncAll() {
  syncConfirmedEvents();
  syncAvailability();
}

// Run once from the editor. Adds the Start Time column if it is missing, sets
// syncAll to run every 15 minutes and onSheetEdit to run on every sheet edit,
// then runs a sync now.
function installSync() {
  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  ensureStartColumn_(ss.getSheetByName(CONFIG.CALENDAR_TAB));
  var mine = { syncAvailability: 1, syncAll: 1, onSheetEdit: 1, onCalendarChange: 1 };
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (mine[t.getHandlerFunction()]) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onSheetEdit').forSpreadsheet(CONFIG.SPREADSHEET_ID).onEdit().create();

  // Google sometimes refuses calendar triggers on a shared or secondary
  // calendar. Try twice; if it still fails, check the calendar every 5
  // minutes instead of every 15, so Calendar changes still land quickly.
  var calId = availabilityCal_().getId();
  var watching = false;
  for (var attempt = 1; attempt <= 2 && !watching; attempt++) {
    try {
      ScriptApp.newTrigger('onCalendarChange').forUserCalendar(calId).onEventUpdated().create();
      watching = true;
    } catch (err) {
      console.warn('Calendar trigger attempt ' + attempt + ' failed: ' + err);
      if (attempt === 1) Utilities.sleep(5000);
    }
  }
  ScriptApp.newTrigger('syncAll').timeBased().everyMinutes(watching ? 15 : 5).create();
  console.log(watching
    ? 'Installed. Sheet edits and calendar changes sync within seconds, with a full check every 15 minutes.'
    : 'Installed without the calendar trigger. Sheet edits sync within seconds; calendar changes sync within 5 minutes.');
  syncAll();
}

/* ───────────── Confirmed date events ───────────── */

// Runs whenever an event on the availability calendar is added, changed or deleted.
function onCalendarChange() {
  syncAll();
}

// Runs on every edit to the sheet. Only edits to Status through Start Time
// on the 2027 Calendar tab do anything.
function onSheetEdit(e) {
  if (!e || !e.range) return;
  if (e.range.getSheet().getName() !== CONFIG.CALENDAR_TAB) return;
  var cols = cols_(e.range.getSheet());
  if (e.range.getLastColumn() < Math.min.apply(null, cols) || e.range.getColumn() > Math.max.apply(null, cols)) return;
  if (e.range.getLastRow() < CONFIG.FIRST_ROW) return;
  CacheService.getScriptCache().remove('cal'); // status changes show on the site sooner too
  syncConfirmedEvents();
}

/**
 * Makes the availability calendar match the sheet's Confirmed dates.
 *  - Confirmed with no event: creates one. Title "SLPC Boil: Venue (City)",
 *    location "Venue, City", Notes as the description. Starts at Start Time
 *    and runs EVENT_HOURS. No usable time (blank or Flexible): all day.
 *  - Confirmed with an event: updates only what changed in the sheet, so a
 *    length you set in Calendar stays until the Start Time changes.
 *  - Not Confirmed but has an event: deletes the event.
 * The link between a date and its event is kept in Script Properties.
 */
function syncConfirmedEvents() {
  var cal = availabilityCal_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { console.warn('Busy, skipped. The next run will catch up.'); return; }
  var made = [], changed = [], removed = [];
  try {
    var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    var sh = ss.getSheetByName(CONFIG.CALENDAR_TAB);
    var n = CONFIG.LAST_ROW - CONFIG.FIRST_ROW + 1;
    var tz = Session.getScriptTimeZone();
    var colA = sh.getRange(CONFIG.FIRST_ROW, 1, n, 1).getValues();
    var cols = cols_(sh);
    var rest = sh.getRange(CONFIG.FIRST_ROW, 1, n, sh.getMaxColumns()).getDisplayValues()
      .map(function (x) { return pickCols_(x, cols); }); // in SHEET_COLS order
    var props = PropertiesService.getScriptProperties();
    var isos = colA.map(function (a, i) { return toIso_(a[0], i, tz); });

    var moves = readCalendarMoves_(sh, cols, cal, isos, rest, props, tz);
    if (moves.length) CacheService.getScriptCache().remove('cal');

    for (var i = 0; i < n; i++) {
      var iso = isos[i];
      if (!iso) continue;
      var r = rest[i];
      var key = 'ev:' + iso;
      var stored = JSON.parse(props.getProperty(key) || 'null');
      var ev = stored ? findEvent_(cal, stored.id) : null;

      if (String(r[0]).trim().toLowerCase() !== 'confirmed') {
        if (stored) {
          if (ev) ev.deleteEvent();
          props.deleteProperty(key);
          removed.push(iso);
        }
        continue;
      }

      var want = eventFor_(iso, r[2], r[3], r[4], r[5]);
      if (ev && stored.when === want.when) {
        if (stored.info !== want.info) {
          ev.setTitle(want.title);
          ev.setLocation(want.location);
          ev.setDescription(want.description);
          changed.push(iso);
        }
      } else if (ev && !want.allDay && stored.allDay === false) {
        ev.setTime(want.start, want.end);
        ev.setTitle(want.title);
        ev.setLocation(want.location);
        ev.setDescription(want.description);
        changed.push(iso);
      } else {
        if (ev) ev.deleteEvent(); // switching between all day and timed
        var opts = { location: want.location, description: want.description };
        ev = want.allDay ? cal.createAllDayEvent(want.title, want.start, opts)
                         : cal.createEvent(want.title, want.start, want.end, opts);
        ev.setTag(CONFIG.EVENT_TAG, 'confirmed');
        (stored ? changed : made).push(iso);
      }
      props.setProperty(key, JSON.stringify({ id: ev.getId(), when: want.when, info: want.info, allDay: want.allDay }));
    }
  } finally {
    lock.releaseLock();
  }
  console.log('Confirmed events. From Calendar: ' + (moves.join('; ') || 'none') + '. Created: ' + (made.join(', ') || 'none') +
    '. Updated: ' + (changed.join(', ') || 'none') + '. Removed: ' + (removed.join(', ') || 'none') + '.');
  return { moves: moves, made: made, changed: changed, removed: removed };
}

/**
 * Calendar to sheet. For each Confirmed date whose event was moved in Google
 * Calendar since the last sync:
 *  - Same day: Start Time and Time of Day take the event's new time (blank
 *    if it was made all day).
 *  - Another day that is Open: that day becomes Confirmed with this row's
 *    Venue, Region, Notes and the new time, and the old day goes back to Open
 *    with its cells cleared.
 *  - Another day that is not Open, or outside 2027: the event goes back to
 *    where the sheet has it, and Notes says why.
 * Updates rest (SHEET_COLS order) in memory so the sheet-to-calendar pass that follows
 * sees the new values. Returns lines for the log.
 */
function readCalendarMoves_(sh, cols, cal, isos, rest, props, tz) {
  var log = [];
  var idxOf = {};
  isos.forEach(function (iso, i) { if (iso) idxOf[iso] = i; });
  var stamp = Utilities.formatDate(new Date(), tz, 'MMM d');

  isos.forEach(function (iso, i) {
    if (!iso || String(rest[i][0]).trim().toLowerCase() !== 'confirmed') return;
    var stored = JSON.parse(props.getProperty('ev:' + iso) || 'null');
    if (!stored) return;
    var ev = findEvent_(cal, stored.id);
    if (!ev) return;

    var allDay = ev.isAllDayEvent();
    var startAt = allDay ? ev.getAllDayStartDate() : ev.getStartTime();
    var newIso = Utilities.formatDate(startAt, tz, 'yyyy-MM-dd');
    var newWhen = allDay ? 'allday' : String(Number(Utilities.formatDate(startAt, tz, 'H')) * 60 + Number(Utilities.formatDate(startAt, tz, 'm')));
    if (newIso === iso && newWhen === stored.when) return; // not moved

    var newTime = allDay ? '' : timeLabel_(Number(newWhen));
    var row = CONFIG.FIRST_ROW + i;

    if (newIso === iso) {
      rest[i][1] = timeOfDay_(newTime);
      rest[i][5] = newTime;
      sh.getRange(row, cols[1]).setValue(rest[i][1]);
      sh.getRange(row, cols[5]).setValue(newTime);
      props.setProperty('ev:' + iso, JSON.stringify({ id: stored.id, when: newWhen, info: stored.info, allDay: allDay }));
      log.push(iso + ' time now ' + (newTime || 'all day'));
      return;
    }

    var j = idxOf[newIso];
    var target = j === undefined ? '' : String(rest[j][0]).trim().toLowerCase();
    if (target !== 'open') {
      // Put the event back where the sheet has it.
      if (stored.allDay) {
        var p = iso.split('-');
        ev.setAllDayDate(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
      } else {
        var back = eventFor_(iso, '', '', '', timeLabel_(Number(stored.when)));
        var len = allDay ? CONFIG.EVENT_HOURS * 3600000 : ev.getEndTime().getTime() - ev.getStartTime().getTime();
        ev.setTime(back.start, new Date(back.start.getTime() + len));
      }
      var why = j === undefined ? 'it is not in 2027' : 'that date is ' + (rest[j][0] || 'not available');
      rest[i][4] = (rest[i][4] ? rest[i][4] + '\n' : '') + 'Calendar move to ' + pretty_(newIso) + ' undone ' + stamp + ': ' + why + '.';
      sh.getRange(row, cols[4]).setValue(safeCell_(rest[i][4]));
      log.push(iso + ' move to ' + newIso + ' undone (' + why + ')');
      return;
    }

    // Move the booking to the new day.
    var moved = [
      'Confirmed',
      timeOfDay_(newTime),
      rest[i][2],
      rest[i][3],
      (rest[j][4] ? rest[j][4] + '\n' : '') + rest[i][4] + (rest[i][4] ? '\n' : '') +
        'Moved from ' + pretty_(iso) + ' in Google Calendar ' + stamp + '.',
      newTime
    ];
    rest[j] = moved;
    rest[i] = ['Open', '', '', '', '', ''];
    writeRow_(sh, CONFIG.FIRST_ROW + j, cols, moved.map(safeCell_));
    writeRow_(sh, row, cols, rest[i]);
    var style = headerCol_(sh, 'Style', true); // goes with the booking
    if (style) {
      sh.getRange(CONFIG.FIRST_ROW + j, style).setValue(sh.getRange(row, style).getValue());
      sh.getRange(row, style).setValue('');
    }
    props.deleteProperty('ev:' + iso);
    props.setProperty('ev:' + newIso, JSON.stringify({ id: stored.id, when: newWhen, info: stored.info, allDay: allDay }));
    log.push(iso + ' moved to ' + newIso + (newTime ? ' at ' + newTime : ''));
  });
  return log;
}

// 930 -> "3:30 PM"
function timeLabel_(mins) {
  var h = Math.floor(mins / 60), m = mins % 60;
  return ((h + 11) % 12 + 1) + ':' + (m < 10 ? '0' : '') + m + ' ' + (h < 12 ? 'AM' : 'PM');
}

function eventFor_(iso, venue, city, notes, time) {
  venue = String(venue || '').trim();
  city = String(city || '').trim();
  var p = iso.split('-');
  var mins = parseTime_(time);
  var start = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]),
    mins === null ? 0 : Math.floor(mins / 60), mins === null ? 0 : mins % 60);
  var title = 'SLPC Boil' + (venue ? ': ' + venue : ' (confirmed)') + (city ? ' (' + city + ')' : '');
  var location = [venue, city].filter(String).join(', ');
  var description = (String(notes || '').trim() ? String(notes).trim() + '\n\n' : '') +
    'Linked to the 2027 Calendar sheet. Moving this event updates Start Time there, and moving it to an Open day moves the booking. Change Venue, Region or Notes in the sheet.';
  return {
    title: title, location: location, description: description,
    allDay: mins === null,
    start: start,
    end: new Date(start.getTime() + CONFIG.EVENT_HOURS * 3600000),
    when: mins === null ? 'allday' : String(mins),
    info: JSON.stringify([title, location, description])
  };
}

// Reads "3:00 PM", "3 pm", "3:30PM", "15:00" or "15:00:00". Without AM or PM,
// 1 to 7 are taken as afternoon (1 means 1:00 PM). Anything else, including
// Flexible or blank, returns null.
function parseTime_(t) {
  var m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?m?\.?$/i.exec(String(t || '').trim());
  if (!m) return null;
  var h = Number(m[1]), mm = Number(m[2] || 0);
  if (mm > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = h % 12 + (m[3].toLowerCase() === 'p' ? 12 : 0);
  } else {
    if (h > 23) return null;
    if (h >= 1 && h <= 7) h += 12;
  }
  return h * 60 + mm;
}

function findEvent_(cal, id) {
  try { return cal.getEventById(id); } catch (err) { return null; }
}

function isOurEvent_(ev) {
  try { return ev.getTag(CONFIG.EVENT_TAG) === 'confirmed'; } catch (err) { return false; }
}

function availabilityCal_() {
  var cal = CalendarApp.getCalendarById(CONFIG.AVAILABILITY_CAL_ID);
  if (!cal) throw new Error('This account cannot open the availability calendar. Check AVAILABILITY_CAL_ID.');
  return cal;
}

/* ───────────── Finding columns ───────────── */

// Column number of a header in row 1. Missing: 0 if optional, else an error
// that names the header, so nothing is ever written to the wrong column.
function headerCol_(sh, name, optional) {
  var heads = sh.getRange(1, 1, 1, sh.getMaxColumns()).getDisplayValues()[0];
  for (var i = 0; i < heads.length; i++) {
    if (String(heads[i]).trim().toLowerCase() === name.toLowerCase()) return i + 1;
  }
  if (optional) return 0;
  throw new Error('No column named "' + name + '" in row 1 of ' + CONFIG.CALENDAR_TAB + '. Rename the header back.');
}

function cols_(sh) {
  return SHEET_COLS.map(function (name) { return headerCol_(sh, name); });
}

function pickCols_(row, cols) {
  return cols.map(function (c) { return row[c - 1]; });
}

function writeRow_(sh, row, cols, vals) {
  cols.forEach(function (c, i) { sh.getRange(row, c).setValue(vals[i]); });
}

// Adds a "Start Time" column at the end of 2027 Calendar if there is none,
// styled like the Notes header and kept as plain text.
function ensureStartColumn_(sh) {
  if (headerCol_(sh, 'Start Time', true)) return;
  sh.insertColumnAfter(sh.getMaxColumns());
  var c = sh.getMaxColumns();
  var head = sh.getRange(1, c);
  sh.getRange(1, headerCol_(sh, 'Notes')).copyTo(head, { formatOnly: true });
  head.setValue('Start Time');
  sh.getRange(CONFIG.FIRST_ROW, c, CONFIG.LAST_ROW - CONFIG.FIRST_ROW + 1, 1).setNumberFormat('@');
}

function clean_(v, max) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

function pick_(v, options) {
  v = clean_(v, 50);
  return options.indexOf(v) >= 0 ? v : '';
}

// Stops a submitted value like =IMPORTXML(...) from running as a formula in the sheet.
function safeCell_(v) {
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return "'" + v;
  return v;
}

function dateLine_(iso, time, long) {
  return pretty_(iso, long) + (time === 'Flexible' ? ', start time flexible' : ' at ' + time);
}

function pretty_(iso, long) {
  var p = iso.split('-');
  var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  return Utilities.formatDate(d, Session.getScriptTimeZone(), long ? 'EEEE, MMMM d, yyyy' : 'EEE MMM d, yyyy');
}

/* ───────────── Manual checks (run from the editor) ───────────── */

// Run once after pasting the code. Grants access and prints a sample of what the public sees.
// Run to confirm Gmail lets this account send as the SLPC address.
function testAlias() {
  var aliases = GmailApp.getAliases();
  var ok = aliases.map(function (a) { return a.toLowerCase(); }).indexOf(CONFIG.SEND_AS.toLowerCase()) >= 0;
  console.log('Send-as aliases: ' + (aliases.join(', ') || 'none'));
  console.log(ok ? 'Good. Emails will come from ' + CONFIG.SEND_AS + '.' :
    'Not set up. Add ' + CONFIG.SEND_AS + ' in Gmail Settings > Accounts > Send mail as, then run this again.');
}

function testRead() {
  CacheService.getScriptCache().remove('cal');
  var cal = getCalendar();
  console.log(cal.length + ' days. First three: ' + JSON.stringify(cal.slice(0, 3)));
  var counts = {};
  cal.forEach(function (r) { counts[r.s] = (counts[r.s] || 0) + 1; });
  console.log('Status counts: ' + JSON.stringify(counts));
}

// Sends one test request through the real path. Delete the row from Requests afterward.
function testSubmit() {
  var open = getCalendar().filter(function (r) { return REQUESTABLE[r.s]; }).slice(0, 2);
  var res = submitRequest({
    venue: 'TEST Venue (delete me)', contact: 'Test Person, GM', email: CONFIG.NOTIFY_TO,
    phone: '415-555-0100', city: 'Oakland', eventType: 'Crawfish boil',
    headcount: '150', music: 'Could book some', notes: 'Test submission from the script editor.',
    dates: open.map(function (r) { return r.d; }),
    times: open.reduce(function (o, r, i) { o[r.d] = i ? 'Flexible' : '3:00 PM'; return o; }, {})
  });
  console.log(JSON.stringify(res));
}
