create table if not exists customers (
  id uuid primary key,
  display_name text not null,
  created_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key,
  username text not null unique,
  password_hash text not null,
  role text not null check (role in ('customer', 'admin')),
  customer_id uuid references customers (id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists trips (
  id uuid primary key,
  customer_id uuid not null references customers (id),
  title text,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  id uuid primary key,
  user_id uuid not null references users (id),
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists login_attempts (
  attempt_key text primary key,
  failed_count integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists app_meta (
  key text primary key,
  value text not null
);

create index if not exists users_customer_id_idx on users (customer_id);
create index if not exists trips_customer_id_idx on trips (customer_id);
create index if not exists sessions_user_id_idx on sessions (user_id);
create index if not exists sessions_expires_at_idx on sessions (expires_at);
