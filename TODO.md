# To do later

Notes for after the build steps in CLAUDE.md. Not started. (Done since: removing the Supabase build in
step 6; long lists fold away on the admin and bonuses pages.)

1. **First real deploy and phone check** (SPEC 11, items 2-4): deploy to a fresh Cloudflare account
   following the README, load `samples/`, and do the airplane-mode test on a real iPhone and Android.
2. **Add scorers from the admin page** (scouters can already be added there), or reorganize the staff
   pages into a better menu structure.
   - This reverses a current decision: CLAUDE.md says scorers are added only with SQL, and SPEC 8.1
     says the security tests check that no route can change `scorers`.
   - Decided (2026-12-21): only admins add scorers; an admin can remove themself; no super admin;
     no new change log (only claims keep a history, as now). Guard instead: the server refuses to
     remove or demote the last admin.
   - Then update CLAUDE.md, SPEC 5.3 and 5.7, and `security.test.ts` together.
