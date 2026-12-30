create table if not exists customers (
  id text primary key,
  display_name text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table if not exists users (
  id text primary key,
  username text not null unique collate nocase,
  password_hash text not null,
  role text not null check (role in ('customer', 'admin')),
  customer_id text references customers (id),
  active integer not null default 1,
  secret_fingerprint text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table if not exists trips (
  id text primary key,
  customer_id text not null references customers (id),
  title text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table if not exists sessions (
  id text primary key,
  user_id text not null references users (id),
  token_hash text not null unique,
  expires_at text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table if not exists login_attempts (
  attempt_key text primary key,
  failed_count integer not null default 0,
  locked_until text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table if not exists app_meta (
  key text primary key,
  value text not null
);

create index if not exists users_customer_id_idx on users (customer_id);
create index if not exists trips_customer_id_idx on trips (customer_id);
create index if not exists sessions_user_id_idx on sessions (user_id);
create index if not exists sessions_expires_at_idx on sessions (expires_at);
