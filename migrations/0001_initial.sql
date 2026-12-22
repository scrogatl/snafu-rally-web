-- SPDX-License-Identifier: GPL-3.0-or-later
-- SNAFU rally scoring: the whole database (SPEC sections 4 and 12.1).
-- D1 / SQLite. Never edit this file once it has been applied; later changes go in 0002_... files.
--
-- Rules live in the Worker first (exact messages); the constraints and triggers here are the
-- last line behind it. Times are UTC ISO text. Booleans are 0 / 1. Who did something is plain
-- text the Worker fills: 'rider <number>', a staff email, or 'system'.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table settings (
  id integer primary key check (id = 1),
  event_name text not null default 'SNAFU Rally' check (length(trim(event_name)) > 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  claims_open integer not null default 1 check (claims_open in (0, 1)),
  rider_sees_score integer not null default 1 check (rider_sees_score in (0, 1)),
  rider_sees_status integer not null default 1 check (rider_sees_status in (0, 1))
);
insert into settings (id) values (1);

-- Changed only with SQL (wrangler d1 execute or the D1 console), never from the pages.
create table scorers (
  email text primary key check (email = lower(email) and length(email) > 3),
  is_admin integer not null default 0 check (is_admin in (0, 1))
);

create table staff_seen (
  email text primary key,
  last_seen_at text not null
);

create table riders (
  id integer primary key autoincrement,
  rider_number integer not null unique check (rider_number > 0),
  name text not null check (length(trim(name)) > 0),
  email text check (email is null or email = lower(email)),
  token text not null unique check (length(token) = 36),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at text
);

create table bonuses (
  code text primary key
    check (code glob '[A-Z][A-Z][A-Z][A-Z]' or code glob '[A-Z][A-Z][A-Z][0-9]'),
  name text,
  points integer not null,
  description text,
  sort_order integer,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ref_photo_path text,
  updated_by text
);

create table combo_members (
  combo_code text not null references bonuses(code) on update cascade on delete cascade,
  member_code text not null references bonuses(code) on update cascade on delete cascade,
  primary key (combo_code, member_code),
  check (combo_code <> member_code)
);

-- One row per submission attempt.
create table claims (
  id text primary key check (length(id) = 36),
  client_id text unique,
  rider_id integer not null references riders(id) on delete cascade,
  -- No delete cascade: deleting a bonus that has claims is blocked on purpose.
  bonus_code text not null references bonuses(code) on update cascade,
  photo_path text,
  note text check (note is null or length(note) <= 500),
  photo_sha256 text check (photo_sha256 is null
    or (length(photo_sha256) = 64 and photo_sha256 = lower(photo_sha256))),
  taken_at text,
  submitted_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  submitted_by text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  decided_by text,
  decided_at text,
  reason text check (reason is null or length(reason) <= 500),
  last_actor text not null
);
create unique index claims_one_approved on claims (rider_id, bonus_code) where status = 'approved';
create unique index claims_same_photo on claims (rider_id, bonus_code, photo_sha256)
  where photo_sha256 is not null;
create index claims_status_idx on claims (status, submitted_at);
create index claims_rider_idx on claims (rider_id, bonus_code);

-- Audit log, written only by the triggers below.
create table claim_events (
  id integer primary key autoincrement,
  claim_id text not null references claims(id) on delete cascade,
  action text not null check (action in ('submitted', 'approved', 'denied', 'reverted')),
  from_status text,
  to_status text not null,
  actor text not null,
  reason text,
  at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index claim_events_claim_idx on claim_events (claim_id, at);

-- Scouters and reference photo candidates (SPEC 12.1).
create table scouters (
  email text primary key check (email = lower(email) and length(email) > 3),
  name text not null check (length(trim(name)) > 0),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table ref_candidates (
  id text primary key check (length(id) = 36),
  client_id text unique,
  bonus_code text not null references bonuses(code) on update cascade on delete cascade,
  photo_path text not null,
  ref_path text,
  note text check (note is null or length(note) <= 500),
  taken_at text,
  submitted_by text not null,
  submitted_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'closed')),
  decided_by text,
  decided_at text,
  reason text check (reason is null or length(reason) <= 500)
);
create index ref_candidates_bonus_idx on ref_candidates (bonus_code, status);
create unique index ref_candidates_one_pending on ref_candidates (bonus_code, submitted_by)
  where status = 'pending';

-- ---------------------------------------------------------------------------------------------
-- Triggers (SQLite triggers cannot change NEW, so the Worker sets decided_by, decided_at and
-- last_actor itself; these check and record)
-- ---------------------------------------------------------------------------------------------

create trigger claims_status_rule
before update of status on claims
when old.status is not new.status
  and not ((old.status = 'pending' and new.status in ('approved', 'denied'))
        or (old.status in ('approved', 'denied') and new.status = 'pending'))
begin
  select raise(abort, 'Cannot change a claim from this status. Revert it to pending first.');
end;

create trigger claims_evidence_locked
before update on claims
when old.rider_id is not new.rider_id
  or old.bonus_code is not new.bonus_code
  or old.photo_path is not new.photo_path
  or old.submitted_at is not new.submitted_at
begin
  select raise(abort, 'Claim evidence cannot be edited. Deny it and add a new claim instead.');
end;

create trigger claims_log_insert
after insert on claims
begin
  insert into claim_events (claim_id, action, from_status, to_status, actor, reason)
  values (new.id, 'submitted', null, new.status, new.submitted_by, new.reason);
end;

create trigger claims_log_status
after update of status on claims
when old.status is not new.status
begin
  insert into claim_events (claim_id, action, from_status, to_status, actor, reason)
  values (new.id,
          case when new.status = 'pending' then 'reverted' else new.status end,
          old.status, new.status, new.last_actor, new.reason);
end;

-- A new or removed reference photo closes candidates that are no longer needed (SPEC 12.1).
create trigger bonuses_ref_photo_changed
after update of ref_photo_path on bonuses
when old.ref_photo_path is not new.ref_photo_path
begin
  update ref_candidates
     set status = 'closed',
         decided_by = coalesce(new.updated_by, 'system'),
         decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   where bonus_code = new.code
     and status = 'approved'
     and ref_path is not new.ref_photo_path;
  update ref_candidates
     set status = 'closed',
         reason = 'Another photo was chosen as the reference photo.',
         decided_by = coalesce(new.updated_by, 'system'),
         decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   where bonus_code = new.code
     and status = 'pending'
     and new.ref_photo_path is not null;
end;

-- ---------------------------------------------------------------------------------------------
-- Views (no access rules here; the Worker's route table decides who reads what)
-- ---------------------------------------------------------------------------------------------

create view approved_direct as
select distinct rider_id, bonus_code
  from claims
 where status = 'approved';

-- Direct approvals, plus each combo whose members are all approved and that is not itself
-- approved directly (so a combo never counts twice). One level only.
create view approved_effective as
select rider_id, bonus_code, 0 as via_combo
  from approved_direct
union
select r.id as rider_id, c.combo_code as bonus_code, 1 as via_combo
  from riders r
  join (select distinct combo_code from combo_members) c
 where not exists (
         select 1 from combo_members m
          where m.combo_code = c.combo_code
            and not exists (select 1 from approved_direct d
                             where d.rider_id = r.id and d.bonus_code = m.member_code))
   and not exists (select 1 from approved_direct d
                    where d.rider_id = r.id and d.bonus_code = c.combo_code);

-- Scoring (matches the old sheet): approved positive points x (1 + worst approved penalty / 100).
create view rider_scores as
select r.id as rider_id,
       r.rider_number,
       r.name,
       coalesce(sum(case when b.points >= 0 then b.points end), 0) as base_points,
       min(case when b.points < 0 then b.points end) as worst_penalty,
       count(case when b.points >= 0 then 1 end) as bonuses_counted,
       round(coalesce(sum(case when b.points >= 0 then b.points end), 0)
             * (1 + coalesce(min(case when b.points < 0 then b.points end), 0) / 100.0), 2) as score
  from riders r
  left join approved_effective e on e.rider_id = r.id
  left join bonuses b on b.code = e.bonus_code
 group by r.id, r.rider_number, r.name;

create view claims_detail as
select c.*,
       r.rider_number,
       r.name as rider_name,
       b.name as bonus_name,
       b.points,
       exists (select 1 from combo_members m where m.combo_code = c.bonus_code) as bonus_is_combo,
       b.ref_photo_path as bonus_ref_photo
  from claims c
  join riders r on r.id = c.rider_id
  join bonuses b on b.code = c.bonus_code;

create view claim_activity as
select e.id, e.at, e.action, e.actor, e.from_status, e.to_status, e.reason, e.claim_id,
       r.rider_number, r.name as rider_name, c.bonus_code, b.name as bonus_name, b.points
  from claim_events e
  join claims c on c.id = e.claim_id
  join riders r on r.id = c.rider_id
  join bonuses b on b.code = c.bonus_code;

create view rider_activity as
select r.rider_number,
       r.name,
       r.last_seen_at,
       count(c.id) as claims,
       count(case when c.status = 'pending' then 1 end) as pending,
       count(case when c.status = 'approved' then 1 end) as approved,
       count(case when c.status = 'denied' then 1 end) as denied,
       max(c.submitted_at) as last_claim_at,
       coalesce((select s.score from rider_scores s where s.rider_id = r.id), 0) as score
  from riders r
  left join claims c on c.rider_id = r.id
 group by r.id, r.rider_number, r.name, r.last_seen_at;
