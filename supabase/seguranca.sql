-- Só os membros da família podem ver e alterar os dados.
-- Aplicar ao mesmo tempo que a nova versão da app vai para o main.
begin;

create table public.membros_familia (
  user_id uuid primary key references auth.users(id) on delete cascade,
  criado_em timestamptz not null default now()
);
alter table public.membros_familia enable row level security;
create policy membro_ve_o_proprio on public.membros_familia
  for select to authenticated using (user_id = (select auth.uid()));

-- A conta que já existe passa a ser membro (confirmar antes que é a tua).
insert into public.membros_familia (user_id) select id from auth.users;

drop policy shopping_public_access on public.shopping_items;
drop policy expenses_public_access on public.expenses;
drop policy movements_public_access on public.stock_movements;
drop policy stock_public_access on public.stock_items;

create policy familia on public.shopping_items for all to authenticated
  using (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())));
create policy familia on public.expenses for all to authenticated
  using (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())));
create policy familia on public.stock_movements for all to authenticated
  using (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())));
create policy familia on public.stock_items for all to authenticated
  using (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.membros_familia m where m.user_id = (select auth.uid())));

commit;
