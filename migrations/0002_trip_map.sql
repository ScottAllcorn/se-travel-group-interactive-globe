alter table trips add column is_sample integer not null default 0;
alter table trips add column footnote text;
alter table trips add column route_json text;

create table if not exists trip_stops (
  id text primary key,
  trip_id text not null references trips (id),
  kind text not null check (kind in ('port', 'scenic')),
  name text not null,
  country text,
  days_label text not null,
  lon real not null,
  lat real not null,
  sort_order integer not null,
  itinerary_json text not null,
  about_json text not null,
  is_sample integer not null default 0
);

create table if not exists trip_segments (
  id text primary key,
  trip_id text not null references trips (id),
  name text not null,
  style text not null check (style in ('cruise', 'scenic')),
  coordinates_json text not null,
  sort_order integer not null,
  is_sample integer not null default 0
);

create index if not exists trips_is_sample_idx on trips (is_sample);
create index if not exists trip_stops_trip_id_idx on trip_stops (trip_id);
create index if not exists trip_segments_trip_id_idx on trip_segments (trip_id);
