\pset format unaligned
\pset tuples_only on
select 'migrations|' || version || '|' || name from supabase_migrations.schema_migrations where version >= '20261223000027' order by version;
select 'columns|' || table_name || '.' || column_name || '|' || data_type
from information_schema.columns
where table_schema='public'
  and ((table_name='rate_profiles' and column_name in ('commission_mode','commission_poisha','vat_poisha'))
    or (table_name='fee_head_rates' and column_name in ('commission_mode','commission_poisha','vat_poisha'))
    or (table_name='method_rates' and column_name in ('charge_mode','charge_poisha','charges_borne_by')))
order by table_name, column_name;
select 'fn|' || p.proname || '|secdef=' || p.prosecdef || '|config=' || coalesce(array_to_string(p.proconfig,','),'') ||
       '|anon=' || has_function_privilege('anon', p.oid, 'EXECUTE') ||
       '|authenticated=' || has_function_privilege('authenticated', p.oid, 'EXECUTE') ||
       '|service_role=' || has_function_privilege('service_role', p.oid, 'EXECUTE') ||
       '|public=' || exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
  'fn_rate_profiles_seed_fee_head_rates','create_or_update_draft_rate_profile','publish_rate_profile',
  'rpc_clone_center_rates','rpc_push_sync_op','rpc_supersede_entry','rpc_create_expense',
  'rpc_supersede_expense','rpc_create_center_commission_draft')
order by p.proname;
