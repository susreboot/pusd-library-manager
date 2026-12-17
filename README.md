# PUSD Library Manager

A library system for a correctional facility library, run by **inmate library clerks** on one locked-down kiosk PC.
It tracks books by **ISBN**, patrons by **ID number**, and who has what.

It works like the WLGOS Student Calendar:

- It runs **fully offline**: no internet, no cloud accounts, and nothing to `npm install`.
- It's **locked to the kiosk PC**: no other device can reach it, even if the PC is plugged into a network.
- The PC runs in **Windows kiosk mode**: Edge opens full screen and can only show the library app.

| Who | Account | What they can do |
|---|---|---|
| **Clerks** (inmate library workers) | Clerk | Run the library: check books out and in, renew, add and edit books, add and remove patrons, mark books lost or damaged, view overdue lists and statistics |
| **Supervisors** (IT or civilian staff) | Supervisor | Everything clerks can do, plus: manage accounts, settings, the audit log, backups, spreadsheet import and export, reading history, and allowing a checkout over a patron's limit |
| **Override PIN** (kept by a manager) | — | Only manages accounts: unlock an account, reset a forgotten supervisor PIN |

**First login:** username `admin`, PIN `12345678`. The setup script makes you change it; the app won't do anything else until it's changed.

## What it does

**Desk** (the main screen)
- **Check out:** type the patron's ID number (or name), then the book's **ISBN** (or part of the title).
  If the ISBN isn't in the catalog yet, the clerk can add the book on the spot and it's checked out straight away.
- **Return:** type the ISBN or title. If more than one person has that book, choose who is returning it.
  Tick **Returned damaged** to take the copy off the shelf. Books can also be returned from the patron's card.
- **Look up a book:** how many copies are available and where it's shelved.
- Shows today's numbers: books out, overdue, due today, checked out and returned today.
- Keyboard shortcuts: **F2** check out, **F3** return, **F4** search books.

**ISBNs**
- Type the 10- or 13-digit ISBN from the back cover or the copyright page. Dashes and spaces don't matter.
- The ISBN-10 and ISBN-13 of the same book find the same record.
- A mistyped ISBN is caught by its check digit ("not valid, check that it was typed correctly").
- Books with no ISBN (older or donated books) are added with the ISBN left blank and found by title.
- Each book is one record with a number of **copies**. Copies of the same book are interchangeable.

**Borrowing rules** (Settings, supervisors)
- Loan period (default 14 days), books per patron (default 3), renewals (default 1).
- **No fines.** Overdue books are flagged, and a patron with overdue books can't borrow more
  (by default at 1 overdue book; set it to 0 to never block).
- Only a supervisor can allow a checkout over the limit, and must give a reason (saved in the audit log).
- Clerks can't renew an overdue book or renew past the limit; supervisors can.
- A supervisor can give one patron a different personal limit.

**Lost and damaged books**
- **Lost** (on a loan): closes the loan and takes the copy off the shelf.
- **Returned damaged:** takes the copy off the shelf.
- The book keeps a count of lost and damaged copies. To add copies back, change **Copies on hand**.

**Reports**: overdue books grouped by housing unit, checkouts by month, most borrowed, by category, and collection totals. All on screen (there's no printer).

---

## Security

Clerks are inmates, so the app and the PC are set up on the assumption that someone will try to get around them.

**The app**
- Every person has their **own account and PIN**. Clerk PINs are 6–8 digits; supervisor PINs are 8–12.
  Easy PINs (`111111`, `123456`) are refused.
- New accounts and reset PINs must be changed by their owner at first login, so a supervisor never knows a clerk's PIN.
- **5 wrong PINs lock the account for 15 minutes.** Supervisors (or the override PIN) can unlock it early.
  A supervisor is told how many failed attempts there were on their account since their last login.
- Unknown usernames get the same "Username or PIN is incorrect" message, so nobody can find out which accounts exist.
- **Logs out after 5 minutes** without use (Settings). Edge also restarts after 10 idle minutes.
- One login per account at a time.
- **Audit log:** every login, failed login, checkout, return, renewal, edit, deletion, import, restore and settings change,
  with who did it and when. Supervisors can search it (Audit log). It can't be changed from the app.
- **Reading history is private:** clerks see only what a patron has out now. Only supervisors see past loans.
- Text typed into the app can't run as code (strict Content Security Policy, everything escaped),
  and exported spreadsheets can't run formulas typed in by a clerk.
- Books and patrons can't be deleted while they have books checked out. Accounts are never deleted, only deactivated (so the audit log always names a real account), and there is always at least one active supervisor.

**The PC** (set by the setup script)
- **Kiosk mode:** a kiosk account signs in automatically and Edge opens full screen. There's no desktop, Start menu or taskbar.
- **Edge can only open the library app.** Other websites, `edge://` settings pages, downloads, file open/save dialogs, printing
  ("Save as PDF" is a common way out of a kiosk), developer tools, extensions, InPrivate and guest windows are all blocked.
- Accessibility shortcut pop-ups (press Shift 5 times, and so on) are turned off for the kiosk account; they link to Settings.
- The app folder is read-only for everyone but administrators, and the **data folder** (patrons, accounts, audit log) is
  administrators-only.
- The server only listens on the PC itself (`127.0.0.1`), and refuses anything else.
- Optional: `-BlockUsbStorage` turns off USB drives.

**Still up to the facility**
- Set a **BIOS/UEFI password** and turn off booting from USB, so nobody can start the PC from a USB stick.
- Keep the Windows **administrator password** away from inmates, and don't sign in as an administrator in front of them.
- Keep the PC **offline** (the setup script offers to turn off the network adapters).
- Check the **audit log** regularly, and deactivate a clerk's account as soon as they stop working in the library.

---

## Setting up the kiosk PC (Windows 11)

One PowerShell script does the whole setup. **The PC doesn't need internet** if you bring the Node.js installer on a USB stick.

**You need:**
- Windows 11 **Pro, Enterprise or Education**, version 22H2 or newer (Home has no kiosk mode).
- A USB stick with:
  - this app (GitHub → **Code → Download ZIP**, then unzip it onto the stick), and
  - the **Node.js LTS Windows installer** (`node-v…-x64.msi` from [nodejs.org](https://nodejs.org), downloaded on another PC).
    Put it in the app folder or at the top of the stick.

### 1. Update Windows (if you can)
If the PC can go online once, go to **Settings → Windows Update** and install everything first.
Otherwise skip this; facility IT may already manage updates.

### 2. Copy the app onto the PC
Copy the app folder from the USB stick anywhere, for example your Downloads folder. (Running it straight from the stick also works.)

### 3. Run the setup script
Sign in as an administrator. Right-click Start → **Terminal (Admin)**, go to the app folder, and run:
```powershell
powershell -ExecutionPolicy Bypass -File .\windows\setup.ps1
```

It takes a few minutes and asks for: the **supervisor PIN** (8–12 digits), the supervisor's name, the library and facility
names, whether the **time zone** is right, and to confirm you've written down the **override PIN**. It then:

1. Checks the PC can run a kiosk
2. Copies the app to `C:\PUSD-Library` and locks the folder so only administrators can change it
3. Installs **Node.js** from the `.msi` it finds on a USB stick, in the app folder or in Downloads
   (or downloads it from nodejs.org if the PC happens to be online)
4. Sets the library server to start automatically with Windows and restart itself if it stops, and locks the data folder
5. Sets up the **supervisor account** (username `admin`) so the default PIN is never left in place
6. Sets the **time zone**, and syncs the clock if the PC is online
7. Stops the PC sleeping (the screen turns off after 30 minutes and wakes with a key press)
8. Turns off **Windows Update** (automatic updates and update restarts)
9. **Locks down Edge and Windows** (see [Security](#security))
10. Turns on **kiosk mode**: a kiosk account signs in automatically and opens the library app full screen
11. Shows the **override PIN** once, waits until you confirm it's written down, then deletes it from the PC

Finally it offers to turn off the network adapters and restart. After the restart the PC goes straight to the library login.

Running the script again is safe: it skips what's already done, keeps all library data and PINs,
and is how you install an updated version of the app.

**Options**

| Option | What it does |
|---|---|
| `-TimeZone "Eastern Standard Time"` | Set the time zone without being asked (list: `Get-TimeZone -ListAvailable`) |
| `-Port 8080` | Use a different port if 3000 is taken |
| `-SkipWindowsUpdate` | Leave Windows Update settings alone (for example, if facility IT manages updates) |
| `-BlockUsbStorage` | Turn off USB storage drives for everyone, administrators included |
| `-SkipKiosk` | Set up everything except kiosk mode and the lockdown, for trying it on your own PC. **Not for inmate use.** |

### 4. Add the clerks
Log in as `admin`. Open **Accounts → + Add account** for each library worker: name, a username, role **Clerk**, and a starting PIN.
Tell them the starting PIN; they choose their own PIN the first time they log in.

### 5. Load the catalog and the patrons
Type books in one at a time (**Books → + Add book**, or from the Desk), or load them from a spreadsheet: see [Importing from a spreadsheet](#importing-from-a-spreadsheet).

---

## Day to day

1. A clerk logs in with their username and PIN.
2. **Check out:** type the patron's ID and press Enter. Then type the book's ISBN (or title) and press Enter.
3. **Return:** type the ISBN (or title) in the Return box and press Enter. Choose the patron if asked.
4. **Log out** when done. (The app logs out by itself after 5 minutes.)

New patrons: **Patrons → + Add patron**. Patrons who are released or transferred: set them to **Inactive**
(keeps their record) or **Remove** them (only when they have nothing checked out).

## Importing from a spreadsheet
Supervisors can load books and patrons from CSV files (Excel: **File → Save As → CSV UTF-8**).
Examples are in the `templates` folder.

The browser never opens files (that would be a way out of the kiosk), so the file goes into a folder first:

1. Sign in to Windows as an administrator (**Ctrl + Alt + Del**) and copy the CSV file into `C:\PUSD-Library\data\import\`.
2. Sign back in to the kiosk, log in as a supervisor and go to **Settings → Import from spreadsheet**.
3. Choose **Books** or **Patrons** for the file, click **Preview** to see what would happen, then **Import**.

**Books** columns (only *Title* is required; the names can vary, for example *Genre* for *Category*):
`Title, Author, ISBN, Category, Copies, Call number, Publisher, Year, Notes`
- A row whose ISBN (or title and author, when there's no ISBN) is already in the catalog **adds its copies** to that book.
- *Copies* defaults to 1. Rows with a mistyped ISBN are skipped and listed.

**Patrons** columns: `ID number, Last name, First name, Housing, Status, Notes`
- A single *Name* column also works ("Doe, John" or "John Doe").
- A patron whose ID number is already there is **updated** (for example, a new housing unit). Use this to load a roster export.
- *Status* `inactive`, `released` or `transferred` marks them inactive.

## Backups and exports
- **Automatic backup** every day to `C:\PUSD-Library\data\backups\`; the last 30 are kept.
  **Settings → Back up now** makes one straight away.
- **Restore:** **Settings → Backups → Restore** next to a backup. It replaces all books, patrons and loans;
  a safety backup of the current data is made first. Accounts, PINs and the audit log are not changed.
- **Export to CSV** (books, patrons, all loans, overdue): **Settings → Export**. Files go to `C:\PUSD-Library\data\export\`.
- To copy backups or exports off the PC, sign in to Windows as an administrator and copy them from those folders.
  Keep a copy somewhere other than the kiosk PC, for example once a month.
- **Reading history:** **Settings → Delete old reading history** removes returned loans from before a date.

What's in `C:\PUSD-Library\data\`:
- `books.json`, `patrons.json`, `loans.json`: the library
- `staff.json`: accounts (PINs stored hashed, never in plain text)
- `config.json`: settings and the override PIN (hashed)
- `audit\YYYY-MM.jsonl`: the audit log, one file per month
- `backups\`, `import\`, `export\`, and `*.bak` (the copy before the last save)

Copying the whole `data` folder (with the server stopped) is a full backup, accounts and audit log included.

## Forgotten PINs and locked accounts
- **A clerk forgot their PIN, or is locked out:** a supervisor opens **Accounts**, clicks the clerk, and sets a new
  starting PIN (or clicks **Unlock account**).
- **A supervisor forgot their PIN, or is locked out:** another supervisor can reset it. Otherwise, on the login screen
  click **Use override PIN** and enter it. The override login can only manage accounts.
- **Lost the override PIN too?** Sign in to Windows as an administrator, right-click
  `C:\PUSD-Library\windows\new-override-pin.bat` → **Run as administrator**. It makes a new override PIN and shows it.
  Write it down and delete `data\OVERRIDE-PIN.txt`. The old override PIN stops working.

Each override login is recorded in the audit log.

## Maintenance
- **Get out of kiosk mode:** press **Ctrl + Alt + Del** and sign in as an administrator.
- **Turn kiosk mode and the Edge lockdown off** (the PC signs in normally again; **don't leave it like this for inmates**):
  ```powershell
  powershell -ExecutionPolicy Bypass -File C:\PUSD-Library\windows\remove-kiosk.ps1
  ```
  Run `setup.ps1` again to lock it back down.
- **Install an update:** copy the new version of the app onto the PC and run its `windows\setup.ps1`. Data is kept.
- **Check the clock** once a month against a phone: due dates depend on it. Fix it as an administrator:
  ```powershell
  Set-Date -Date "2026-12-17 09:30"
  ```
- **Turn the network back on:** `Get-NetAdapter | Enable-NetAdapter`
- **Turn USB drives back on** (if you used `-BlockUsbStorage`):
  ```powershell
  Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\USBSTOR' -Name Start -Value 3
  ```

## Troubleshooting
| Problem | Fix |
|---|---|
| Kiosk says "Still waiting for the library server" | The server isn't running. Sign in as an administrator, open Task Scheduler and run **PUSD Library Manager**, or run `C:\PUSD-Library\start.bat` to see the error |
| Setup can't find Node.js | Put the Node.js LTS `.msi` in the app folder or at the top of the USB stick, and run setup again |
| Port 3000 already in use | Run `setup.ps1 -Port 8080` |
| Setup says kiosk mode couldn't be turned on | Settings → Accounts → Other users → Kiosk: Microsoft Edge, "As a digital sign or interactive display", URL `file:///C:/PUSD-Library/public/kiosk-start.html?port=3000` |
| Due dates are wrong | Fix the PC's clock (see Maintenance) |
| "This account is locked" | Wait 15 minutes, or have a supervisor unlock it (Accounts) |

## Removing it
```powershell
powershell -ExecutionPolicy Bypass -File C:\PUSD-Library\windows\remove-kiosk.ps1
```
```powershell
powershell -ExecutionPolicy Bypass -File C:\PUSD-Library\windows\uninstall-service.ps1
```
The `data` folder is left in place; delete `C:\PUSD-Library` yourself once you've kept a backup.

## For developers
- `server.js` is the whole server: Node.js 18 or newer, built-in modules only. Data is JSON files in `data/`.
- `public/` is the app (plain HTML, CSS and JavaScript; no build step).
- Run it locally with `node server.js` (or `start.bat`) and open `http://localhost:3000/`.
- Tests: `node --test test/*.test.js` (starts a server on a spare port with a throwaway data folder).
