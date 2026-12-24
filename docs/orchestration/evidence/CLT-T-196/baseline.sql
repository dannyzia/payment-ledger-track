\pset format unaligned
\pset tuples_only on
select 'entries|count|' || count(*) || '|gross|' || coalesce(sum(gross_poisha),0) || '|vat|' || coalesce(sum(vat_poisha),0) || '|commission|' || coalesce(sum(commission_poisha),0) || '|charge|' || coalesce(sum(charge_poisha),0) || '|net|' || coalesce(sum(net_poisha),0) from entries;
select 'payables|' || count(*) from payables;
select 'settlements|' || count(*) from settlements;
select 'settlement_payments|' || count(*) from settlement_payments;
select 'statements|' || count(*) from statements;
select 'statement_lines|' || count(*) from statement_lines;
select 'statement_payables|' || count(*) from statement_payables;
select 'audit_log|' || count(*) from audit_log;
select 'sync_ops|' || count(*) from sync_ops;
select 'students|' || count(*) from students;
select 'fee_heads|' || count(*) from fee_heads;
select 'fee_dues|' || count(*) from fee_dues;
select 'expense_heads|' || count(*) from expense_heads;
select 'expense_entries|' || count(*) from expense_entries;
select 'profiles|' || count(*) from profiles;
select 'centers|' || count(*) from centers;
select 'rate_profiles|' || count(*) from rate_profiles;
select 'method_rates|' || count(*) from method_rates;
select 'fee_head_rates|' || count(*) from fee_head_rates;
