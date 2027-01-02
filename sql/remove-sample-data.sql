-- Remove every sample trip and its child rows.
-- Safe to re-run. Does not touch customers, users, sessions, or non-sample trips.

delete from trip_segments
 where is_sample = 1
    or trip_id in (select id from trips where is_sample = 1);

delete from trip_stops
 where is_sample = 1
    or trip_id in (select id from trips where is_sample = 1);

delete from trips
 where is_sample = 1;
