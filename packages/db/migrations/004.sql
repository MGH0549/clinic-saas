create function invalidate_availability() returns trigger language plpgsql as $$
begin
perform pg_notify('availability_changed',coalesce(new.clinic_id,old.clinic_id)::text);
return null;
end$$;
do $$declare t text; begin
foreach t in array array['doctor_schedules','doctors','schedule_exceptions','service_doctors','services','appointments'] loop
execute format('create trigger invalidate after insert or update or delete on %I for each row execute function invalidate_availability()',t);
end loop;
end$$;
create function invalidate_settings() returns trigger language plpgsql as $$
begin
perform pg_notify('availability_changed',new.id::text);
return null;
end$$;
create trigger invalidate after update on clinics for each row execute function invalidate_settings();
