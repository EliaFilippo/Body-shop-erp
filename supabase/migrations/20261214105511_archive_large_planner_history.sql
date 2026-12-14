begin;

-- Keep complete revisions available for recovery, without sending every task to office browsers.
create table public.erp_operator_program_history_archive (
  company_id uuid not null,
  entry_id text not null,
  fingerprint text not null,
  entry jsonb not null,
  archived_at timestamptz not null default now(),
  primary key (company_id, entry_id, fingerprint)
);
alter table public.erp_operator_program_history_archive enable row level security;
revoke all on public.erp_operator_program_history_archive from public, anon, authenticated;

create function public.erp_archive_large_planner_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  history jsonb := new.payload->'operatorProgramHistory';
  compacted jsonb;
begin
  if jsonb_typeof(history) is distinct from 'array' or jsonb_array_length(history) <= 10 then
    return new;
  end if;
  if tg_op = 'UPDATE' and history is not distinct from old.payload->'operatorProgramHistory'
     and exists (select 1 from public.erp_operator_program_history_archive a where a.company_id=new.company_id)
     and not exists (
       select 1 from jsonb_array_elements(history) with ordinality h(entry, ord)
       where ord > 10 and (entry->'programs' <> '[]' or entry->'previousPrograms' <> '[]')
     ) then
    return new;
  end if;

  with old_details as materialized (
    select entry
    from jsonb_array_elements(history) with ordinality h(entry, ord)
    where ord > 10 and (
      coalesce(entry->'programs','[]') <> '[]' or coalesce(entry->'previousPrograms','[]') <> '[]'
    )
  )
  insert into public.erp_operator_program_history_archive(company_id, entry_id, fingerprint, entry)
  select new.company_id, coalesce(nullif(entry->>'id',''),md5(entry::text)),md5(entry::text),entry
  from old_details
  on conflict do nothing;

  select jsonb_agg(case
    when ord <= 10 or (
      coalesce(entry->'programs','[]') = '[]' and coalesce(entry->'previousPrograms','[]') = '[]'
    ) then entry
    else entry || jsonb_build_object(
      'programs', '[]'::jsonb, 'previousPrograms', '[]'::jsonb,
      'archivedCounts',jsonb_build_object(
        'operators', jsonb_array_length(coalesce(entry->'programs','[]')),
        'tasks', (select coalesce(sum(jsonb_array_length(coalesce(program->'tasks','[]'))),0)
                  from jsonb_array_elements(coalesce(entry->'programs','[]')) program)
      )
    ) end order by ord)
    into compacted
    from jsonb_array_elements(history) with ordinality h(entry, ord);
  new.payload := jsonb_set(new.payload,'{operatorProgramHistory}',compacted);
  return new;
end
$$;
revoke all on function public.erp_archive_large_planner_history() from public, anon, authenticated, service_role;
create trigger erp_archive_large_planner_history
before insert or update of payload on public.erp_snapshots
for each row execute function public.erp_archive_large_planner_history();

-- This revision changes only the planner history representation. Work data is untouched.
update public.erp_snapshots
set payload=payload, revision=revision+1, updated_at=clock_timestamp()
where jsonb_typeof(payload->'operatorProgramHistory')='array'
  and jsonb_array_length(payload->'operatorProgramHistory')>10;

commit;
