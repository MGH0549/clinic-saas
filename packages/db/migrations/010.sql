-- Retention is terminal and worker-only. Never schedule on suspension or expiry.
create function platform.retention_due() returns setof uuid language sql security definer
set search_path=pg_catalog,platform as $$
 select clinic_id from subscriptions where status='cancelled' and cancelled_at is not null
 and retention_review_at >= cancelled_at+interval '1 day' and retention_review_at<=now()
 and redacted_at is null order by retention_review_at limit 5
$$;
create function platform.redact_due() returns boolean language plpgsql security definer
set search_path=pg_catalog,public,platform as $$
declare cid uuid:=app_clinic_id();
begin
 perform 1 from platform.subscriptions where clinic_id=cid and status='cancelled'
 and cancelled_at is not null and retention_review_at>=cancelled_at+interval '1 day'
 and retention_review_at<=now() and redacted_at is null for update skip locked;
 if not found then return false; end if;
 insert into platform.platform_audit_logs(action,target_type,target_id) values('retention.redact','clinic',cid);
 update platform.support_sessions set ended_at=now() where ended_at is null and request_id in (select id from platform.support_access_requests where clinic_id=cid);
 update platform.support_access_requests set status='revoked',expires_at=now() where clinic_id=cid and status in ('pending','approved');
 delete from idempotency_keys where clinic_id=cid;
 delete from jobs where clinic_id=cid;
 delete from attachments where clinic_id=cid;
 delete from prescription_items where clinic_id=cid;
 delete from prescriptions where clinic_id=cid;
 delete from visit_notes where clinic_id=cid;
 delete from visits where clinic_id=cid;
 delete from consents where clinic_id=cid;
 delete from inbound_messages where clinic_id=cid;
 delete from outbound_messages where clinic_id=cid;
 delete from scheduled_messages where clinic_id=cid;
 delete from waitlist_entries where clinic_id=cid;
 delete from queue_tickets where clinic_id=cid;
 delete from appointment_status_history where clinic_id=cid;
 delete from payments where clinic_id=cid;
 delete from invoice_items where clinic_id=cid;
 delete from invoices where clinic_id=cid;
 delete from appointments where clinic_id=cid;
 delete from patients where clinic_id=cid;
 update expenses set note=null where clinic_id=cid;
 update platform.subscriptions set redacted_at=now() where clinic_id=cid;
 return true;
end $$;
revoke all on function platform.retention_due(),platform.redact_due() from public;
grant execute on function platform.retention_due(),platform.redact_due() to app_worker;
