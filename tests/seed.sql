-- SPDX-License-Identifier: GPL-3.0-or-later
-- Local test data: wrangler d1 execute snafu-rally --local --env dev --file tests/seed.sql
-- Dev sign-in emails: admin@example.com (admin), scorer@example.com (scorer), scout@example.com (scouter).
-- Rider links: /rider.html?t=11111111-1111-4111-8111-111111111111 (rider 1), ...-222222222222 (rider 2).
insert or ignore into scorers (email, is_admin) values ('admin@example.com', 1), ('scorer@example.com', 0);
insert or ignore into scouters (email, name) values ('scout@example.com', 'Sam Scout');
insert or ignore into riders (rider_number, name, email, token) values
  (1, 'Ada Rider', null, '11111111-1111-4111-8111-111111111111'),
  (2, 'Bo Rider', null, '22222222-2222-4222-8222-222222222222');
insert or ignore into bonuses (code, name, points, description, sort_order, lat, lon) values
  ('ABCD', 'Old mill', 100, 'Photo of the mill wheel with your flag.', 1, 44.2601, -72.5754),
  ('BRDG', 'Covered bridge', 150, 'Bridge sign in the photo.', 2, null, null),
  ('LAKE', 'Lake view', 200, 'From the overlook.', 3, null, null),
  ('CMB1', 'Mill and bridge combo', 300, 'Both ABCD and BRDG approved.', 4, null, null),
  ('LATE', 'Late arrival', -10, 'Penalty: 10 percent off.', 5, null, null);
insert or ignore into combo_members (combo_code, member_code) values ('CMB1', 'ABCD'), ('CMB1', 'BRDG');
