// Provider adapter. Caller supplies a trusted, authenticated lease and server-side clients.
// No credentials or email/WhatsApp/calendar recipients are stored on this module.
const keys = ['request_id','organization_id','lead_id','property_id','deal_id','advisor_id'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const eqTime = (x,y) => iso(x) && iso(y) && Date.parse(x) === Date.parse(y);
function check(payload, event, googleId) {
  return event?.id === googleId && event.status === 'confirmed'
    && !(event.attendees?.length) && eqTime(event.start?.dateTime,payload.starts_at)
    && eqTime(event.end?.dateTime,payload.ends_at)
    && keys.every(k => event.extendedProperties?.private?.[k] === payload[k]);
}
export async function runCalendarLease(job, { qaCalendar, api, db, now=Date.now() }) {
  if (job?.kind !== 'calendar_create_verify' || !uuid.test(job?.id??'') ||
      !uuid.test(job?.lease_token??'') || !iso(job?.lease_until) || Date.parse(job.lease_until)<=now)
    return {ok:false, reason:'unauthenticated_or_expired_lease'};
  const cfg=job.payload;
  const finish=(error, permanent=false)=>db.result({p_job:job.id,p_token:job.lease_token,p_ref:null,p_error_code:error,p_permanent:permanent});
  if(!qaCalendar || qaCalendar==='primary' || cfg?.calendar_id!==qaCalendar || !uuid.test(job.request_id??''))
    return finish('invalid_visit_or_calendar_config',true);
  let req;
  try { req=await db.calendarContext({p_job:job.id,p_token:job.lease_token}); }
  catch { return finish('visit_preflight_not_verified'); }
  if(!req || req.id!==job.request_id || req.expected_calendar_id!==qaCalendar || req.status!=='approved')
    return finish('visit_has_no_current_crm_approval',true);
  const p={...req,request_id:req.id};
  if(!keys.every(k=>uuid.test(p?.[k]??'')) ||
     !iso(p.starts_at)||!iso(p.ends_at)||Date.parse(p.starts_at)<=now||Date.parse(p.ends_at)<=Date.parse(p.starts_at))
    return finish('invalid_visit_or_calendar_config',true);
  const googleId='andrea'+p.request_id.replace(/-/g,'').toLowerCase();
  if(cfg.event_id!==googleId||req.event_id!==googleId)return finish('invalid_calendar_event_key',true);
  const read=()=>api.eventsGet(qaCalendar, googleId);
  let result;
  try{
    result=await read();
    if(result.status===404){
      const body={id:googleId,summary:'ALTUM · Visita inmobiliaria (QA)',
        start:{dateTime:p.starts_at,timeZone:'America/Guatemala'},
        end:{dateTime:p.ends_at,timeZone:'America/Guatemala'},
        extendedProperties:{private:Object.fromEntries(keys.map(k=>[k,p[k]]))}};
      const created=await api.eventsInsert(qaCalendar,body,{sendUpdates:'none'});
      if(![200,201,409].includes(created.status))
        return finish('calendar_insert_'+created.status,[400,401,403].includes(created.status));
      result=await read(); // A write or 409 never authorizes CRM changes by itself.
    }
  }catch{ return finish('calendar_provider_timeout_or_transport'); }
  if(result.status!==200)return finish('calendar_get_'+result.status,[400,401,403].includes(result.status));
  if(!check(p,result.body,googleId))return finish('calendar_event_does_not_match',true);
  const e=result.body;
  // Finalizer independently checks the same request, lead, deal, property, advisor and times.
  return db.finalize({p_job:job.id,p_token:job.lease_token,p_event:{
    calendar_id:qaCalendar,id:e.id,status:e.status,start:e.start,end:e.end,
    extendedProperties:{private:e.extendedProperties.private}
  }});
}
