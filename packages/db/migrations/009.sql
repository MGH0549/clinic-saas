-- Global control plane. Only aggregate and provisioning functions cross the schema boundary.
do $$begin if not exists(select from pg_roles where rolname='app_platform') then create role app_platform nologin nobypassrls; end if;end$$;
create schema platform;
revoke all on schema platform from public;
grant usage on schema platform to app_platform,app_user,app_worker;
set local search_path=platform,public;

create table platform_admins(id uuid primary key default gen_random_uuid(),email citext unique not null,password_hash text not null,mfa_secret_enc text not null,role text not null check(role in ('owner','sales','support')),status text default 'active',last_step bigint default 0);
create table platform_logins(id uuid primary key default gen_random_uuid(),admin uuid references platform_admins not null,digest text unique not null,expires timestamptz not null,touched timestamptz default now());
create table platform_settings(id int primary key check(id=1),trial_days int default 14,annual_discount_percent int default 10,vat_percent int default 0,extra_doctor_price_cents int default 0,extra_message_price_cents int default 0,grace_days_after_trial int default 3,suspend_after_overdue_days int default 14,retention_days_after_cancel int default 90,message_policy text default 'block_bulk');
insert into platform_settings(id) values(1);
create table plans(id uuid primary key default gen_random_uuid(),key text unique,name_ar text not null,name_en text not null,price_cents int not null,currency text default 'EGP',included_doctors int not null,included_messages int not null,features jsonb not null,active boolean default false,sort_order int);
insert into plans(key,name_ar,name_en,price_cents,included_doctors,included_messages,features,sort_order) values
('basic','الأساسية','Basic',0,1,100,'{"booking":true,"reminders":true,"billing":false,"patient_file":false,"multi_branch":false}',1),
('standard','القياسية','Standard',0,5,500,'{"booking":true,"reminders":true,"billing":true,"patient_file":true,"multi_branch":false}',2),
('advanced','المتقدمة','Advanced',0,20,2000,'{"booking":true,"reminders":true,"billing":true,"patient_file":true,"multi_branch":true}',3);
create table plan_price_history(id uuid primary key default gen_random_uuid(),plan_id uuid references plans not null,price_cents int not null,effective_from timestamptz not null,changed_by uuid references platform_admins,migrate boolean default true,created_at timestamptz default clock_timestamp());
create view prices as select p.id,p.key,p.name_ar,p.name_en,p.currency,p.included_doctors,p.included_messages,p.features,p.active,p.sort_order,coalesce(h.price_cents,p.price_cents) price_cents,h.effective_from from plans p left join lateral(select * from plan_price_history where plan_id=p.id and effective_from<=now() order by effective_from desc,created_at desc limit 1) h on true;
create table coupons(id uuid primary key default gen_random_uuid(),code citext unique not null,percent_off integer not null,max_redemptions int not null,redeemed_count int default 0,valid_until timestamptz not null,active boolean default true);
create table demo_requests(id uuid primary key default gen_random_uuid(),clinic_name text not null,contact_name text not null,phone_e164 text not null,specialty text,doctors_range text,preferred_time text,status text default 'new',notes text,assigned_to uuid references platform_admins,demo_at timestamptz,consent_at timestamptz default now(),source text default 'landing',created_clinic_id uuid references public.clinics,created_at timestamptz default now());
create index on demo_requests(phone_e164,created_at);
create table demo_keys(key text primary key,request_id uuid references demo_requests,digest text);
create table demo_request_events(id uuid primary key default gen_random_uuid(),demo_request_id uuid references demo_requests,actor uuid references platform_admins,type text,payload jsonb,created_at timestamptz default now());
create table subscriptions(id uuid primary key default gen_random_uuid(),clinic_id uuid unique not null references public.clinics,plan_id uuid references plans not null,status text default 'trial' check(status in ('trial','active','past_due','suspended','cancelled','expired')),interval text default 'monthly',price_cents_locked int not null,coupon_id uuid references coupons,trial_ends_at timestamptz,current_period_start timestamptz default now(),current_period_end timestamptz not null,cancel_at_period_end boolean default false,feature_overrides jsonb default '{}',cancelled_at timestamptz,retention_review_at timestamptz,redacted_at timestamptz);
create table subscription_invoices(id uuid primary key default gen_random_uuid(),clinic_id uuid references public.clinics not null,number bigint generated always as identity,period_start timestamptz not null,period_end timestamptz not null,subtotal_cents bigint,vat_cents bigint,total_cents bigint,status text default 'draft',due_at timestamptz,paid_at timestamptz,method text,reference text,renewal_price int,created_at timestamptz default now());
create unique index on subscription_invoices(clinic_id,period_start) where status<>'void';
create table usage_counters(clinic_id uuid references public.clinics,month date,active_doctors int default 0,appointments int default 0,whatsapp_messages int default 0,sms_messages int default 0,primary key(clinic_id,month));
create table support_access_requests(id uuid primary key default gen_random_uuid(),clinic_id uuid references public.clinics not null,requested_by uuid references platform_admins,reason text,scope text default 'read' check(scope in ('read','write')),duration_minutes int check(duration_minutes between 1 and 1440),status text default 'pending',decided_by_user_id uuid references public.users,decided_at timestamptz,expires_at timestamptz,created_at timestamptz default now());
create table support_sessions(id uuid primary key default gen_random_uuid(),request_id uuid references support_access_requests unique,platform_admin_id uuid references platform_admins,started_at timestamptz default now(),ended_at timestamptz);
create table platform_audit_logs(id uuid primary key default gen_random_uuid(),actor_platform_admin_id uuid references platform_admins,action text not null,target_type text,target_id uuid,meta jsonb default '{}',ip text,created_at timestamptz default now());
create table notifications(id uuid primary key default gen_random_uuid(),dedupe text unique,event text not null,clinic_id uuid references public.clinics,target text not null,reference uuid,created_at timestamptz default now(),sent_at timestamptz,attempts int default 0,next_attempt timestamptz default now());
grant select,insert,update on demo_requests,plans,subscriptions,subscription_invoices,coupons,platform_settings,support_access_requests,support_sessions,platform_logins,notifications to app_platform;
grant delete on platform_logins to app_platform;
grant select,insert on demo_keys,demo_request_events,plan_price_history,platform_audit_logs to app_platform;
grant select on platform_admins,prices,usage_counters to app_platform;
grant update(last_step) on platform_admins to app_platform;
revoke update,delete on platform_audit_logs from app_platform,app_user,app_worker;

create view directory as select c.id,c.name,c.slug,c.created_at,c.phone,admin.email admin_email,admin.name admin_name,admin.id admin_id,admin.mfa_enabled from public.clinics c left join lateral(select u.id,u.email,u.name,u.mfa_enabled from public.memberships m join public.users u on u.id=m.user_id where m.clinic_id=c.id and m.active and m.role='clinic_admin' and u.status='active' order by m.created_at limit 1) admin on true;
grant select on directory to app_platform;
create function new_clinic(n text,slug text,contact text,mail text,ph text,pwh text,inv text) returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare cid uuid; uid uuid; did uuid; sid uuid;
begin
 insert into clinics(name,slug,phone) values(n,slug,ph) returning id into cid;
 perform set_config('app.clinic_id',cid::text,true);
 insert into users(email,name,password_hash,reset_hash,reset_until) values(mail,contact,pwh,inv,now()+interval '24 hours') returning id into uid;
 insert into memberships(user_id,role) values(uid,'clinic_admin');
 insert into doctors(display_name) values(contact) returning id into did;
 insert into doctor_schedules(doctor_id,weekday,start_time,end_time) select did,d,'09:00','17:00' from generate_series(0,6)d where d<>5;
 insert into services(name_ar,name_en,duration_minutes,price_cents) values('كشف','Consultation',30,0) returning id into sid;
 insert into service_doctors(service_id,doctor_id) values(sid,did);
 insert into message_templates(key,language,channel,status) select k,'ar','whatsapp','draft' from unnest(array['appointment_confirmation','appointment_cancelled','appointment_reminder_24h','appointment_reminder_2h'])k;
 return cid;
end $$;
create function admin_link(cid uuid,digest text,recover boolean) returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare u record;
begin
 select * into u from platform.directory where id=cid;
 if recover then
 update memberships set recovery_hash=digest,recovery_until=now()+interval '15 minutes',pending_secret=null where clinic_id=cid and user_id=u.admin_id and u.mfa_enabled;
 else
 update users set reset_hash=digest,reset_until=now()+interval '24 hours' where id=u.admin_id and first_login is null;
 end if;
 if found then return u.admin_email; end if;
 return null;
end $$;
create function usage_for(cid uuid) returns jsonb language sql security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object('active_doctors',(select count(*) from doctors where clinic_id=cid and active),'appointments',(select count(*) from appointments where clinic_id=cid and starts_at>=date_trunc('month',now()) and starts_at<date_trunc('month',now())+interval '1 month' and status not in ('held','expired')),'whatsapp_messages',coalesce(u.whatsapp_messages,0),'sms_messages',coalesce(u.sms_messages,0)) from (select 1)x left join platform.usage_counters u on u.clinic_id=cid and u.month=date_trunc('month',now())::date
$$;
create function current_subscription() returns jsonb language sql security definer set search_path=pg_catalog,public,platform as $$
 select to_jsonb(s)||jsonb_build_object('name_ar',p.name_ar,'name_en',p.name_en,'features',p.features||s.feature_overrides,'included_doctors',p.included_doctors,'included_messages',p.included_messages,'policy',g.message_policy,'usage',usage_for(s.clinic_id),'invoices',(select coalesce(jsonb_agg(i order by i.number desc),'[]') from subscription_invoices i where i.clinic_id=s.clinic_id and i.status<>'draft')) from subscriptions s join plans p on p.id=s.plan_id cross join platform_settings g where s.clinic_id=app_clinic_id()
$$;
create function policy() returns table(status text,features jsonb,doctors int,messages int,overage text) language sql security definer set search_path=pg_catalog,public,platform as $$
 select s.status,p.features||s.feature_overrides,p.included_doctors,p.included_messages,g.message_policy from subscriptions s join plans p on p.id=s.plan_id cross join platform_settings g where s.clinic_id=app_clinic_id()
$$;
create function requests() returns setof jsonb language sql security definer set search_path=pg_catalog,public,platform as $$
 select to_jsonb(r)||jsonb_build_object('email',a.email,'session_id',s.id,'status',case when r.expires_at<=now() and r.status='approved' then 'expired' else r.status end)
 from support_access_requests r join platform_admins a on a.id=r.requested_by left join support_sessions s on s.request_id=r.id and s.ended_at is null where r.clinic_id=app_clinic_id() order by r.created_at desc
$$;
create function decide(rid uuid,uid uuid,decision text,explicit_write boolean) returns boolean language plpgsql security definer set search_path=pg_catalog,public,platform as $$
declare aid uuid;
begin
 if not exists(select from memberships where user_id=uid and clinic_id=app_clinic_id() and active and role='clinic_admin') then return false;end if;
 update support_access_requests set status=decision,decided_by_user_id=uid,decided_at=now(),expires_at=case when decision='approved' then now()+make_interval(mins=>duration_minutes) else now() end where id=rid and clinic_id=app_clinic_id() and ((decision in ('approved','denied') and status='pending') or (decision='revoked' and status='approved')) and (scope='read' or explicit_write or decision<>'approved') returning requested_by into aid;
 if not found then return false;end if;
 if decision='revoked' then update support_sessions set ended_at=now() where request_id=rid and ended_at is null;end if;
 insert into platform_audit_logs(action,target_type,target_id,meta) values('support.'||decision,'request',rid,jsonb_build_object('clinic_admin',uid));
 insert into notifications(dedupe,event,clinic_id,target,reference) values(rid::text||decision,'support.'||decision,app_clinic_id(),'owner',rid);
 return true;
end $$;
create function session_scope(sid uuid,aid uuid) returns text language sql security definer set search_path=pg_catalog,public,platform as $$
 select r.scope from support_sessions s join support_access_requests r on r.id=s.request_id join platform_admins a on a.id=s.platform_admin_id where s.id=sid and s.platform_admin_id=aid and a.status='active' and r.requested_by=aid and r.clinic_id=app_clinic_id() and r.status='approved' and r.expires_at>now() and s.ended_at is null
$$;
create function message_permitted(reminder boolean) returns boolean language plpgsql security definer set search_path=pg_catalog,public,platform as $$
declare p record; used int;
begin
 select * into p from policy();
 if not found then return true;end if;
 if p.status in ('suspended','expired','cancelled') then return false;end if;
 if not reminder then return true;end if;
 perform pg_advisory_xact_lock(hashtextextended(app_clinic_id()::text,88));
 select whatsapp_messages+sms_messages into used from usage_counters where clinic_id=app_clinic_id() and month=date_trunc('month',now())::date;
 return coalesce((p.features->>'reminders')::boolean,false) and (p.overage='allow_overage' or coalesce(used,0)<p.messages);
end $$;
create function count_delivery() returns trigger language plpgsql security definer set search_path=pg_catalog,public,platform as $$
declare used int; m date:=date_trunc('month',now())::date;
begin
 insert into usage_counters(clinic_id,month,whatsapp_messages,sms_messages) values(new.clinic_id,m,(new.channel='whatsapp')::int,(new.channel='sms')::int) on conflict(clinic_id,month) do update set whatsapp_messages=usage_counters.whatsapp_messages+excluded.whatsapp_messages,sms_messages=usage_counters.sms_messages+excluded.sms_messages returning whatsapp_messages+sms_messages into used;
 if used*5>=(select messages*4 from policy()) then insert into notifications(dedupe,event,clinic_id,target) values(new.clinic_id::text||m::text,'quota80',new.clinic_id,'clinic') on conflict do nothing;end if;
 return new;
end $$;
create trigger metering after insert on public.outbound_messages for each row execute function count_delivery();
revoke all on all functions in schema platform from public;
grant execute on function new_clinic(text,text,text,text,text,text,text),admin_link(uuid,text,boolean),usage_for(uuid) to app_platform;
grant execute on function current_subscription(),policy(),requests(),decide(uuid,uuid,text,boolean),session_scope(uuid,uuid) to app_user;
grant execute on function message_permitted(boolean) to app_worker,app_user;
set local search_path=public;
