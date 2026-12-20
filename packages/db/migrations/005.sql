create function queue_metrics() returns table(pending bigint, oldest_seconds numeric, jobs bigint, sent bigint, delivered bigint, failed bigint)
language sql security definer set search_path=pg_catalog,public as $$
select (select count(*) from scheduled_messages where status in ('pending','processing') and send_at<=now()),
(select extract(epoch from now()-min(send_at)) from scheduled_messages where status in ('pending','processing') and send_at<=now()),
(select count(*) from jobs where status='pending'),
(select count(*) from outbound_messages where sent_at>now()-interval '1 day'),
(select count(*) from outbound_messages where status in ('delivered','read') and sent_at>now()-interval '1 day'),
(select count(*) from scheduled_messages where status='failed' and updated_at>now()-interval '1 day')
$$;
revoke all on function queue_metrics() from public;
grant execute on function queue_metrics() to app_user;
