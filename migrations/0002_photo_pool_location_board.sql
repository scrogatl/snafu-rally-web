-- SPDX-License-Identifier: GPL-3.0-or-later
-- SNAFU Rally: photo pool, bonus location, public leader board switch (SPEC 4.4, 12.1).
-- Never edit this file once it has been applied; later changes go in 0003_... files.

-- Most photos one bonus may hold in its pool (waiting plus the approved one).
alter table settings add column max_ref_photos integer not null default 5
  check (max_ref_photos between 1 and 20);
-- The public leader board, apart from whether riders see their own score.
alter table settings add column public_leaderboard integer not null default 1
  check (public_leaderboard in (0, 1));

-- Bonus location in decimal degrees (both or neither; the Worker checks the pair).
alter table bonuses add column lat real check (lat is null or (lat between -90 and 90));
alter table bonuses add column lon real check (lon is null or (lon between -180 and 180));

-- A scouter may now send several photos for one bonus.
drop index ref_candidates_one_pending;

-- Photos stay in the pool when another one is chosen: a replaced or removed approved photo goes
-- back to waiting, so the admin can pick it again. Waiting photos are never closed by this.
drop trigger bonuses_ref_photo_changed;
create trigger bonuses_ref_photo_changed
after update of ref_photo_path on bonuses
when old.ref_photo_path is not new.ref_photo_path
begin
  update ref_candidates
     set status = 'pending',
         decided_by = null,
         decided_at = null,
         reason = null
   where bonus_code = new.code
     and status = 'approved'
     and ref_path is not new.ref_photo_path;
end;

-- Photos closed under the old rule (another photo was chosen) go back into the pool.
update ref_candidates
   set status = 'pending', decided_by = null, decided_at = null, reason = null
 where status = 'closed';
