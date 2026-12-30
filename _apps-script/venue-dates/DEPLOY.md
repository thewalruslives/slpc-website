# 2027 Venue Date Requests: deploy guide

Three files make up the Apps Script project. They sit in `_apps-script/`, which GitHub Pages does not publish.

- `Code.gs`: the server. Reads only Date (A) and Status (D). Writes only to the Requests tab.
- `Index.html`: the page venues see.
- `appsscript.json`: time zone, permissions and web app settings.

`book-a-boil.html` at the site root is the public page on secondlinepleasure.club. It wraps the app.

## Which Google account

aaron@secondlinepleasure.club is an alias, so you cannot sign in with it. Do all of this signed in as **your main Overtone Collective account**, the one the alias belongs to. The app runs as that account.

- Request notices go to aaron@secondlinepleasure.club, which delivers to your Overtone inbox.
- Both emails are sent **as aaron@secondlinepleasure.club**, so venues see the SLPC address. This needs the alias listed in Gmail for the Overtone account: open Gmail, then Settings (gear) > See all settings > **Accounts** > **Send mail as**. If aaron@secondlinepleasure.club is not listed, click **Add another email address** and add it. If it is still missing at send time, the script sends from the Overtone address instead of failing.
- Hitting Reply on a request notice goes straight to the venue. Venues replying to their copy reach aaron@secondlinepleasure.club.

If the sheet belongs to a different account, share it with your Overtone account as **Editor** first. Use the Share button. Never use "Anyone with the link" and never use "Publish to web". The sheet stays private. Only the script reads it.

## Steps

1. Open https://script.google.com signed in as your Overtone account. Click **New project** and name it `SLPC 2027 Date Requests`.
2. Click the gear icon (Project Settings). Tick **Show "appsscript.json" manifest file in editor**.
3. Back in the Editor:
   - Replace everything in `Code.gs` with this folder's `Code.gs`.
   - Open `appsscript.json` and replace it with this folder's `appsscript.json`.
   - Click **+** next to Files, choose **HTML** and name it `Index`. Paste in `Index.html`.
   - Save.
4. Pick `testRead` from the function menu and click **Run**. Google asks for two permissions: see and edit spreadsheets, and read, compose, send and delete email. Allow them. The Gmail one is broad because Google bundles sending as an alias into it. The code only ever sends the two request emails.
   Then run `testAlias`. It should say emails will come from aaron@secondlinepleasure.club. If it says the alias is not set up, add it under Send mail as (see above) and run it again. The log shows 365 days and a count for each status.
5. Run `testSubmit`. It adds a row marked "TEST Venue (delete me)" to a new **Requests** tab and sends two emails to aaron@secondlinepleasure.club: the request notice and the copy a venue would get. Check all three arrived, then delete the test row.
6. Click **Deploy**, then **New deployment**. Choose type **Web app**.
   - Execute as: **Me (your Overtone address)**
   - Who has access: **Anyone**
   - Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.
7. In `book-a-boil.html`, replace `PASTE_WEB_APP_URL_HERE` with that URL. Commit and push. The page goes live at https://secondlinepleasure.club/book-a-boil.html.
8. On your phone, open that page, pick two dates and send a real request. Check the Requests tab and your inbox.

## Updating later

After you change the code, open **Deploy**, then **Manage deployments**. Click the pencil and set **Version** to **New version**, then Deploy. That keeps the same URL. Choosing New deployment instead creates a new URL, and you would have to paste it into `book-a-boil.html` again.

## What each permission covers

| Permission | Why |
|---|---|
| See, edit, create spreadsheets | Read Date and Status, append to Requests, and mark requested Open dates as Held in 2027 Calendar. |
| See, edit, share and delete your calendars | Read events on SLPC Schedule Cal to block dates, and create, move and delete the events for Confirmed dates. It only changes events it made itself. |
| Run while you are away (triggers) | Run the sync every 15 minutes, and react when you edit the sheet or change SLPC Schedule Cal. |
| Read, compose, send and delete email (Gmail) | Needed to send as the SLPC alias. The code only sends one notice to aaron@secondlinepleasure.club per request, plus one confirmation to the venue. It reads only your list of send-as addresses. |

"Anyone" on the deployment means anyone can load the page. It does not give anyone access to the sheet. Visitors only ever receive what `getCalendar()` and `submitRequest()` return.

## How the requirements are met

- **Date and status only.** `readCalendar_()` reads column A and column D in two separate calls and returns `{d, s}` pairs. Columns E to I are never read, so they cannot be in any response.
- **Private party requests never hold a date publicly.** They save to Requests (Request Type says "Private party") and send both emails. An Open date becomes **Requested** in 2027 Calendar, with the person's name and occasion in Venue, plus Region, Start Time and Notes. The public page shows Requested as Open. To approve, change Status to Held or Confirmed. To decline, set it to Open and clear the row. A second request for the same date is added to Notes. If a venue asks for a Requested date, the venue takes the hold and the party's details stay in Notes. If SLPC Schedule Cal blocks a Requested date, it goes back to Requested when that event is deleted.
- **Venue requests auto-hold dates.** Before saving, `submitRequest()` re-reads the calendar and refuses dates that are no longer Open or Held. It appends the request to Requests, then for each date:
  - **Open** becomes **Held**. Time of Day is filled from the start time (10:00 AM to 12:30 PM is Midday, 1:00 to 4:30 PM is Afternoon, 5:00 PM on is Evening, Flexible leaves it blank). Venue and Region are filled with the venue name and city if they are empty. Notes gets a line starting "Web request" with the contact, email, phone, start time, event type, headcount, live music and their notes. Start Time gets the exact time they picked, or Flexible.
  - **Already Held** keeps its status, venue and time. Notes gets a line starting "Also requested." with the later venue's time. Start Time is only filled if it was empty.
  - **Confirmed and Blocked** dates are never changed.
  - At most 40 dates a day are auto-held. Past that, requests still save and email you, but the dates stay Open, and the notice email says so.
- **Within a minute.** The server caches the calendar for 45 seconds. Open pages refresh it every 60 seconds.
- **Abuse limits.** A hidden honeypot field catches bots. Submissions are capped at 30 an hour across all visitors and 15 dates per request. Values that start with `=`, `+`, `-` or `@` are stored as text, so a submission cannot run a formula in your sheet.
- **Venue confirmation.** The venue gets a copy listing their dates and answers, with replies going to aaron@secondlinepleasure.club. It leaves out the notes box, so nobody can use it to send their own message from your account. Each address gets at most one confirmation an hour.
- **Mail quota.** Each request sends two emails. A Workspace account can send 1,500 recipients a day, so the 30 an hour cap keeps you well under. If an email fails, the row is still saved.

## Managing dates

Requests hold their dates for you. To confirm a date, or to release a hold you do not want, change column D in 2027 Calendar by hand. When you release a hold, clear the Venue, Region and Notes cells too. Live pages show changes within a minute.

To find holds made by the form, filter Notes for "Web request".

The **Start Time** column (I) holds the exact start time. The script added it the first time it ran, and added it to the Confirmed tab's list too. You can type a time there in any common form: `3:00 PM`, `3 pm`, `3:30PM` or `15:00`. A bare number from 1 to 7 is read as afternoon, so `4` means 4:00 PM.

## Confirmed date events

When a date's Status becomes **Confirmed**, an event appears on **SLPC Schedule Cal** within a few seconds of your edit:

- **Title:** `SLPC Boil: Venue (City)`, from the Venue and Region columns. **Location:** `Venue, City`. **Description:** the date's Notes.
- **Time:** 3 hours from Start Time. If Start Time is blank or Flexible, it is an all-day event until you type a time, then it becomes a 3 hour event.
- **It follows the sheet.** Change Start Time and the event moves (back to 3 hours long). Change Venue, Region or Notes and the title, location and description update, keeping any length you set in Calendar. Change Status to anything other than Confirmed and the event is deleted.
- **Moving the event in Google Calendar updates the sheet**, within a few seconds:
  - **Same day, new time:** Start Time and Time of Day change to match. Make it all day and Start Time is cleared.
  - **Different day that is Open:** the booking moves. The new day becomes Confirmed with the Venue, Region, Notes and new time, and Notes gets a "Moved from" line. The old day goes back to Open with its cells cleared.
  - **Different day that is Held, Confirmed or Blocked, or outside 2027:** the event goes back to its original day and time, and Notes says why.
- Change the title or location in the sheet (Venue, Region), not in Calendar. Calendar edits to those are overwritten the next time that row changes.
- These events never block dates in the availability sync, since the date is already Confirmed.

Every 15 minutes the sync also checks all of this, so anything it missed catches up by then. To run it on demand, pick `syncConfirmedEvents` and click Run.

## Availability calendar sync

Any event on **SLPC Schedule Cal** (first named SLPC Availability Cal; the script finds it by ID, so it can be renamed) blocks its day in 2027 Calendar. All-day events block every day they cover. A timed event blocks the day it starts, plus the next day if it runs past midnight.

- **Open** dates with an event become **Blocked**. Notes gets a line starting `[Availability cal]` with the event title.
- Delete the event and the date goes back to **Open** at the next sync, and that Notes line is removed. Only dates the sync blocked are reopened. Dates you block by hand stay blocked.
- **Held** and **Confirmed** dates are never changed, even if an event lands on them.

**Turn it on once:** in the script editor, pick `installSync` from the function menu and click Run. Approve the calendar and trigger permissions. It adds the Start Time column if it is missing, runs a sync right away, then every 15 minutes, and sets up the triggers that react to sheet edits and calendar changes within seconds. If Google refuses the calendar trigger (it sometimes does for secondary calendars), the log says so and the script checks the calendar every 5 minutes instead, so moves in Calendar reach the sheet within 5 minutes. The log lists what it blocked and which events it made. Run `installSync` again after any update that asks for new permissions. To sync on demand, run `syncAvailability`. To check it is scheduled, click the alarm clock icon (Triggers) in the left sidebar.

### Changing the sheet's layout

The script finds columns in 2027 Calendar by the header names in row 1, so you can add, move or resize columns. Date must stay in column A. Do not rename these headers: Status, Time of Day, Venue, Region, Notes, Start Time. If one goes missing the sync stops with an error naming it instead of writing in the wrong place.
