# Importing from Google Takeout

Move your Google data into Open Workspace with a [Google Takeout](https://takeout.google.com)
export. Six products can be imported:

| Google product | Goes to | Import screen |
| --- | --- | --- |
| Gmail | Mail | Settings → Import → Google Takeout (.zip) |
| Drive | Drive | Settings → Import → Google Takeout: Calendar, Contacts, Drive |
| Calendar | Calendar | Settings → Import → Google Takeout: Calendar, Contacts, Drive |
| Contacts | Contacts | Settings → Import → Google Takeout: Calendar, Contacts, Drive |
| Keep | Keep | Settings → Import → Google Takeout: Calendar, Contacts, Drive |
| Tasks | Tasks | Settings → Import → Google Takeout: Calendar, Contacts, Drive |

This page is the overview for all six. [import.md](import.md) has the detailed
Calendar, Contacts and Drive behaviour and limits.

## Exporting from Google

1. Open [Google Takeout](https://takeout.google.com) and choose **Deselect all**.
2. Tick the products you want: **Mail**, **Drive**, **Calendar**, **Contacts**,
   **Keep** and/or **Tasks**. You can tick several and export once.
   - **Mail**: all mail, or only some labels. The export is an `.mbox` file.
   - **Drive**: Google Docs, Sheets and Slides are exported as `.docx`, `.xlsx`
     and `.pptx`. Files shared with you and shortcuts are not in the export.
   - **Calendar**: one `.ics` file per calendar.
   - **Contacts**: a `.vcf` file. (A Google CSV from contacts.google.com →
     Export also works.)
   - **Keep**: one `.json` file per note, plus any note images.
   - **Tasks**: a `.json` file with your lists and tasks.
3. Choose **Export once**, `.zip` format, and a part size. Large exports are
   split into several zip files.
4. When Google emails you, **download every part**. Parts can be imported
   together or one at a time.

## Importing

1. In Open Workspace, open **Settings → Import**.
2. For mail, use the **Google Takeout (.zip)** card and pick the zip (or the
   `.mbox` inside it).
3. For everything else, use the **Google Takeout: Calendar, Contacts, Drive**
   card and pick all the zip parts. Plain `.ics`, `.vcf`, `.csv` and `.json`
   files from an unzipped export are accepted too. A card appears for each
   kind of data found in the files.
4. Use **Preview** where offered: it reads and counts, and sends nothing.
5. Start the import and **keep the tab open** until it finishes. Closing the
   tab stops the import; pick the same files again to continue — items that
   were already imported are recognised and skipped, never added twice.

Imports always go into **your own account**. There is no way to import into
someone else's account, and an administrator cannot import on your behalf.
Calendar, Drive, Keep and Tasks must be switched on for you (Keep and Tasks
are off by default; an administrator enables them). If a module is off, its
import is refused.

## What is transferred, per product

### Gmail

Transferred: messages with their attachments, dates, read/unread state, and
optionally folders created from Gmail labels. Spam and trash can be skipped.
Messages already in the mailbox are skipped, so re-running is safe.

Not transferred: filters, blocked addresses, signatures, settings, and
scheduled (send-later) messages as scheduled sends. A single message over
24 MB is skipped and counted.

### Drive

Transferred: files and folders, recreated inside a new `Google Drive (date)`
folder, the top of My Drive, or a folder you pick. Google Docs, Sheets and
Slides arrive as the Office files Google exported. A file with the same name
and size in the target folder is skipped.

Not transferred: sharing and permissions, version history, comments,
suggested edits, file dates, shortcuts, and the `.json` side files Google
adds. Details and limits: [import.md](import.md#drive).

### Calendar

Transferred: events, including recurring series and their exceptions,
guests, locations, descriptions and one reminder per event. Each Google
calendar becomes a color; calendar names are not kept. No invitations or
emails are ever sent, and already-imported events are skipped.

Not transferred: attachments, categories, visibility, free/busy status,
guest replies, and more than the smallest reminder. Some recurrence rules
Open Workspace cannot repeat (for example yearly, or every two weeks) import
as a single event on the first date and are counted as simplified. Details:
[import.md](import.md#calendar).

### Contacts

Transferred: names, email addresses (one contact per address), phone
numbers, postal addresses, organization, title, birthday, notes, and
optionally photos. Contacts without an email address are not imported.

Not transferred: groups, websites, chat handles, relations, nicknames and
custom fields. Details: [import.md](import.md#contacts).

### Keep

Transferred: title, text (checklists arrive as markdown checkbox lines), color (mapped to
the nearest of the six Keep colors here), pinned, archived and trashed
state, labels, and the original creation and edit times. Archived and
trashed notes can be left out with the checkboxes on the card; by default
they are imported and keep their state.

Not transferred: **attachments and images** (the image files in the export
are ignored), reminders, collaborators and sharing, and note history. A note
with the same title, text and creation time as one already in Keep is
skipped.

### Tasks

Transferred: lists (including empty ones), task titles, notes, due dates,
completed state, and subtasks with their done state. Completed tasks can be
left out with the checkbox on the card; by default they are imported as
completed.

Not transferred: **stars** (the export does not contain them, so imported
tasks are never starred), task links and attachments, repeat settings, and
the time of day of a due date. A task with the same list, title and due date
as one already in Tasks is skipped.

## Limits

| Item | Limit |
| --- | --- |
| Calendar, contacts, Keep or Tasks text file | 64 MB each |
| Gmail message | 24 MB; larger messages are skipped |
| Drive files per import | 200,000 |
| Keep note | Title 200 characters, text 20,000, 20 labels of 40 characters; longer text is cut |
| Tasks per user | 10,000 tasks in 100 lists; tasks past the limit are skipped and counted |
| Task | Title 300 characters, notes 4,000, 100 subtasks |

Calendar, Contacts and Drive have more limits; see
[import.md](import.md#limits). On Cloudflare's free plan, very large imports
can also hit the daily request limits — import in smaller parts and resume
the next day; nothing is duplicated.

## Security

- **Files are read in your browser.** The zip is opened locally; only the
  parsed events, contacts, notes and tasks, the mail messages, and the Drive
  files themselves are uploaded to your Open Workspace server. Nothing is
  sent to Google or anywhere else.
- **Zip entries never become paths.** Entry names are treated as labels and
  item names only. Names with `..`, absolute paths or control characters are
  rejected, and links (symlinks) and encrypted entries are skipped, so a
  crafted archive cannot write outside the import (no zip slip).
- **Drive uploads are scanned** like any other upload, according to the
  server's antivirus settings (see [scanning.md](scanning.md)). HTML, SVG,
  XML, scripts and unknown types are stored as plain downloads, never run.
- **Links in imported content are never opened.** Calendar descriptions,
  contact notes and similar text are stored as plain text.
- Imports require your signed-in session, are checked against cross-site
  request forgery, and can only write to your own account.

A Takeout export contains a copy of your Google data. Keep the zip files
somewhere safe, and delete them when the import is done.

## Troubleshooting

| Problem | Cause | Fix |
| --- | --- | --- |
| No card appears for a product | The export does not contain it, or a zip part is missing | Check the export in Takeout; pick all parts |
| "Module is disabled" / import refused | Calendar, Drive, Keep or Tasks is off for your account | Ask an administrator to turn it on |
| Import stops partway | Tab closed, connection lost, or a rate limit | Pick the same files again; finished items are skipped |
| Notes or tasks missing after import | They are archived, trashed or completed, or were duplicates | Check the Archive, Trash and completed views; see the skipped count |
| Keep images missing | Attachments are not imported | Download them from the export and add them by hand |
| "Too many requests" | Server rate limit | Wait a few minutes, then pick the same files again |
