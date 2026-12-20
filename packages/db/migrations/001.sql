create extension if not exists btree_gist;
create extension if not exists pg_trgm;
create extension if not exists citext;
revoke create on schema public from public;
create function app_clinic_id() returns uuid language sql stable as $$select nullif(current_setting('app.clinic_id',true),'')::uuid$$;
create function touch() returns trigger language plpgsql as $$begin new.updated_at=clock_timestamp(); return new; end$$;
create function enable_tenant_rls(t regclass) returns void language plpgsql as $$
begin
execute format('alter table %s enable row level security',t);
execute format('alter table %s force row level security',t);
execute format('create policy tenant_isolation on %s using(clinic_id=app_clinic_id()) with check(clinic_id=app_clinic_id())',t);
end$$;

create table clinics (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),

name text not null,slug citext unique not null,timezone text default 'Africa/Cairo',locale text default 'ar',phone text,address text,logo_url text,settings jsonb default '{}',plan text,status text default 'active'
);
create trigger touch before update on clinics for each row execute function touch();


create table users (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),

email citext unique not null,password_hash text not null,name text,mfa_secret_enc text,mfa_enabled boolean default false,recovery text[],status text default 'active',platform_admin boolean default false,first_login timestamptz,failures int default 0,locked_until timestamptz,reset_hash text,reset_until timestamptz
);
create trigger touch before update on users for each row execute function touch();


create table refresh_tokens (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),

user_id uuid references users,tenant uuid references clinics,token_hash text unique,family_id uuid,expires_at timestamptz,revoked_at timestamptz,user_agent text,ip inet
);
create trigger touch before update on refresh_tokens for each row execute function touch();


create table memberships (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
user_id uuid not null references users,role text not null check(role in ('clinic_admin','doctor','receptionist')),unique(clinic_id,user_id)
);
create trigger touch before update on memberships for each row execute function touch();
select enable_tenant_rls('memberships');

create table support_grants (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
user_id uuid references users,expires_at timestamptz not null,revoked_at timestamptz
);
create trigger touch before update on support_grants for each row execute function touch();
select enable_tenant_rls('support_grants');

create table audit_logs (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
actor_user_id uuid references users,actor_role text,action text not null,entity_type text,entity_id uuid,meta jsonb,ip inet,user_agent text
);
create trigger touch before update on audit_logs for each row execute function touch();
select enable_tenant_rls('audit_logs');

create table doctors (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
user_id uuid references users,display_name text not null,specialty text,bio text,photo_url text,slot_minutes int default 30,buffer_minutes int default 0,active boolean default true,unique(clinic_id,user_id)
);
create trigger touch before update on doctors for each row execute function touch();
select enable_tenant_rls('doctors');

create table doctor_schedules (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),weekday int check(weekday between 0 and 6),start_time time,end_time time,check(end_time>start_time)
);
create trigger touch before update on doctor_schedules for each row execute function touch();
select enable_tenant_rls('doctor_schedules');

create table schedule_exceptions (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),starts_at timestamptz,ends_at timestamptz,kind text check(kind in ('off','extra')),note text,check(ends_at>starts_at)
);
create trigger touch before update on schedule_exceptions for each row execute function touch();
select enable_tenant_rls('schedule_exceptions');

create table services (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
name_ar text,name_en text,duration_minutes int,price_cents int check(price_cents>=0),active boolean default true
);
create trigger touch before update on services for each row execute function touch();
select enable_tenant_rls('services');

create table service_doctors (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
service_id uuid not null,foreign key(clinic_id,service_id) references services(clinic_id,id),doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),unique(clinic_id,service_id,doctor_id)
);
create trigger touch before update on service_doctors for each row execute function touch();
select enable_tenant_rls('service_doctors');

create table patients (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
full_name text not null,name_normalized text not null,phone_e164 text not null,phone_alt text,birth_date date,sex text,national_id_enc bytea,address text,notes_admin text,deleted_at timestamptz
);
create trigger touch before update on patients for each row execute function touch();
select enable_tenant_rls('patients');

create table appointments (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),patient_id uuid ,foreign key(clinic_id,patient_id) references patients(clinic_id,id),service_id uuid not null,foreign key(clinic_id,service_id) references services(clinic_id,id),starts_at timestamptz not null,ends_at timestamptz not null,status text not null check(status in ('held','booked','confirmed','arrived','in_visit','completed','cancelled','no_show','expired')),source text check(source in ('online','reception','phone','walk_in')),hold_expires_at timestamptz,hold_hash text,reason text,manage_token_hash text unique,rescheduled_from_id uuid,foreign key(clinic_id,rescheduled_from_id) references appointments(clinic_id,id),deposit_required boolean default false,deposit_amount_cents int default 0,deposit_status text default 'none',check(ends_at>starts_at)
);
create trigger touch before update on appointments for each row execute function touch();
select enable_tenant_rls('appointments');

create table appointment_status_history (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
appointment_id uuid not null,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),from_status text,to_status text,actor_user_id uuid references users,reason text
);
create trigger touch before update on appointment_status_history for each row execute function touch();
select enable_tenant_rls('appointment_status_history');

create table waitlist_entries (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),service_id uuid not null,foreign key(clinic_id,service_id) references services(clinic_id,id),earliest timestamptz,latest timestamptz,status text default 'active',offer_token_hash text unique,offer_expires_at timestamptz,appointment_id uuid ,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id)
);
create trigger touch before update on waitlist_entries for each row execute function touch();
select enable_tenant_rls('waitlist_entries');

create table queue_tickets (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
appointment_id uuid ,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),ticket_number int,business_date date,status text default 'waiting',counter text,unique(clinic_id,business_date,ticket_number),unique(clinic_id,appointment_id)
);
create trigger touch before update on queue_tickets for each row execute function touch();
select enable_tenant_rls('queue_tickets');

create table devices (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
token_hash text,revoked_at timestamptz
);
create trigger touch before update on devices for each row execute function touch();
select enable_tenant_rls('devices');

create table visits (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),appointment_id uuid ,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),started_at timestamptz default now(),ended_at timestamptz,vitals jsonb,diagnosis text,form_data jsonb,deleted_at timestamptz
);
create trigger touch before update on visits for each row execute function touch();
select enable_tenant_rls('visits');

create table visit_notes (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
visit_id uuid not null,foreign key(clinic_id,visit_id) references visits(clinic_id,id),author_user_id uuid references users,body text,locked_at timestamptz,deleted_at timestamptz
);
create trigger touch before update on visit_notes for each row execute function touch();
select enable_tenant_rls('visit_notes');

create table attachments (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),visit_id uuid ,foreign key(clinic_id,visit_id) references visits(clinic_id,id),storage_key text,filename text,mime text,size_bytes int,uploaded_by uuid references users,scan_status text default 'pending',deleted_at timestamptz
);
create trigger touch before update on attachments for each row execute function touch();
select enable_tenant_rls('attachments');

create table medications (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
name text,form text,strength text
);
create trigger touch before update on medications for each row execute function touch();
select enable_tenant_rls('medications');

create table prescriptions (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
visit_id uuid not null,foreign key(clinic_id,visit_id) references visits(clinic_id,id),patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),doctor_id uuid not null,foreign key(clinic_id,doctor_id) references doctors(clinic_id,id),issued_at timestamptz default now(),notes text,deleted_at timestamptz
);
create trigger touch before update on prescriptions for each row execute function touch();
select enable_tenant_rls('prescriptions');

create table prescription_items (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
prescription_id uuid not null,foreign key(clinic_id,prescription_id) references prescriptions(clinic_id,id),medication_name text,dose text,frequency text,duration text,instructions text
);
create trigger touch before update on prescription_items for each row execute function touch();
select enable_tenant_rls('prescription_items');

create table invoices (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),appointment_id uuid ,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),number int,status text default 'draft',subtotal_cents int,discount_cents int,total_cents int check(total_cents>=0),issued_at timestamptz,void_reason text,unique(clinic_id,number)
);
create trigger touch before update on invoices for each row execute function touch();
select enable_tenant_rls('invoices');

create table invoice_items (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
invoice_id uuid not null,foreign key(clinic_id,invoice_id) references invoices(clinic_id,id),description text,qty int check(qty>0),unit_price_cents int check(unit_price_cents>=0)
);
create trigger touch before update on invoice_items for each row execute function touch();
select enable_tenant_rls('invoice_items');

create table payments (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
invoice_id uuid not null,foreign key(clinic_id,invoice_id) references invoices(clinic_id,id),appointment_id uuid ,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),amount_cents int check(amount_cents>0),method text check(method in ('cash','card','transfer','online')),status text default 'received',provider text,provider_ref text,received_by uuid references users,received_at timestamptz default now()
);
create trigger touch before update on payments for each row execute function touch();
select enable_tenant_rls('payments');

create table expenses (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
category text,amount_cents int check(amount_cents>0),note text,spent_at timestamptz default now()
);
create trigger touch before update on expenses for each row execute function touch();
select enable_tenant_rls('expenses');

create table daily_closings (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
business_date date,totals jsonb,closed_by uuid references users,closed_at timestamptz,reopened_by uuid references users,reopened_at timestamptz,unique(clinic_id,business_date)
);
create trigger touch before update on daily_closings for each row execute function touch();
select enable_tenant_rls('daily_closings');

create table clinic_counters (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
name text,value int,unique(clinic_id,name)
);
create trigger touch before update on clinic_counters for each row execute function touch();
select enable_tenant_rls('clinic_counters');

create table message_templates (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
key text,channel text,language text,provider_template_name text,variables jsonb,status text,unique(clinic_id,key,channel,language)
);
create trigger touch before update on message_templates for each row execute function touch();
select enable_tenant_rls('message_templates');

create table scheduled_messages (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
appointment_id uuid not null,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),template_key text,channel text default 'whatsapp',send_at timestamptz,status text default 'pending',dedupe_key text unique,attempts int default 0,last_error text,link_enc text
);
create trigger touch before update on scheduled_messages for each row execute function touch();
select enable_tenant_rls('scheduled_messages');

create table outbound_messages (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),appointment_id uuid not null,foreign key(clinic_id,appointment_id) references appointments(clinic_id,id),channel text,provider_message_id text unique,template_key text,status text,error_code text,sent_at timestamptz default now(),delivered_at timestamptz,read_at timestamptz
);
create trigger touch before update on outbound_messages for each row execute function touch();
select enable_tenant_rls('outbound_messages');

create table inbound_messages (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid ,foreign key(clinic_id,patient_id) references patients(clinic_id,id),channel text,provider_message_id text unique,context_message_id text,type text,payload_summary text,received_at timestamptz default now()
);
create trigger touch before update on inbound_messages for each row execute function touch();
select enable_tenant_rls('inbound_messages');

create table consents (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
patient_id uuid not null,foreign key(clinic_id,patient_id) references patients(clinic_id,id),channel text,opted_in_at timestamptz,opted_out_at timestamptz,source text,unique(clinic_id,patient_id,channel)
);
create trigger touch before update on consents for each row execute function touch();
select enable_tenant_rls('consents');

create table idempotency_keys (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
key text,scope text,response_hash text,request_hash text,result jsonb,unique(clinic_id,scope,key)
);
create trigger touch before update on idempotency_keys for each row execute function touch();
select enable_tenant_rls('idempotency_keys');

create table jobs (
id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),updated_at timestamptz default now(),
clinic_id uuid not null default app_clinic_id() references clinics,unique(clinic_id,id),
kind text,status text default 'pending',data jsonb,storage_key text,actor uuid references users
);
create trigger touch before update on jobs for each row execute function touch();
select enable_tenant_rls('jobs');

alter table appointments add constraint appointments_no_overlap exclude using gist(doctor_id with =, tstzrange(starts_at,ends_at,'[)') with &&) where(status in ('held','booked','confirmed','arrived','in_visit'));
create index on appointments(clinic_id,doctor_id,starts_at);
create index on appointments(clinic_id,patient_id,starts_at desc);
create index on appointments(hold_expires_at) where status='held';
create index on patients(clinic_id,phone_e164);
create index on patients using gin(name_normalized gin_trgm_ops);
create index on scheduled_messages(send_at) where status='pending';
grant select,insert,update on all tables in schema public to app_user,app_worker;
revoke all on migrations from app_user,app_worker;
revoke update on audit_logs,appointment_status_history from app_user,app_worker;
grant delete on doctor_schedules,service_doctors,idempotency_keys to app_user;
revoke all on users,refresh_tokens from app_worker;
create policy worker_scan on scheduled_messages for select to app_worker using(true);
create function public_clinic(s text) returns uuid language sql security definer set search_path=pg_catalog,public as $$select id from clinics where slug=s::citext and status='active'$$;
create function token_clinic(h text) returns uuid language sql security definer set search_path=pg_catalog,public as $$
select clinic_id from appointments where manage_token_hash=h and ends_at>now()
union all select clinic_id from waitlist_entries where offer_token_hash=h and offer_expires_at>now() limit 1$$;
create function due_clinics() returns setof uuid language sql security definer set search_path=pg_catalog,public as $$
select clinic_id from appointments where status='held' and hold_expires_at<=now()
union select clinic_id from jobs where status='pending'
union select clinic_id from attachments where scan_status='queued'
union select clinic_id from waitlist_entries where status='offered' and offer_expires_at<=now()$$;
revoke all on function due_clinics() from public;
grant execute on function due_clinics() to app_worker;
