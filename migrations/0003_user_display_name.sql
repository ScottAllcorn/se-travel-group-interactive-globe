-- Additive and safe for remote D1: nullable column, then backfill.
alter table users add column display_name text;

update users
   set display_name = upper(substr(username, 1, 1)) || lower(substr(username, 2))
 where display_name is null
    or trim(display_name) = '';
