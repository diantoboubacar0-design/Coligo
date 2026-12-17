alter table public.products
  add column if not exists image_urls text[] not null default '{}';

update public.products
set image_urls = array[image_url]
where coalesce(cardinality(image_urls), 0) = 0
  and image_url is not null
  and btrim(image_url) <> '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_image_urls_max_five'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_image_urls_max_five
      check (cardinality(image_urls) <= 5);
  end if;
end $$;