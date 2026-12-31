-- Commercial files approved by the organization's managers, in private Storage.
-- No client-side grants or policies; only authenticated server routes and tenant-scoped tools.
create table if not exists public.commercial_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  titulo text not null check (char_length(titulo) between 2 and 120),
  descricao text not null default '' check (char_length(descricao) <= 600),
  categoria text not null check (categoria in ('catalogo','pagamento','ficha_tecnica','outro')),
  mime text not null check (mime in ('image/jpeg','image/png','video/mp4','application/pdf','text/plain','text/csv')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 52428800),
  nome_arquivo text not null check (nome_arquivo ~ '^[a-zA-Z0-9_-]{1,100}\.[a-z0-9]{2,4}$'),
  ativo boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_commercial_assets_org_active on public.commercial_assets (organization_id, ativo, created_at);
alter table public.commercial_assets enable row level security;
revoke all on table public.commercial_assets from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.commercial_assets to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('commercial-assets', 'commercial-assets', false, 52428800,
        array['image/jpeg','image/png','video/mp4','application/pdf','text/plain','text/csv'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
