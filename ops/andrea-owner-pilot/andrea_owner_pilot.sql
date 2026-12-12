
-- OWNER-ONLY PRODUCTION PILOT PROPOSAL. Apply only after review; activates nothing.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
create table public.andrea_visit_config (
  organization_id uuid primary key,
  visits_calendar_id text not null check (btrim(visits_calendar_id) <> ''),
  calls_calendar_id text not null check (btrim(calls_calendar_id) <> ''),
  check (visits_calendar_id <> calls_calendar_id)
);

create table public.andrea_visit_pilot_allowlist (
 singleton boolean primary key default true check (singleton),
 epoch uuid not null unique default gen_random_uuid(),
 organization_id uuid not null,
 deal_id uuid not null,
 lead_id uuid not null,
 property_id uuid not null,
 owner_id uuid not null references auth.users(id),
 sender_sha256 bytea not null check(octet_length(sender_sha256)=32),
 opened_at timestamptz not null,
 closes_at timestamptz not null check(closes_at>opened_at and closes_at<=opened_at+interval '30 minutes'),
 revoked_at timestamptz
);
alter table public.andrea_visit_pilot_allowlist enable row level security;
revoke all on public.andrea_visit_pilot_allowlist from public,anon,authenticated,service_role;

-- No enrollment is performed by this migration. RPC reveals only boolean for caller.
create function public.andrea_visit_pilot_enabled() returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and coalesce(auth.jwt()->>'is_anonymous','false')<>'true'
 and exists(select 1 from public.andrea_visit_pilot_allowlist p
 join public.deals d on d.id=p.deal_id and d.organization_id=p.organization_id
   and d.lead_id=p.lead_id and d.property_id=p.property_id and d.assigned_to_user_id=p.owner_id and d.status='abierto'
 join public.profiles pr on pr.user_id=p.owner_id and pr.organization_id=p.organization_id
 where p.owner_id=auth.uid() and p.revoked_at is null and now()>=p.opened_at and now()<p.closes_at);
$$;
revoke all on function public.andrea_visit_pilot_enabled() from public,anon,authenticated,service_role;
grant execute on function public.andrea_visit_pilot_enabled() to authenticated;

create table public.andrea_visit_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  deal_id uuid not null references public.deals(id),
  lead_id uuid not null references public.leads(id),
  property_id uuid not null references public.properties(id),
  advisor_id uuid not null references auth.users(id),
  inbound_key text not null check(length(inbound_key) between 1 and 200),
  pilot_epoch uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null check(ends_at > starts_at),
  status text not null default 'pending' check(status in ('pending','approved','rejected','expired','confirmed','review')),
  urgency text not null check(urgency in ('hoy','pronto','normal')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decision text check(decision in ('approve','reject')),
  decision_key uuid unique,
  expected_calendar_id text not null,
  event_id text,
  confirmed_at timestamptz,
  appointment_id uuid unique,
  unique (organization_id,inbound_key),
  unique (expected_calendar_id,event_id)
);

create function public.andrea_visit_pilot_request_active(p_request_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.andrea_visit_requests r join public.andrea_visit_pilot_allowlist p on p.epoch=r.pilot_epoch
 join public.deals d on d.id=p.deal_id and d.organization_id=p.organization_id
  and d.lead_id=p.lead_id and d.property_id=p.property_id and d.assigned_to_user_id=p.owner_id and d.status='abierto'
 join public.profiles pr on pr.user_id=p.owner_id and pr.organization_id=p.organization_id
 where r.id=p_request_id and (auth.uid() is null or auth.uid()=r.advisor_id) and p.organization_id=r.organization_id and p.deal_id=r.deal_id
 and p.lead_id=r.lead_id and p.property_id=r.property_id and p.owner_id=r.advisor_id
 and p.revoked_at is null and now()>=p.opened_at and now()<p.closes_at);
$$;
revoke all on function public.andrea_visit_pilot_request_active(uuid) from public,anon,authenticated,service_role;
create index andrea_visit_advisor_queue on public.andrea_visit_requests(advisor_id,status,expires_at);
create table public.andrea_visit_outbox (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.andrea_visit_requests(id),
  kind text not null check (kind in ('advisor_email_requested','advisor_wa_requested','advisor_email_decision','calendar_create_verify','advisor_email_failure','advisor_email_confirmed','customer_confirmation_ready')),
  payload jsonb not null default '{}'::jsonb,
  state text not null default 'queued' check (state in ('queued','leased','sent','dead')),
  next_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_ref text,
  last_error_code text,
  unique (request_id,kind)
);
create index andrea_visit_outbox_due on public.andrea_visit_outbox(kind,next_at) where state in ('queued','leased');
alter table public.andrea_visit_config enable row level security;
alter table public.andrea_visit_requests enable row level security;
alter table public.andrea_visit_outbox enable row level security;
revoke all on public.andrea_visit_config, public.andrea_visit_requests, public.andrea_visit_outbox from public,anon,authenticated,service_role;
grant select (id,organization_id,deal_id,lead_id,property_id,advisor_id,starts_at,ends_at,status,urgency,expires_at,created_at,decided_at,confirmed_at,appointment_id)
 on public.andrea_visit_requests to authenticated;
grant select on public.andrea_visit_outbox,public.andrea_visit_config,public.andrea_visit_requests to service_role;
grant execute on function public.andrea_visit_pilot_request_active(uuid) to authenticated;
create policy andrea_visit_assigned_read on public.andrea_visit_requests for select to authenticated
 using ((select public.andrea_visit_pilot_enabled()) and (select auth.uid())=advisor_id and coalesce((select auth.jwt())->>'is_anonymous','false')<>'true' and exists (select 1 from public.profiles p where p.user_id=(select auth.uid()) and p.organization_id=andrea_visit_requests.organization_id) and exists (
  select 1 from public.deals d where d.id=deal_id and d.organization_id=andrea_visit_requests.organization_id
   and d.assigned_to_user_id=(select auth.uid()) and d.lead_id=andrea_visit_requests.lead_id
   and d.property_id=andrea_visit_requests.property_id)
 and public.andrea_visit_pilot_request_active(andrea_visit_requests.id));

-- Make the only new appointment writer, finalize(), bypass legacy external effects for
-- its exact verified row. All pre-existing/manual rows retain the old behavior.
alter table public.appointments add column andrea_visit_request_id uuid unique references public.andrea_visit_requests(id);
create function public.andrea_visit_assert_appt() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.andrea_visit_request_id is null then
   if tg_op='UPDATE' and old.andrea_visit_request_id is not null then raise exception 'andrea appointment link is immutable'; end if;
   return new;
 end if;
 if tg_op='UPDATE' and old.andrea_visit_request_id is distinct from new.andrea_visit_request_id then
   raise exception 'andrea appointment link is immutable';
 end if;
 if not exists(select 1 from public.andrea_visit_requests r where r.id=new.andrea_visit_request_id
     and r.appointment_id=new.id and r.status='confirmed' and r.event_id is not null
     and (r.organization_id,r.deal_id,r.lead_id,r.property_id,r.advisor_id,r.starts_at,r.ends_at)
         is not distinct from (new.organization_id,new.deal_id,new.lead_id,new.property_id,new.assigned_to_user_id,new.scheduled_at,new.end_at)) then
   raise exception 'andrea appointment requires verified request';
 end if;
 return new;
end;
$$;
revoke all on function public.andrea_visit_assert_appt() from public,anon,authenticated,service_role;
create trigger andrea_visit_guard_appointment before insert or update on public.appointments
 for each row execute function public.andrea_visit_assert_appt();
do $$
begin
 if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.appointments'::regclass
 and t.tgname='trg_notify_n8n_new_appointment' and t.tgtype=5 and t.tgenabled='O' and t.tgqual is null
 and t.tgfoid='public.notify_n8n_new_appointment()'::regprocedure) then
   raise exception 'legacy appointment trigger drift; reevaluate before applying';
 end if;
end;
$$;
drop trigger trg_notify_n8n_new_appointment on public.appointments;
create trigger trg_notify_n8n_new_appointment after insert on public.appointments
 for each row when (new.andrea_visit_request_id is null) execute function public.notify_n8n_new_appointment();

create function public.andrea_visit_intake(p_org uuid,p_deal uuid,p_lead uuid,p_property uuid,p_inbound_key text,
 p_start timestamptz,p_end timestamptz,p_verified_sender text,p_received_at timestamptz) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.andrea_visit_requests%rowtype; d public.deals%rowtype; cfg public.andrea_visit_config%rowtype; v_now timestamptz:=now(); pilot public.andrea_visit_pilot_allowlist%rowtype;
begin
 if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>interval '3 hours'
 or p_start<=v_now+interval '10 minutes' or p_start>v_now+interval '60 days' then raise exception 'invalid visit time'; end if;

 -- p_verified_sender/received_at must be fields from the verified recent Meta event, not from its text.
 if p_verified_sender is null or p_verified_sender !~ '^[0-9]{8,15}$' or p_received_at is null
   or p_received_at<v_now-interval '3 minutes' or p_received_at>v_now+interval '30 seconds'
   or p_inbound_key is null or p_inbound_key !~ '^wamid[.][A-Za-z0-9_+=/-]{10,190}$' then
   raise exception 'valid signed owner message required';
 end if;
 select * into strict pilot from public.andrea_visit_pilot_allowlist
 where organization_id=p_org and deal_id=p_deal and lead_id=p_lead and property_id=p_property
 and sender_sha256=sha256(convert_to(p_verified_sender,'UTF8'))
 and revoked_at is null and v_now>=opened_at and v_now<closes_at
 and p_received_at>=opened_at and p_received_at<closes_at for share;
 select * into strict cfg from public.andrea_visit_config where organization_id=p_org;
 select * into strict d from public.deals where id=p_deal and organization_id=p_org and lead_id=p_lead and property_id=p_property
   and assigned_to_user_id=pilot.owner_id and status='abierto' for update;
 if not exists(select 1 from public.leads where id=p_lead and organization_id=p_org)
 or not exists(select 1 from public.properties where id=p_property and organization_id=p_org)
 or not exists(select 1 from public.profiles p join auth.users u on u.id=p.user_id
               where p.user_id=d.assigned_to_user_id and p.organization_id=p_org and u.email_confirmed_at is not null and u.email is not null) then
   raise exception 'visit records or advisor identity do not match';
 end if;
 insert into public.andrea_visit_requests(organization_id,deal_id,lead_id,property_id,advisor_id,inbound_key,
 pilot_epoch,starts_at,ends_at,urgency,expires_at,expected_calendar_id)
 values(p_org,p_deal,p_lead,p_property,d.assigned_to_user_id,p_inbound_key,pilot.epoch,p_start,p_end,
   case when (p_start at time zone 'America/Guatemala')::date=(v_now at time zone 'America/Guatemala')::date then 'hoy'
     when p_start-v_now<=interval '24 hours' then 'pronto' else 'normal' end,
   least(pilot.closes_at,p_start-interval '10 minutes'),cfg.visits_calendar_id)
 on conflict (organization_id,inbound_key) do nothing returning * into r;
 if not found then
   select * into strict r from public.andrea_visit_requests where organization_id=p_org and inbound_key=p_inbound_key;
   if (r.deal_id,r.lead_id,r.property_id,r.advisor_id,r.starts_at,r.ends_at,r.pilot_epoch) is distinct from
      (p_deal,p_lead,p_property,d.assigned_to_user_id,p_start,p_end,pilot.epoch) then raise exception 'idempotency key conflicts'; end if;
   return jsonb_build_object('id',r.id,'status',r.status,'replay',true);
 end if;
 insert into public.andrea_visit_outbox(request_id,kind,payload)
 values (r.id,'advisor_email_requested',jsonb_build_object('advisor_id',r.advisor_id,'urgency',r.urgency)),
        (r.id,'advisor_wa_requested',jsonb_build_object('advisor_id',r.advisor_id,'urgency',r.urgency));
 return jsonb_build_object('id',r.id,'status',r.status,'replay',false);
end;
$$;
create function public.andrea_visit_decide(p_request_id uuid,p_decision text,p_decision_key uuid)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.andrea_visit_requests%rowtype; v_user uuid:=auth.uid();
begin
 if v_user is null or coalesce(auth.jwt()->>'is_anonymous','false')='true' then raise exception 'authenticated advisor required'; end if;
 if p_decision_key is null or p_decision is null or p_decision not in ('approve','reject') then raise exception 'invalid decision'; end if;
 select * into strict r from public.andrea_visit_requests where id=p_request_id and advisor_id=v_user for update;
 if not public.andrea_visit_pilot_request_active(r.id) then raise exception 'owner pilot off'; end if;
 if not exists(select 1 from public.deals d where d.id=r.deal_id and d.organization_id=r.organization_id and d.lead_id=r.lead_id
   and d.property_id=r.property_id and d.assigned_to_user_id=v_user and d.status='abierto' for update)
 or not exists(select 1 from public.profiles p where p.user_id=v_user and p.organization_id=r.organization_id) then
   raise exception 'visit assignment or active deal changed';
 end if;
 if r.decision_key=p_decision_key then
   if r.decision<>p_decision then raise exception 'decision key already used'; end if;
   return jsonb_build_object('id',r.id,'status',r.status);
 end if;
 if r.status<>'pending' then raise exception 'visit is not pending'; end if;
 if now()>=r.expires_at then
   update public.andrea_visit_requests set status='expired' where id=r.id;
   return jsonb_build_object('id',r.id,'status','expired');
 end if;
 r.status:=case when p_decision='approve' then 'approved' else 'rejected' end;
 update public.andrea_visit_requests set status=r.status,decision=p_decision,decision_key=p_decision_key,decided_at=now() where id=r.id;
 insert into public.andrea_visit_outbox(request_id,kind,payload)
 values(r.id,'advisor_email_decision',jsonb_build_object('advisor_id',v_user,'decision',p_decision));
 if p_decision='approve' then
   insert into public.andrea_visit_outbox(request_id,kind,payload)
   values(r.id,'calendar_create_verify',jsonb_build_object('calendar_id',r.expected_calendar_id,
     'event_id','andrea'||replace(r.id::text,'-','')));
 end if;
 return jsonb_build_object('id',r.id,'status',r.status);
end;
$$;

create function public.andrea_visit_lease(p_kind text)
 returns setof public.andrea_visit_outbox language plpgsql security definer set search_path='' as $$
begin
 return query with picked as (
   select o.id from public.andrea_visit_outbox o
   where o.kind=p_kind and o.kind<>'customer_confirmation_ready'
   and exists(select 1 from public.andrea_visit_requests r where r.id=o.request_id and public.andrea_visit_pilot_request_active(r.id)) and ((o.state='queued' and o.next_at<=now()) or (o.state='leased' and o.lease_until<=now()))
   order by o.next_at,o.id limit 10 for update skip locked
 ) update public.andrea_visit_outbox o
 set state='leased', lease_until=now()+interval '3 minutes', lease_token=gen_random_uuid(),attempts=o.attempts+1
 from picked where o.id=picked.id returning o.*;
end;
$$;
create function public.andrea_visit_mail_target(p_job uuid,p_token uuid)
 returns text language plpgsql security definer set search_path='' as $$
declare v_email text;
begin
 select u.email into strict v_email from public.andrea_visit_outbox o
 join public.andrea_visit_requests r on r.id=o.request_id
 join public.deals d on d.id=r.deal_id and d.organization_id=r.organization_id and d.assigned_to_user_id=r.advisor_id
  and d.lead_id=r.lead_id and d.property_id=r.property_id
 join auth.users u on u.id=r.advisor_id and u.email_confirmed_at is not null and u.email is not null
 where o.id=p_job and o.lease_token=p_token and o.state='leased' and o.lease_until>now() and o.kind like 'advisor_email_%'
 and public.andrea_visit_pilot_request_active(r.id)
 and exists (select 1 from public.profiles p where p.user_id=r.advisor_id and p.organization_id=r.organization_id);
 return v_email;
end;
$$;

create function public.andrea_visit_check_wa_target(p_job uuid,p_token uuid,p_candidate text)
 returns boolean language sql stable security definer set search_path='' as $$
 select p_candidate is not null and p_candidate ~ '^[0-9]{8,15}$' and exists (
 select 1 from public.andrea_visit_outbox o join public.andrea_visit_requests r on r.id=o.request_id
 join public.andrea_visit_pilot_allowlist p on p.epoch=r.pilot_epoch
 where o.id=p_job and o.lease_token=p_token and o.state='leased' and o.lease_until>now()
 and o.kind='advisor_wa_requested' and public.andrea_visit_pilot_request_active(r.id)
 and p.sender_sha256=sha256(convert_to(p_candidate,'UTF8')));
$$;
revoke all on function public.andrea_visit_check_wa_target(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.andrea_visit_check_wa_target(uuid,uuid,text) to service_role;

create function public.andrea_visit_job_result(p_job uuid,p_token uuid,p_ref text,p_error_code text,p_permanent boolean default false)
 returns void language plpgsql security definer set search_path='' as $$
declare o public.andrea_visit_outbox%rowtype; r public.andrea_visit_requests%rowtype; v_dead boolean;
begin
 select * into strict o from public.andrea_visit_outbox where id=p_job;
 -- Lock visit before outbox; same order as finalize().
 select * into strict r from public.andrea_visit_requests where id=o.request_id for update;
 select * into strict o from public.andrea_visit_outbox
 where id=p_job and lease_token=p_token and state='leased' and lease_until>now() for update;
 if p_error_code is null then
   if o.kind='calendar_create_verify' or nullif(btrim(p_ref),'') is null or length(p_ref)>512 then raise exception 'invalid receipt'; end if;
   update public.andrea_visit_outbox set state='sent',sent_at=now(),provider_ref=p_ref,lease_until=null,lease_token=null where id=o.id;
   return;
 end if;
 if p_error_code !~ '^[a-z0-9_]{1,60}$' then raise exception 'use a safe error code only'; end if;
 v_dead:=coalesce(p_permanent,false) or o.attempts>=5 or
   (o.kind='calendar_create_verify' and now()+interval '1 minute'>=r.starts_at);
 update public.andrea_visit_outbox set state=case when v_dead then 'dead' else 'queued' end,
  next_at=now()+make_interval(mins=>least(30,greatest(1, (2^least(o.attempts,5))::int))),
  lease_until=null,lease_token=null,last_error_code=p_error_code where id=o.id;
 if o.kind='calendar_create_verify' and v_dead and r.status='approved' then
   update public.andrea_visit_requests set status='review' where id=r.id;
   insert into public.andrea_visit_outbox(request_id,kind,payload)
    values(r.id,'advisor_email_failure',jsonb_build_object('advisor_id',r.advisor_id,'error_code',p_error_code)) on conflict do nothing;
 end if;
end;
$$;


create function public.andrea_visit_calendar_context(p_job uuid,p_token uuid)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare v jsonb;
begin
 select jsonb_build_object('id',r.id,'organization_id',r.organization_id,'lead_id',r.lead_id,
   'property_id',r.property_id,'deal_id',r.deal_id,'advisor_id',r.advisor_id,'starts_at',r.starts_at,
   'ends_at',r.ends_at,'calendar_id',r.expected_calendar_id,'event_id',o.payload->>'event_id',
   'status',r.status,'expected_calendar_id',r.expected_calendar_id) into strict v
 from public.andrea_visit_outbox o
 join public.andrea_visit_requests r on r.id=o.request_id and r.status='approved' and r.decision='approve' and r.decided_at is not null and r.starts_at>now()
 join public.andrea_visit_config cfg on cfg.organization_id=r.organization_id and cfg.visits_calendar_id=r.expected_calendar_id
                                               and cfg.calls_calendar_id<>r.expected_calendar_id
 join public.deals d on d.id=r.deal_id and d.organization_id=r.organization_id and d.lead_id=r.lead_id
                  and d.property_id=r.property_id and d.assigned_to_user_id=r.advisor_id and d.status='abierto'
 join public.leads l on l.id=r.lead_id and l.organization_id=r.organization_id
 join public.properties p on p.id=r.property_id and p.organization_id=r.organization_id
 where o.id=p_job and o.lease_token=p_token and o.state='leased' and o.lease_until>now() and o.kind='calendar_create_verify'
 and public.andrea_visit_pilot_request_active(r.id)
 and exists (select 1 from public.profiles up where up.user_id=r.advisor_id and up.organization_id=r.organization_id);
 return v;
end;
$$;

-- Only an authenticated server adapter holding the lease calls this RPC after Google events.get.
-- p_event must be the normalized authoritative GET result, never the model's/callback payload.
create function public.andrea_visit_finalize(p_job uuid,p_token uuid,p_event jsonb)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.andrea_visit_outbox%rowtype; r public.andrea_visit_requests%rowtype; d public.deals%rowtype;
 cfg public.andrea_visit_config%rowtype; target public.deal_stages%rowtype; current_stage public.deal_stages%rowtype;
 v_appt uuid:=gen_random_uuid(); v_eid text; v_priv jsonb;
begin
 select * into strict o from public.andrea_visit_outbox where id=p_job and kind='calendar_create_verify';
 select * into strict r from public.andrea_visit_requests where id=o.request_id for update;
 select * into strict o from public.andrea_visit_outbox where id=p_job and kind='calendar_create_verify' for update;
 if r.status='confirmed' and o.state='sent' then
   return jsonb_build_object('id',r.id,'status',r.status,'appointment_id',r.appointment_id);
 end if;
 if not public.andrea_visit_pilot_request_active(r.id) or o.state<>'leased' or o.lease_token is distinct from p_token or o.lease_until is null or o.lease_until<=now()
 or r.status<>'approved' or r.decision<>'approve' or r.decision_key is null or r.decided_at is null or now()>=r.starts_at then
   raise exception 'valid calendar lease and approved future visit required';
 end if;
 select * into strict cfg from public.andrea_visit_config where organization_id=r.organization_id;
 v_eid:='andrea'||replace(r.id::text,'-',''); v_priv:=p_event#>'{extendedProperties,private}';
 if (p_event->>'calendar_id',p_event->>'id',p_event->>'status',
     (p_event#>>'{start,dateTime}')::timestamptz,(p_event#>>'{end,dateTime}')::timestamptz,
     v_priv->>'request_id',v_priv->>'organization_id',v_priv->>'lead_id',v_priv->>'property_id',v_priv->>'deal_id',v_priv->>'advisor_id')
   is distinct from (r.expected_calendar_id,v_eid,'confirmed',r.starts_at,r.ends_at,
     r.id::text,r.organization_id::text,r.lead_id::text,r.property_id::text,r.deal_id::text,r.advisor_id::text)
   or r.expected_calendar_id is distinct from cfg.visits_calendar_id or r.expected_calendar_id=cfg.calls_calendar_id then
   raise exception 'calendar event does not match the approved visit';
 end if;
 select * into strict d from public.deals where id=r.deal_id and organization_id=r.organization_id and lead_id=r.lead_id
  and property_id=r.property_id and assigned_to_user_id=r.advisor_id and status='abierto' for update;
 if not exists(select 1 from public.leads where id=r.lead_id and organization_id=r.organization_id)
 or not exists(select 1 from public.properties where id=r.property_id and organization_id=r.organization_id)
 or not exists(select 1 from public.profiles where user_id=r.advisor_id and organization_id=r.organization_id) then
   raise exception 'visit context changed';
 end if;
 select * into strict target from public.deal_stages where organization_id=r.organization_id and slug='visita-agendada';
 if target.position is null or target.is_won is true or target.is_lost is true then raise exception 'invalid target stage'; end if;
 if d.stage_id is not null then
   select * into strict current_stage from public.deal_stages where id=d.stage_id and organization_id=r.organization_id;
   if current_stage.position is null or current_stage.is_won is true or current_stage.is_lost is true then raise exception 'invalid current stage'; end if;
 end if;
 update public.andrea_visit_requests set status='confirmed',event_id=v_eid,confirmed_at=now(),appointment_id=v_appt where id=r.id;
 insert into public.appointments(id,organization_id,deal_id,property_id,lead_id,assigned_to_user_id,scheduled_at,end_at,status,created_by,andrea_visit_request_id)
 values(v_appt,r.organization_id,d.id,r.property_id,r.lead_id,r.advisor_id,r.starts_at,r.ends_at,'agendada',r.advisor_id,r.id);
 if d.stage_id is null or current_stage.position<target.position then
    update public.deals set stage_id=target.id,updated_at=now() where id=d.id;
 end if;
 update public.andrea_visit_outbox set state='sent',sent_at=now(),provider_ref=v_eid,lease_token=null,lease_until=null where id=o.id;
 insert into public.andrea_visit_outbox (request_id,kind,payload) values
  (r.id,'advisor_email_confirmed',jsonb_build_object('advisor_id',r.advisor_id,'appointment_id',v_appt)),
  (r.id,'customer_confirmation_ready',jsonb_build_object('appointment_id',v_appt));
 return jsonb_build_object('id',r.id,'status','confirmed','appointment_id',v_appt);
end;
$$;

revoke all on function public.andrea_visit_intake(uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,text,timestamptz),
 public.andrea_visit_decide(uuid,text,uuid), public.andrea_visit_lease(text), public.andrea_visit_mail_target(uuid,uuid),
 public.andrea_visit_job_result(uuid,uuid,text,text,boolean), public.andrea_visit_calendar_context(uuid,uuid), public.andrea_visit_finalize(uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.andrea_visit_decide(uuid,text,uuid) to authenticated;
grant execute on function public.andrea_visit_intake(uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,text,timestamptz),
 public.andrea_visit_lease(text), public.andrea_visit_mail_target(uuid,uuid),
 public.andrea_visit_job_result(uuid,uuid,text,text,boolean), public.andrea_visit_calendar_context(uuid,uuid), public.andrea_visit_finalize(uuid,uuid,jsonb) to service_role;
commit;
