import { one, sql, rows, type Tx } from '../../../packages/db/index.ts'
export async function notify(
  tx: Tx,
  event: string,
  target: string,
  cid: string | null,
  ref: string,
  suffix = '',
) {
  await sql`insert into notifications(dedupe,event,target,clinic_id,reference) values(${[event, target, ref, suffix].join(':')},${event},${target},${cid},${ref}) on conflict do nothing`.execute(
    tx,
  )
}
export async function draft(tx: Tx, cid: string) {
  return one(
    tx,
    sql`with inputs as (
 select s.*,g.*,coalesce(h.price_cents,s.price_cents_locked) renewal,coalesce(c.percent_off,0) discount,
 case when g.message_policy='allow_overage' then greatest(0,coalesce(u.whatsapp_messages+u.sms_messages,0)-p.included_messages)::bigint*g.extra_message_price_cents else 0 end extras
 from subscriptions s join plans p on p.id=s.plan_id cross join platform_settings g left join coupons c on c.id=s.coupon_id
 left join usage_counters u on u.clinic_id=s.clinic_id and u.month=(date_trunc('month',now())-interval '1 month')::date
 left join lateral(select price_cents from plan_price_history where plan_id=s.plan_id and migrate and effective_from<=s.current_period_end order by effective_from desc,created_at desc limit 1) h on true
 where s.clinic_id=${cid} and s.status in ('active','trial','expired','past_due') and not cancel_at_period_end for update of s
 ), amounts as(select *,round(renewal::numeric*(case when interval='annual' then 12*(100-annual_discount_percent)/100.0 else 1 end)*(100-discount)/100)+extras sub from inputs)
 insert into subscription_invoices(clinic_id,period_start,period_end,subtotal_cents,vat_cents,total_cents,due_at,renewal_price)
 select clinic_id,current_period_end,current_period_end+(case when interval='annual' then interval '1 year' else interval '1 month' end),sub,round(sub*vat_percent/100),sub+round(sub*vat_percent/100),current_period_end,renewal from amounts on conflict do nothing returning *`,
  )
}
export async function maintenance(tx: Tx) {
  if (!(await one(tx, sql`select pg_try_advisory_xact_lock(773184) ok`))?.ok) return
  await sql`delete from platform_logins where expires<=now() or touched<now()-interval '15 minutes'`.execute(
    tx,
  )
  await sql`with expired as(update support_access_requests set status='expired' where expires_at<=now() and status='approved' returning id) update support_sessions set ended_at=now() where request_id in(select id from expired) and ended_at is null`.execute(
    tx,
  )
  await sql`update subscription_invoices set status='overdue' where status='issued' and due_at<now()`.execute(
    tx,
  )
  await sql`with changes as (
 update subscriptions s set status=case when status='trial' then 'expired' when status='active' then 'past_due' else 'suspended' end from platform_settings g
 where (s.status='trial' and trial_ends_at+make_interval(days=>grace_days_after_trial)<now()) or (s.status in ('active','past_due') and exists(select from subscription_invoices where clinic_id=s.clinic_id and status='overdue' and (s.status='active' or due_at+make_interval(days=>suspend_after_overdue_days)<now())))
 returning s.clinic_id,s.status)
 insert into platform_audit_logs(action,target_type,target_id) select 'lifecycle.'||status,'clinic',clinic_id from changes`.execute(
    tx,
  )
  for (const s of await rows<{ clinic_id: string; status: string; current_period_end: Date }>(
    tx,
    sql`select s.* from subscriptions s where status in ('trial','active') and current_period_end<now()+interval '7 days' and not cancel_at_period_end and not exists(select from subscription_invoices i where i.clinic_id=s.clinic_id and i.period_start=s.current_period_end and i.status<>'void') limit 100`,
  )) {
    const invoice = await draft(tx, s.clinic_id)
    if (invoice)
      await sql`insert into platform_audit_logs(action,target_type,target_id) values('invoice.draft','invoice',${invoice.id})`.execute(
        tx,
      )
  }
  for (const s of await rows<{ clinic_id: string; current_period_end: Date }>(
    tx,
    sql`select * from subscriptions where status='trial' and trial_ends_at between now() and now()+interval '3 days'`,
  ))
    for (const dest of ['owner', 'clinic'])
      await notify(
        tx,
        'trial_ending',
        dest,
        s.clinic_id,
        s.clinic_id,
        s.current_period_end.toISOString(),
      )
  for (const i of await rows<{ id: string; clinic_id: string; days: number }>(
    tx,
    sql`select id,clinic_id,current_date-due_at::date days from subscription_invoices where status in ('issued','overdue') and due_at::date<=current_date`,
  )) {
    for (const day of [0, 3, 7])
      if (i.days === day) await notify(tx, 'due' + day, 'clinic', i.clinic_id, i.id)
    if (i.days > 0) await notify(tx, 'overdue', 'owner', i.clinic_id, i.id)
  }
  const endpoint = process.env.PLATFORM_NOTIFY_URL,
    secret = process.env.PLATFORM_NOTIFY_SECRET
  if (!endpoint?.startsWith('https://') || !secret) return
  const batch = await rows(
    tx,
    sql`select n.id,n.event,n.target,n.reference,case when n.target='clinic' then c.admin_email else ${process.env.OWNER_NOTIFY_EMAIL ?? null} end email,case when n.target='clinic' then c.phone else ${process.env.OWNER_NOTIFY_WHATSAPP ?? null} end whatsapp,c.name,d.clinic_name,d.contact_name,d.phone_e164,i.number,i.total_cents,i.due_at from notifications n left join directory c on c.id=n.clinic_id left join demo_requests d on d.id=n.reference left join subscription_invoices i on i.id=n.reference where sent_at is null and attempts<10 and next_attempt<=now() order by n.created_at limit 5 for update of n skip locked`,
  )
  for (const msg of batch) {
    const ok = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + secret,
        'Idempotency-Key': String(msg.id),
      },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(3000),
    })
      .then((r) => r.ok)
      .catch(() => false)
    await sql`update notifications set sent_at=case when ${ok} then now() end,attempts=attempts+1,next_attempt=now()+interval '15 minutes' where id=${msg.id}`.execute(
      tx,
    )
  }
}
