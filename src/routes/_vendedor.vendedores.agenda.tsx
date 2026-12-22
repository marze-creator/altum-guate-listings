import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import { CalendarPlus, CheckCircle2, Clock, Plus, RefreshCw } from "lucide-react";
import { ACTIVITY_TYPES, CrmActivity, safeDate } from "@/lib/crm";
import { AgendaDealDetail } from "@/components/agenda-deal-detail";

export const Route = createFileRoute("/_vendedor/vendedores/agenda")({
  head: () => ({ meta: [{ title: "Agenda CRM — ALTUM GROUP" }, { name: "robots", content: "noindex" }] }),
  component: AgendaPage,
});

type ConfirmedAndreaVisit = {
  id: string;
  scheduled_at: string;
  end_at: string | null;
  deal_id: string | null;
  lead_id: string | null;
  assigned_to_user_id: string;
  andrea_visit_request_id: string;
  leads?: { full_name: string } | null;
  properties?: { title: string } | null;
};
const VISIT_SELECT = "id,scheduled_at,end_at,deal_id,lead_id,assigned_to_user_id,andrea_visit_request_id,leads(full_name),properties(title)";
const ACTIVITY_SELECT = "id,title,type,status,notes,due_at,deal_id,lead_id,assigned_to_user_id,created_at,deals(id,title),leads(id,full_name,phone)";

function getGuatemalaDayBounds(reference = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Guatemala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(reference);
  const value = (type: "year" | "month" | "day") => parts.find((part) => part.type === type)?.value;
  const year = value("year");
  const month = value("month");
  const day = value("day");

  if (!year || !month || !day) throw new Error("No se pudo calcular la fecha de Guatemala");

  const todayStart = new Date(`${year}-${month}-${day}T00:00:00-06:00`);
  const tomorrowStart = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);

  return {
    todayStart,
    tomorrowStart,
    todayStartIso: todayStart.toISOString(),
    tomorrowStartIso: tomorrowStart.toISOString(),
  };
}

function AgendaPage() {
  const { user } = useAuth();
  const [activities, setActivities] = useState<CrmActivity[]>([]);
  const [confirmedVisits, setConfirmedVisits] = useState<ConfirmedAndreaVisit[]>([]);
  const [visitsError, setVisitsError] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [deals, setDeals] = useState<{ id: string; title: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [openContext, setOpenContext] = useState<{ dealId: string; activityId: string } | null>(null);
  const [form, setForm] = useState({ title: "", type: "seguimiento", due_at: "", deal_id: "", notes: "" });

  useEffect(() => {
    if (!user) return;
    load();
  }, [user]);

  async function load() {
    setLoading(true);
    const db = supabase as any;

    try {
      const { todayStartIso, tomorrowStartIso } = getGuatemalaDayBounds();
      const [overdueResult, todayResult, upcomingResult, undatedResult, completedResult, dealsResult, visitsResult] = await Promise.all([
        db
          .from("activities")
          .select(ACTIVITY_SELECT)
          .neq("status", "completada")
          .not("due_at", "is", null)
          .lt("due_at", todayStartIso)
          .order("due_at", { ascending: true, nullsFirst: false }),
        db
          .from("activities")
          .select(ACTIVITY_SELECT)
          .neq("status", "completada")
          .gte("due_at", todayStartIso)
          .lt("due_at", tomorrowStartIso)
          .order("due_at", { ascending: true, nullsFirst: false }),
        db
          .from("activities")
          .select(ACTIVITY_SELECT)
          .neq("status", "completada")
          .gte("due_at", tomorrowStartIso)
          .order("due_at", { ascending: true, nullsFirst: false }),
        db
          .from("activities")
          .select(ACTIVITY_SELECT)
          .neq("status", "completada")
          .is("due_at", null)
          .order("created_at", { ascending: false }),
        db
          .from("activities")
          .select("id", { count: "exact", head: true })
          .eq("status", "completada"),
        db.from("deals").select("id,title").order("created_at", { ascending: false }).limit(200),
        db.from("appointments")
          .select(VISIT_SELECT)
          .eq("assigned_to_user_id", user!.id)
          .eq("status", "agendada")
          .not("andrea_visit_request_id", "is", null)
          .gte("scheduled_at", todayStartIso)
          .order("scheduled_at", { ascending: true }),
      ]);

      const activityResults = [overdueResult, todayResult, upcomingResult, undatedResult];
      const firstError = [...activityResults, completedResult].find((result) => result.error)?.error;
      if (firstError) {
        toast.error(firstError.message + ". Revisa si ya aplicaste la migración del CRM.");
      }

      setVisitsError(Boolean(visitsResult.error));
      setConfirmedVisits(visitsResult.error ? [] : (visitsResult.data ?? []) as ConfirmedAndreaVisit[]);
      setActivities(activityResults.flatMap((result) => result.data ?? []) as CrmActivity[]);
      setCompletedCount(completedResult.count ?? 0);
      setDeals((dealsResult.data ?? []) as { id: string; title: string }[]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo cargar la agenda");
    } finally {
      setLoading(false);
    }
  }

  async function createActivity() {
    if (!user) return;
    if (!form.title.trim()) return toast.error("Agrega un título");
    const { error } = await (supabase as any).from("activities").insert({
      title: form.title.trim(),
      type: form.type,
      due_at: form.due_at ? new Date(form.due_at).toISOString() : null,
      deal_id: form.deal_id || null,
      notes: form.notes.trim() || null,
      assigned_to_user_id: user.id,
      created_by: user.id,
    });
    if (error) return toast.error(error.message);
    toast.success("Actividad creada");
    setShowForm(false);
    setForm({ title: "", type: "seguimiento", due_at: "", deal_id: "", notes: "" });
    load();
  }

  async function completeActivity(id: string) {
    const completedAt = new Date().toISOString();
    const previous = activities;
    const previousCompletedCount = completedCount;
    const wasActive = activities.some((row) => row.id === id && row.status !== "completada");
    setActivities((rows) => rows.map((row) => row.id === id ? { ...row, status: "completada" } : row));
    if (wasActive) setCompletedCount((count) => count + 1);

    const { error } = await (supabase as any)
      .from("activities")
      .update({ status: "completada", completed_at: completedAt })
      .eq("id", id);
    if (error) {
      setActivities(previous);
      setCompletedCount(previousCompletedCount);
      return toast.error(error.message);
    }
    toast.success("Actividad completada");
  }

  function handleActivityCompleted(id: string) {
    const wasActive = activities.some((row) => row.id === id && row.status !== "completada");
    setActivities((rows) => rows.map((row) => row.id === id ? { ...row, status: "completada" } : row));
    if (wasActive) setCompletedCount((count) => count + 1);
  }

  const grouped = useMemo(() => {
    const { todayStart, tomorrowStart } = getGuatemalaDayBounds();
    const todayStartTime = todayStart.getTime();
    const tomorrowStartTime = tomorrowStart.getTime();

    const visitToday = confirmedVisits.filter((item) => {
      const at = Date.parse(item.scheduled_at);
      return at >= todayStartTime && at < tomorrowStartTime;
    });
    const visitUpcoming = confirmedVisits.filter((item) => Date.parse(item.scheduled_at) >= tomorrowStartTime);
    return {
      visitToday, visitUpcoming,
      overdue: activities.filter((item) => item.status !== "completada" && item.due_at && new Date(item.due_at).getTime() < todayStartTime),
      today: activities.filter((item) => {
        if (item.status === "completada" || !item.due_at) return false;
        const dueAt = new Date(item.due_at).getTime();
        return dueAt >= todayStartTime && dueAt < tomorrowStartTime;
      }),
      upcoming: activities.filter((item) => item.status !== "completada" && (!item.due_at || new Date(item.due_at).getTime() >= tomorrowStartTime)),
    };
  }, [activities, confirmedVisits]);

  return (
    <div className="container-altum py-10 max-w-6xl">
      <div className="flex items-center justify-between gap-4 flex-wrap mb-6">
        <div>
          <p className="text-xs uppercase tracking-widest text-secondary font-semibold">ALTUM CRM</p>
          <h1 className="font-display text-3xl text-primary">Agenda y tareas</h1>
          <p className="text-sm text-muted-foreground mt-1">Seguimientos, llamadas, visitas y recordatorios del asesor.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="inline-flex items-center gap-2 h-10 px-4 border border-border rounded-sm hover:bg-muted text-sm"><RefreshCw size={16} /> Actualizar</button>
          <button onClick={() => setShowForm(true)} className="inline-flex items-center gap-2 h-10 px-4 bg-secondary text-primary font-semibold rounded-sm"><Plus size={16} /> Nueva actividad</button>
        </div>
      </div>

      <div className="grid md:grid-cols-4 gap-4 mb-6">
        <Metric label="Vencidas" value={String(grouped.overdue.length)} danger />
        <Metric label="Hoy" value={String(grouped.today.length + grouped.visitToday.length)} />
        <Metric label="Próximas" value={String(grouped.upcoming.length + grouped.visitUpcoming.length)} />
        <Metric label="Completadas" value={String(completedCount)} />
      </div>

      {showForm && (
        <div className="bg-card border border-border rounded-sm p-5 mb-6">
          <h2 className="font-display text-xl text-primary mb-4 flex items-center gap-2"><CalendarPlus size={18} className="text-secondary" /> Nueva actividad</h2>
          <div className="grid md:grid-cols-3 gap-3">
            <input className="input-altum" placeholder="Título *" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <select className="input-altum" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{ACTIVITY_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select>
            <input className="input-altum" type="datetime-local" value={form.due_at} onChange={(e) => setForm({ ...form, due_at: e.target.value })} />
            <select className="input-altum md:col-span-2" value={form.deal_id} onChange={(e) => setForm({ ...form, deal_id: e.target.value })}>
              <option value="">Sin oportunidad vinculada</option>
              {deals.map((deal) => <option key={deal.id} value={deal.id}>{deal.title}</option>)}
            </select>
            <input className="input-altum" placeholder="Notas" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button onClick={() => setShowForm(false)} className="h-10 px-4 border border-border rounded-sm">Cancelar</button>
            <button onClick={createActivity} className="h-10 px-4 bg-primary text-white rounded-sm font-semibold">Guardar</button>
          </div>
        </div>
      )}

      {loading ? <p className="text-center py-16 text-muted-foreground">Cargando agenda…</p> : (
        <div className="space-y-8">
          {visitsError && <p className="text-sm text-red-700" role="alert">No se pudieron cargar las visitas confirmadas. Pulse Actualizar.</p>}
          {!visitsError && <VisitSection title="Visitas confirmadas · Hoy" visits={grouped.visitToday} />}
          {!visitsError && <VisitSection title="Visitas confirmadas · Próximas" visits={grouped.visitUpcoming} />}
          <Section title="Vencidas" items={grouped.overdue} onComplete={completeActivity} onOpen={(item) => item.deal_id && setOpenContext({ dealId: item.deal_id, activityId: item.id })} empty="Sin tareas vencidas." />
          <Section title="Hoy" items={grouped.today} onComplete={completeActivity} onOpen={(item) => item.deal_id && setOpenContext({ dealId: item.deal_id, activityId: item.id })} empty="Sin tareas para hoy." />
          <Section title="Próximas" items={grouped.upcoming} onComplete={completeActivity} onOpen={(item) => item.deal_id && setOpenContext({ dealId: item.deal_id, activityId: item.id })} empty="Sin próximas tareas." />
        </div>
      )}

      {openContext && (
        <AgendaDealDetail
          dealId={openContext.dealId}
          activityId={openContext.activityId}
          onClose={() => {
            setOpenContext(null);
            load();
          }}
          onActivityCompleted={handleActivityCompleted}
        />
      )}
    </div>
  );
}

function VisitSection({ title, visits }: { title: string; visits: ConfirmedAndreaVisit[] }) {
  if (!visits.length) return null;
  const dtf = new Intl.DateTimeFormat("es-GT", {
    dateStyle: "full", timeStyle: "short", timeZone: "America/Guatemala",
  });
  return <section className="space-y-3">
    <h2 className="font-display text-xl text-primary">{title}</h2>
    {visits.map((visit) => <article key={visit.id} className="rounded-sm border border-border bg-card p-4">
      <div className="flex items-center gap-2 text-sm text-green-700"><CheckCircle2 size={16} /> Visita agendada</div>
      <p className="font-display font-semibold text-primary mt-2">{visit.leads?.full_name || "Cliente sin nombre"} · {visit.properties?.title || "Inmueble registrado"}</p>
      <p className="text-sm text-muted-foreground mt-1">{dtf.format(new Date(visit.scheduled_at))} (Guatemala)</p>
      {visit.end_at && <p className="text-xs text-muted-foreground">Termina {dtf.format(new Date(visit.end_at))}</p>}
    </article>)}
  </section>;
}

function Metric({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return <div className="bg-card border border-border rounded-sm p-4"><p className="text-xs uppercase tracking-wider text-muted-foreground">{label}</p><p className={`font-display text-3xl mt-1 ${danger ? "text-red-700" : "text-primary"}`}>{value}</p></div>;
}

function Section({
  title,
  items,
  onComplete,
  onOpen,
  empty,
}: {
  title: string;
  items: CrmActivity[];
  onComplete: (id: string) => void;
  onOpen: (item: CrmActivity) => void;
  empty: string;
}) {
  return (
    <div>
      <h2 className="font-display text-xl text-primary mb-3">{title}</h2>
      <div className="bg-card border border-border rounded-sm overflow-hidden">
        {items.length === 0 ? <p className="p-8 text-center text-muted-foreground text-sm">{empty}</p> : items.map((item) => {
          const canOpen = Boolean(item.deal_id);
          return (
            <div
              key={item.id}
              role={canOpen ? "button" : undefined}
              tabIndex={canOpen ? 0 : undefined}
              onClick={() => canOpen && onOpen(item)}
              onKeyDown={(event) => {
                if (canOpen && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onOpen(item);
                }
              }}
              className={`p-4 border-t first:border-t-0 border-border flex items-start justify-between gap-4 transition-colors ${canOpen ? "cursor-pointer hover:bg-muted/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-secondary" : ""}`}
            >
              <div className="min-w-0">
                <p className="font-semibold text-primary flex items-center gap-2"><Clock size={14} className="text-secondary" /> {item.title}</p>
                <p className="text-xs text-muted-foreground mt-1">{item.type} · {safeDate(item.due_at)} {item.leads?.full_name ? `· ${item.leads.full_name}` : ""}</p>
                {item.deals?.title && <p className="text-xs text-muted-foreground mt-1">Oportunidad: {item.deals.title}</p>}
                {item.notes && <p className="text-sm text-primary/80 mt-2 whitespace-pre-line">{item.notes}</p>}
                {canOpen && <p className="text-[11px] font-semibold text-secondary mt-2">Tocar para abrir la oportunidad</p>}
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    onComplete(item.id);
                  }}
                  className="inline-flex items-center gap-1 text-xs px-3 py-1.5 bg-green-600 text-white rounded-sm"
                >
                  <CheckCircle2 size={12} /> Completar
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
