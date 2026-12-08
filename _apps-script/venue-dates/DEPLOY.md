# 2027 Venue Date Requests: deploy guide

Three files make up the Apps Script project. They sit in `_apps-script/`, which GitHub Pages does not publish.

- `Code.gs`: the server. Reads only Date (A) and Status (D). Writes only to the Requests tab.
- `Index.html`: the page venues see.
- `appsscript.json`: time zone, permissions and web app settings.

`venues.html` at the site root is the public page on secondlinepleasure.club. It wraps the app.

## Which Google account

Do all of this signed in as **aaron@secondlinepleasure.club**. The app runs as whoever deploys it, so:

- Request emails go to aaron@secondlinepleasure.club and are sent from that same account. They do not come from a gmail.com address.
- Hitting Reply on a request email goes straight to the venue. The script sets their email as the reply-to address.

If the sheet belongs to a different account, such as a gmail.com one, share it with aaron@secondlinepleasure.club as **Editor** first. Use the Share button. Never use "Anyone with the link" and never use "Publish to web". The sheet stays private. Only the script reads it.

## Steps

1. Open https://script.google.com as aaron@secondlinepleasure.club. Click **New project** and name it `SLPC 2027 Date Requests`.
2. Click the gear icon (Project Settings). Tick **Show "appsscript.json" manifest file in editor**.
3. Back in the Editor:
   - Replace everything in `Code.gs` with this folder's `Code.gs`.
   - Open `appsscript.json` and replace it with this folder's `appsscript.json`.
   - Click **+** next to Files, choose **HTML** and name it `Index`. Paste in `Index.html`.
   - Save.
4. Pick `testRead` from the function menu and click **Run**. Google asks for two permissions: see and edit spreadsheets, and send email as you. Allow them. The log shows 365 days and a count for each status.
5. Run `testSubmit`. It adds a row marked "TEST Venue (delete me)" to a new **Requests** tab and sends two emails to aaron@secondlinepleasure.club: the request notice and the copy a venue would get. Check all three arrived, then delete the test row.
6. Click **Deploy**, then **New deployment**. Choose type **Web app**.
   - Execute as: **Me (aaron@secondlinepleasure.club)**
   - Who has access: **Anyone**
   - Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.
7. In `venues.html`, replace `PASTE_WEB_APP_URL_HERE` with that URL. Commit and push. The page goes live at https://secondlinepleasure.club/venues.html.
8. On your phone, open that page, pick two dates and send a real request. Check the Requests tab and your inbox.

## Updating later

After you change the code, open **Deploy**, then **Manage deployments**. Click the pencil and set **Version** to **New version**, then Deploy. That keeps the same URL. Choosing New deployment instead creates a new URL, and you would have to paste it into `venues.html` again.

## What each permission covers

| Permission | Why |
|---|---|
| See, edit, create spreadsheets | Read Date and Status, and append to Requests. Google has no read-only scope that also allows appending. The code never writes to 2027 Calendar. |
| Send email as you | One notice to aaron@secondlinepleasure.club per request, plus one confirmation to the venue. |

"Anyone" on the deployment means anyone can load the page. It does not give anyone access to the sheet. Visitors only ever receive what `getCalendar()` and `submitRequest()` return.

## How the requirements are met

- **Date and status only.** `readCalendar_()` reads column A and column D in two separate calls and returns `{d, s}` pairs. Columns E to H are never read, so they cannot be in any response.
- **Requests never touch the calendar.** `submitRequest()` only calls `appendRow` on the Requests tab. Before saving, it re-reads the calendar and refuses dates that are no longer Open or Held.
- **Within a minute.** The server caches the calendar for 45 seconds. Open pages refresh it every 60 seconds.
- **Abuse limits.** A hidden honeypot field catches bots. Submissions are capped at 30 an hour across all visitors and 15 dates per request. Values that start with `=`, `+`, `-` or `@` are stored as text, so a submission cannot run a formula in your sheet.
- **Venue confirmation.** The venue gets a copy listing their dates and answers, with replies going to aaron@secondlinepleasure.club. It leaves out the notes box, so nobody can use it to send their own message from your account. Each address gets at most one confirmation an hour.
- **Mail quota.** Each request sends two emails. A Workspace account can send 1,500 recipients a day, so the 30 an hour cap keeps you well under. If an email fails, the row is still saved.

## Moving a date to Held or Confirmed

Change column D in 2027 Calendar by hand, as you do now. Live pages show the change within a minute.
