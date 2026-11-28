create table if not exists public.payment_orders (
	id bigint generated always as identity primary key,
	username text not null,
	billplz_bill_id text not null unique,
	plan text not null check (plan in ('basic', 'pro', 'premium')),
	amount integer not null check (amount > 0),
	status text not null default 'pending' check (status in ('pending', 'paid')),
	created_at timestamptz not null default now(),
	paid_at timestamptz
);

alter table public.payment_orders enable row level security;

create or replace function public.apply_billplz_payment(
	p_bill_id text,
	p_amount integer,
	p_paid_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
	payment_row public.payment_orders%rowtype;
	updated_profiles integer;
begin
	select *
	into payment_row
	from public.payment_orders
	where billplz_bill_id = p_bill_id
	for update;

	if not found or payment_row.amount <> p_amount then
		return false;
	end if;

	if payment_row.status = 'paid' then
		return true;
	end if;

	update public.profiles as profile
	set plan = payment_row.plan,
		expires_at = greatest(coalesce(profile.expires_at, now()), now()) + interval '1 year'
	where profile.username = payment_row.username;

	get diagnostics updated_profiles = row_count;
	if updated_profiles = 0 then
		raise exception 'Profile not found for Billplz payment';
	end if;

	update public.payment_orders
	set status = 'paid', paid_at = coalesce(p_paid_at, now())
	where id = payment_row.id;

	return true;
end;
$$;

revoke all on function public.apply_billplz_payment(text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_billplz_payment(text, integer, timestamptz) to service_role;