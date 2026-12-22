# To do later

Notes for after the build steps in CLAUDE.md. Not started.

1. **Remove what is left of Supabase.** `supabase/`, `netlify.toml`, `scripts/write-config.mjs`, the
   old tests, and any Supabase mention in README, SPEC or the pages (build step 6 covers part of this).
2. **Collapse long lists.** On `staff/admin.html` (riders) and `staff/bonuses.html` (bonuses), let a
   long list be collapsed and expanded, so the page is usable with 40 riders and many bonuses.
3. **Add scorers from the admin page** (scouters can already be added there), or reorganize the staff
   pages into a better menu structure.
   - This reverses a current decision: CLAUDE.md says scorers are added only with SQL, and SPEC 8.1
     says the security tests check that no route can change `scorers`. Decide first: admins only,
     can an admin remove another admin, can an admin remove themself, and is it written to the audit log.
     Then update CLAUDE.md, SPEC 5.3 and 5.7, and `security.test.ts` together.
