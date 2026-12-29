# Admin guide

How to run a rally with this app, from setting it up to printing the results. It is written for rally
admins, not developers. For installing the app itself, see the [README](../README.md).

Contents:
1. [Who does what](#1-who-does-what)
2. [Signing in](#2-signing-in)
3. [Before the rally: set up the event](#3-before-the-rally-set-up-the-event)
4. [Before the rally: bonuses and combos](#4-before-the-rally-bonuses-and-combos)
5. [Before the rally: reference photos and scouters](#5-before-the-rally-reference-photos-and-scouters)
6. [Before the rally: riders and their links](#6-before-the-rally-riders-and-their-links)
7. [Rally day: reviewing claims](#7-rally-day-reviewing-claims)
8. [Rally day: keeping an eye on things](#8-rally-day-keeping-an-eye-on-things)
9. [After the rally](#9-after-the-rally)
10. [How the score is worked out](#10-how-the-score-is-worked-out)
11. [Problems and fixes](#11-problems-and-fixes)
12. [Starting over](#12-starting-over)
13. [Checklist](#13-checklist)

---

## 1. Who does what

| Person | Signs in with | Uses | Can |
|---|---|---|---|
| **Rider** | Nothing. A personal link opens their page. | `rider.html` | Send a photo for each bonus, see what they sent and (if you allow it) their score. |
| **Scorer** | Their email (a code is emailed to them) | Review, Activity, Leader board | Approve or deny claims, add claims for riders, print rider summaries. |
| **Admin** | Their email (a code is emailed to them) | Everything a scorer uses, plus Admin and Bonuses | Set up the event, riders, bonuses, combos, scouters and reference photos. |
| **Scouter** | Their email (a code is emailed to them) | Scout | Before the rally: send photos of each bonus for you to pick the reference photo from. |

Pages (add them to the end of the site address, for example `https://app.snafurally.com/staff/admin.html`).
The home page, `https://app.snafurally.com/`, shows the rally picture, tells riders to use their
personal link, and links to the leader board and every staff page:

| Page | Who | What it is for |
|---|---|---|
| `staff/` | All staff | The staff menu: the rally picture and links to the staff pages below |
| `staff/admin.html` | Admins | Event settings, riders and their links, scouters, deleting data |
| `staff/bonuses.html` | Admins | Bonuses, combos, reference photos, scouter photos to review |
| `staff/scorer.html` | Scorers and admins | Reviewing claims (the **Review** link) |
| `staff/activity.html` | Scorers and admins | Who has opened their link, the claim feed, staff sign-ins |
| `leaderboard.html` | Anyone | The rider leader board |
| `staff/scout.html` | Scouters | Taking reference photos before the rally |
| `rider.html?t=...` | One rider | That rider's own page (the link is their key) |

If someone opens an address that does not exist (most often a rider link that was cut short when it
was copied), the app sends them to the home page with a message saying so, instead of an error page.
Their rider link is never shown in the address there.

---

## 2. Signing in

1. Open any staff page (for example `staff/admin.html`). A Cloudflare sign-in page comes up.
2. Type your email and tap the button to get a code. (If Google sign-in is turned on, you can use that
   instead.)
3. Cloudflare emails you a short code. Type it on the sign-in page. The code works on any device, so
   you can read the email on your phone and sign in on a laptop.

You stay signed in on that browser for a week, or until you tap **Sign out** in the menu bar. Sign in
the day before the rally on the device you will use, so there is no waiting for an email on the day.

**Adding scorers and admins.** Admin page -> **Scorers and admins** card:
- **Add scorer**: their email. Tick **Admin** to let them use the Admin and Bonuses pages too.
- **Make admin** / **Make scorer only** changes what they can do.
- **Remove** takes them off the list. They can no longer use the staff pages.

Changes work at once, on that person's next page load. You can make yourself a scorer only, or remove
yourself, as long as another admin is left: the app never lets the last admin go. (If every admin is
ever lost anyway, whoever runs the Cloudflare account can add one with SQL; see the README.)

Scouters are on their own list, further down the admin page (section 5).

If the page says your email "is not on the scorer list", it has not been added yet, or was added with
a different spelling.

---

## 3. Before the rally: set up the event

Open **Admin** and fill in the **Event** card, then **Save**:

- **Event name**: shown at the top of every rider page.
- **Attempts allowed per bonus**: how many times a rider may send the same bonus (1 to 10, normally 3).
  A denied attempt still counts. When a rider runs out, their page tells them to see rally staff, and a
  scorer can add the claim for them (section 7).
- **Photos per bonus (scouter photo pool)**: the most photos one bonus can hold for you to choose its
  reference photo from (1 to 20, normally 5). Waiting photos and the approved one count; rejected
  photos do not (section 5).
- **Claims open**: untick it to stop all rider submissions (for example at the finish time). Scorers can
  still review and add claims.
- **Public leader board**: untick to hide the leader board from the public and from riders (the link
  disappears from the landing page and the rider page). Scorers and admins still see it from their
  menu. This is separate from the rider's own score below.
- **Rider page shows**:
  - **Score**: untick to hide each rider's own score from them. It does not change the leader board
    setting above. Untick both if you announce results at a banquet.
  - **Approved / denied and deny reasons**: untick to hide results from riders. They then see every
    bonus they sent as "Received", with no reasons. The server does the hiding, so riders cannot get
    around it.

---

## 4. Before the rally: bonuses and combos

Open **Bonuses** (in the menu bar, admins only).

### Bonus rules
- **Code**: 4 capital letters (`ABCD`) or 3 letters and a digit (`ABC1`). Riders pick bonuses by code,
  so keep them short and distinct. A code cannot be changed later: delete the bonus and add it again.
- **Points**: whole numbers. A **negative** number makes it a **penalty** in percent: `-25` takes 25%
  off the rider's score. Riders never see penalties; only scorers add them (section 7).
- **Order**: the order bonuses appear on the rider page (optional).
- **Description**: what the rider has to photograph. Riders read this, so be specific
  ("Photo of the water wheel with your rally flag").
- **Latitude and longitude** (optional): where the bonus is. Enter both or neither. Either way of
  writing them works:
  - decimal degrees: `31.99015` and `-81.0854` (south and west are negative),
  - degrees and minutes, as GPS units and rally books write them: `N31° 59.409'` and `W081° 05.123'`
    (the ° and ' marks may be left out: `N31 59.409`; the letter may also come last),
  - degrees, minutes and seconds: `N31° 59' 24.5"`.

  They are saved as decimal degrees, so the edit form shows `31.99015` afterwards. Riders, scouters and
  scorers then get an **Open in Maps** link on the bonus.

### Import from a spreadsheet (fastest)
1. In Google Sheets, open the bonus tab and use File -> Download -> Comma-separated values (.csv).
2. On the Bonuses page, open the **Import** tab, choose the file under **Bonuses (Bonus Master)**.
3. The page checks every row first and lists any problems with the spreadsheet row number. Fix them in
   the sheet and choose the file again.
4. When it says "N rows look good", tap **Import**.

Columns it understands: `Bonus ID` (or `code`), `POINTS`, `Name`, `Description`, `Latitude` (or
`lat`), `Longitude` (or `lon`, `lng`), written either way shown above. Only `Bonus ID` and `POINTS` are required: Name, Description and
the location may be blank, or the columns left out. Importing again updates bonuses with the same code
and adds new ones; it does not delete any. A blank Name, Description or location cell **keeps** what the
bonus already has (to clear one, use **Edit** on the bonus).

**Import bonuses before combos.**

### Combos
A combo is a bonus that also counts automatically when a rider has **every** bonus in it approved.
For example ARSN (25 pts) = ABCD + WXYZ.

1. Add the combo as an ordinary bonus first (it needs its own code and points).
2. Either import the combo sheet (`Combo ID`, `Member Bonus ID`, one row per member) on the **Import**
   tab, or open the **Combos** tab, tap **Add combo**, and type the member codes separated by commas
   or spaces.

Importing combos **replaces all combos** with what is in the file. Riders may also send a combo
directly (no photo needed); it never counts twice. Combos of combos are not supported.

### Edit or delete one bonus
On the **Bonuses** tab use **Edit** or **Delete** on its row. A bonus that riders have already claimed
cannot be deleted (the page says so); delete its claims first if you really mean it.

---

## 5. Before the rally: reference photos and scouters

A **reference photo** shows what a bonus should look like. Riders can tap **Show reference photo** on
the bonus, and scorers see it next to the rider's photo when reviewing. Riders only ever see the one
photo you approved, and nothing until you approve one. A reference photo in use can be opened by anyone
who has its link, so do not use photos of people.

Each bonus has a **photo pool**: the photos sent for it, for you to pick the best from. The pool holds
up to **Photos per bonus** photos (Admin -> Event, normally 5): the waiting ones plus the approved one.
Rejecting a photo takes it out of the pool and makes room for another.

There are three ways to fill it.

### Add one yourself
Bonuses tab -> **Edit** -> choose a file under **Reference photo** -> **Save**. This sets the reference
photo straight away. To take one away, tick **Remove the reference photo**.

### Upload many photos at once
Bonuses page -> **Import** tab -> **Bonus photos, many at once**. Name each file starting with its bonus
code, for example `ABCD.jpg`, `abcd-2.jpg` or `ABC1 front.jpg` (capitals do not matter). Choose them
all; the page lists which bonus each file goes to and skips files whose name does not start with a
bonus code (or that are for a combo or a penalty). Tap **Send to the pool**. The photos go into the
pools like scouter photos: **none is approved by itself**. Pick them under **Photos to review**. If a
pool is full, that file is listed with the reason.

### Let scouters collect them
Scouters are volunteers who ride out before the rally and photograph each bonus.

**Add scouters:** Admin page -> **Scouters** card -> **Add scouter** -> their email and name. The app
does not email them: adding them only puts them on the list, so send them a message yourself. Tell them:
- open `staff/scout.html` **on the phone they will take photos with**,
- sign in with the same email you added (Cloudflare emails them a code to type in; with another
  email they get in but see "not on the scouter list"),
- the **Needed** tab lists bonuses that still need a reference photo; tap one, take the photo, add a
  note if it helps (where they stood, what to look for), and tap **Send photo**. They may send more
  than one photo for a bonus, and may send a better one for a bonus that is already **Done**, until its
  pool is full,
- with no signal, the photo stays on screen; tap Send again once back in coverage.

Scouters only see the scout page. On each bonus they see every photo in its pool, with the sender's
name (photos you uploaded show as "Rally admin"), and the reason for their own rejected photos. They
never see riders, claims, emails, or other scouters' rejected photos. Photos stay private (staff only)
until you approve one.

**Review the photos:** Bonuses page -> **Photos to review** (the number in brackets is how many are
waiting). Photos are grouped by bonus; bonuses that still need a reference photo come first. Each card
shows the photo next to the current reference photo (or "None yet").
- **Approve** makes it the bonus's reference photo, the one riders and scorers see. The bonus then
  shows as Done on every scouter's page (within about 30 seconds). The other photos **stay in the
  pool**, so you can change your mind: approve another one later, and the one it replaces goes back
  into the pool. If the bonus already has a photo, you are asked before it is replaced.
- **Reject** needs a reason, which the scouter sees ("Too dark - stand closer to the sign"). It takes
  the photo out of the pool.
- Tick **Show decided photos** to see past decisions.

The page refreshes itself every 30 seconds (not while you are typing a reason), or tap **Refresh**.

**Track progress:** the line under the Bonuses heading says how many bonuses have a reference photo.
On the Bonuses tab, the **Photo status** column says Approved (and how many more are waiting), *n*
waiting, Needed, or not needed (combos and penalties never need one). Tick **Needs a photo only** to see
what is left.

**Scouter leader board:** scouters have their own leader board on the scout page: one point per photo
you approved. The Scouters card on the admin page shows the same counts, plus each scouter's last
sign-in.

### Download reference photos
Bonuses tab:
- **Download all reference photos (.zip)** saves `reference-photos.zip` with one photo per bonus,
  named by bonus code in lower case (`abcd.jpg`). It also holds `not-included.txt`, listing bonuses
  that have no photo yet.
- **Download** next to a single photo saves just that one, with the same name.

Handy for a printed rally book or a backup.

---

## 6. Before the rally: riders and their links

Open **Admin**.

### Add riders
- **Import:** download the rider tab from Google Sheets as CSV (`Rider Number`, `Name`, `Email`) and
  use **Import riders from CSV**. Importing again updates riders with the same number and adds new ones.
  Their links do not change.
- **One at a time:** **Add rider** on the Riders card.

Long lists fold away: tap the count above a list ("40 riders") to hide or show it. The page remembers
your choice. The same works for scouters, and for bonuses and combos on the Bonuses page.

### Send each rider their link
Every rider has a private link (the **open** link in the Riders table). The link is their key: anyone
with it can send bonuses as that rider, so send it only to them.

- **Download links as CSV** gives a spreadsheet of number, name, email and link, ready for a mail merge
  or text messages.
- Ask riders to open the link before the rally and add it to their home screen. The Activity page
  shows who has opened theirs (section 8).

Links are long. If a rider ends up on the home page with "That page does not exist", the link was
cut short when it was copied or typed: send it again, ideally as a tap-able link rather than text to
retype.

**A rider lost their link, or shared it:** tap **New link** on their row. The old link stops working at
once; send them the new one. Their claims are kept.

---

## 7. Rally day: reviewing claims

Open **Review** (`staff/scorer.html`). Riders often send claims late, when they get signal back; that is
normal.

### Pending tab
Claims waiting for a decision, oldest first. The page refreshes every 20 seconds while you are on it.

- Tap the photo or the bonus title to open the claim large, with the **reference photo** beside it.
- **Approve** if it is right.
- **Deny** needs a **reason**, and the rider sees it (unless results are hidden), so write it for them:
  "Flag not visible - send again with the flag in the photo". If they have attempts left, they can try
  again.
- **Cards / Table** switches between big cards and a dense, sortable table (handy at a desk).
- The filter box takes a rider number (exact) or the start of a bonus code.

### Decided tab
The latest 100 decisions. **Revert to pending** undoes a decision, for example to change a deny to an
approve. Every change is recorded with who did it and when.

### Add claim tab
For anything a rider did not send themselves:
- a rider whose phone died, or who ran out of attempts,
- **penalties** (late arrival, missed checkpoint), which only staff can add,
- checkpoint entries.

Pick the rider number, the bonus (penalties included), **Approve now** or **Add as pending**, an
optional note and photo.

---

## 8. Rally day: keeping an eye on things

- **Activity** (`staff/activity.html`): tiles show how many riders opened their link, how many have sent
  a claim, how many claims are waiting, and when the last one came in. The **Riders** tab highlights
  riders who never opened their link (worth a phone call before the start). **Claim activity** is the
  full feed of submissions and decisions. **Staff** shows when each scorer and admin was last seen.
- **Leader board** (`leaderboard.html`): open to anyone, refreshes every 30 seconds. Hidden from the
  public if you turned off **Public leader board** in the Event card (scorers and admins still see it).

---

## 9. After the rally

1. Untick **Claims open** at the finish time (Admin -> Event -> Save).
2. Clear the **Pending** tab so every claim is decided.
3. Add any late penalties with **Add claim**.
4. If you hid scores, results or the public leader board, tick them back on when you announce.
5. Print a **Rider summary** for each rider: Review -> **Rider summary** -> pick the rider -> **Print**. It
   lists every claim in the order sent with its result, the combos that counted, the score, and lines to
   sign. If anything is still pending, the sheet says the score may change.
6. Ask whoever runs the Cloudflare account to save a copy of the database (`npm run export`, on the
   computer that has the app's `deploy.env` file; see the README), and
   download the reference photo zip (Bonuses tab) if you want to keep the photos.
7. If the account was switched to Workers Paid for the rally month, it can go back to Free afterwards.
   Nothing is lost or paused on the free plan.

---

## 10. How the score is worked out

Same rule as the old spreadsheet:

1. Add up the points of every **approved** bonus, plus every combo whose parts are all approved.
2. If the rider has any approved **penalties**, apply only the **worst** one as a percentage.

Example: 160 points with a -25 penalty = 160 x 0.75 = **120**.

Pending and denied claims never count. A bonus counts once, however many times it was sent.

---

## 11. Problems and fixes

| Problem | What to do |
|---|---|
| A rider ends up on the home page with "That page does not exist" | Their link was cut short or mistyped. Send the link from the Riders table again (section 6). |
| Someone lands on the home page with "Please sign in to use the staff pages" | Open the staff page again from the home page and sign in. |
| The home page says "Something went wrong on the server" | Wait a minute and try again. If it keeps happening, tell whoever runs the Cloudflare account. |
| A rider says their link "is not valid" | They have an old link (someone tapped **New link**) or a typo. Send the link from the Riders table again. |
| A rider lost their link or shared it | Admin -> Riders -> **New link**, then send them the new one. |
| A rider "used all attempts" | Check their earlier photos on the Review page. If it should count, add it with **Add claim** -> Approve now. |
| A rider says "No signal" | Their entry stays on screen. Tap **Submit** again once in coverage; it will not be sent twice. Picking the same photo again later is answered "Already received". |
| A rider's photo will not upload | Ask them to try another photo, or to send it to staff another way and add it with **Add claim** (you can attach the photo). |
| The sign-in code does not arrive | Check spam (it comes from Cloudflare). Ask for a new code. If Google sign-in is turned on, use that. |
| "Your sign-in has expired" | Reload the page and sign in again (sessions last a week). |
| "Not on the scorer list" | An admin adds them on Admin -> Scorers and admins, spelled exactly as they type it (section 2). |
| "Not on the scouter list" | Add them on Admin -> Scouters, spelled exactly as they type it. |
| A scouter cannot send a photo: "the most allowed" | That bonus's photo pool is full. Reject the photos you do not want (or raise **Photos per bonus** on the Admin page), and they can send again. |
| The admin or Bonuses page says it is for admins only | You are a scorer, not an admin. Another admin can tap **Make admin** for you (section 2). |
| A bonus cannot be deleted | Riders have claimed it. That is on purpose, so scores are not lost. |
| Everything stops working during the rally | On the Workers Free plan a busy day can hit a daily limit, and the app stops until midnight UTC. Switch the account to Workers Paid for the rally month (section 13). |

---

## 12. Starting over

Admin -> **Delete** card, for testing or for a new event. Pick what to delete, type the phrase it asks
for (for example `DELETE ALL CLAIMS`), and tap the red button. **This cannot be undone.**

| Choice | Deletes | Keeps |
|---|---|---|
| All claims | Every claim and its history | Riders, links, bonuses |
| All riders | Every rider, their links and claims | Bonuses |
| All bonuses | Every bonus, combo, claim and scouter photo record | Riders |
| All combos | Which bonuses make up each combo | The combo bonuses themselves |

Photo files stay in the R2 photo bucket; whoever runs the Cloudflare account can empty it if needed.

A good order for a test run: set up everything, have a few people try it, then **Delete -> All claims**
before the real event. Riders, links and bonuses stay as they are.

---

## 13. Checklist

**Weeks before**
- [ ] Cloudflare account on Workers Paid for the rally month
- [ ] Scorers and admins added on the admin page (section 2)
- [ ] Event name, attempts, rider page settings saved (section 3)
- [ ] Bonuses imported, then combos (section 4)
- [ ] Scouters added and told how to use the scout page (section 5)
- [ ] Every bonus has a reference photo, or you are happy without one (Bonuses -> Needs a photo only)

**Days before**
- [ ] Riders imported; links downloaded and sent (section 6)
- [ ] A test claim sent and approved, then **Delete -> All claims** (section 12)
- [ ] Activity -> Riders checked: chase riders who never opened their link
- [ ] Every scorer and admin signed in on the device they will use (the sign-in lasts a week)

**Rally day**
- [ ] **Claims open** is ticked
- [ ] Riders told: with no signal, take the photo anyway and submit when back in coverage; tapping
      Submit twice is fine
- [ ] Review page open, Pending tab watched

**Finish**
- [ ] **Claims open** unticked
- [ ] Pending tab empty, penalties added
- [ ] Scores and results shown again (if hidden)
- [ ] Rider summaries printed, leader board announced
- [ ] Database exported, reference photo zip downloaded (section 9)
