create function message_clinic(ref text) returns uuid language sql security definer set search_path=pg_catalog,public as $$select clinic_id from outbound_messages where provider_message_id=ref$$;
create function recent_contact(num text) returns table(tenant uuid,ref text) language sql security definer set search_path=pg_catalog,public as $$
select distinct on(o.clinic_id) o.clinic_id,o.provider_message_id from outbound_messages o join patients p on p.id=o.patient_id where p.phone_e164=num and o.channel='whatsapp' order by o.clinic_id,o.sent_at desc$$;
revoke all on function recent_contact(text),message_clinic(text),token_clinic(text),public_clinic(text) from public;
grant execute on function recent_contact(text),message_clinic(text),token_clinic(text),public_clinic(text) to app_user;
create unique index inbound_job on jobs(clinic_id,(data->>'event')) where kind='inbound';
create index on jobs(clinic_id,status);
create index on scheduled_messages(clinic_id,appointment_id);
alter table attachments add column etag text;
alter table users add column last_totp bigint;
create function find_login_user(mail text) returns uuid language sql security definer set search_path=pg_catalog,public as $$select id from users where email=mail::citext and status='active'$$;
revoke all on function find_login_user(text) from public;
grant execute on function find_login_user(text) to app_user;
