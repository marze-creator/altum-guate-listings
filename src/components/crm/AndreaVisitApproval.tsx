import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, RefreshCw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

type Decision = "approve" | "reject";
type PendingVisit = {
  id: string;
  deal_id: string;
  starts_at: string;
  ends_at: string;
  expires_at: string;
};
type DecisionIntent = { id: string; decision: Decision; key: string };
type DealLabel = { lead?: string | null; property?: string | null };

const formatter = new Intl.DateTimeFormat("es-GT", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Guatemala",
});
const localTime = (iso: string) => {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? "Sin fecha válida" : formatter.format(parsed);
};

// Keep the new names scoped here until Database types are regenerated in staging.
type VisitApi = {
  from(table: "andrea_visit_requests"): {
    select(columns: string): {
      eq(column: "status", value: "pending"): {
        order(column: "starts_at"): {
          limit(count: number): {
            abortSignal(signal: AbortSignal): PromiseLike<{
              data: PendingVisit[] | null;
              error: unknown;
            }>;
          };
        };
      };
    };
  };
  rpc(
    name: "andrea_visit_decide",
    args: { p_request_id: string; p_decision: Decision; p_decision_key: string },
  ): PromiseLike<{
    data: { id: string; status: string } | null;
    error: unknown;
  }>;
};
const visitApi = supabase as unknown as VisitApi;

export function AndreaVisitApproval({ labels }: { labels: Map<string, DealLabel> }) {
  const [visits, setVisits] = useState<PendingVisit[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [intent, setIntent] = useState<DecisionIntent | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryOnly, setRetryOnly] = useState(false);
  const [notice, setNotice] = useState("");
  const decisionLock = useRef(false);
  const reload = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    reload.current?.abort();
    const request = new AbortController();
    reload.current = request;
    setLoading(true);
    setListError(false);
    try {
      const { data, error } = await visitApi
        .from("andrea_visit_requests")
        .select("id,deal_id,starts_at,ends_at,expires_at")
        .eq("status", "pending")
        .order("starts_at")
        .limit(50)
        .abortSignal(request.signal);
      if (request.signal.aborted) return;
      if (error) throw error;
      setVisits(data ?? []);
    } catch {
      if (!request.signal.aborted) {
        setVisits([]);
        setListError(true);
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => reload.current?.abort();
  }, [load]);

  function selectDecision(id: string, decision: Decision) {
    if (decisionLock.current || intent) return;
    setNotice("");
    setIntent({ id, decision, key: crypto.randomUUID() });
  }

  async function submit() {
    if (!intent || decisionLock.current) return;
    decisionLock.current = true;
    setBusy(true);
    setNotice("");
    try {
      const { data, error } = await visitApi.rpc("andrea_visit_decide", {
        p_request_id: intent.id,
        p_decision: intent.decision,
        p_decision_key: intent.key,
      });
      const expected = intent.decision === "approve" ? "approved" : "rejected";
      if (error || data?.id !== intent.id || data.status !== expected) {
        setRetryOnly(true);
        setNotice("No pude verificar la decisión. Reintenta la misma acción o actualiza para revisar su estado.");
        return;
      }

      setVisits((rows) => rows.filter((row) => row.id !== intent.id));
      setIntent(null);
      setRetryOnly(false);
      setNotice(
        intent.decision === "approve"
          ? "Aprobada en el CRM. Falta registrar y verificar el evento en el calendario de visitas; todavía no está agendada."
          : "Solicitud rechazada en el CRM.",
      );
      void load();
    } catch {
      setRetryOnly(true);
      setNotice("No pude verificar la decisión. Reintenta la misma acción o actualiza para revisar su estado.");
    } finally {
      setBusy(false);
      decisionLock.current = false;
    }
  }

  const intentStillListed = visits.some((visit) => visit.id === intent?.id);
  const neutralButton = "rounded-sm border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50";
  return (
    <section aria-labelledby="andrea-visit-heading" className="mb-6 rounded-sm border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="andrea-visit-heading" className="flex items-center gap-2 font-display text-xl text-primary">
            <CalendarDays size={19} aria-hidden="true" /> Solicitudes de visita de Andrea
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Piloto de visitas presenciales. Solo aparecen las solicitudes asignadas a tu cuenta de prueba.
          </p>
        </div>
        <button type="button" disabled={loading || busy} onClick={() => void load()} className={neutralButton}>
          <RefreshCw size={14} aria-hidden="true" className="mr-1 inline-block" /> Actualizar solicitudes
        </button>
      </div>
      {loading && <p className="mt-3 text-sm" role="status">Cargando solicitudes…</p>}
      {listError && <p className="mt-3 text-sm text-destructive" role="alert">No se pudo cargar el panel de visitas. El embudo comercial sigue disponible.</p>}
      {!loading && !listError && visits.length === 0 && <p className="mt-3 text-sm text-muted-foreground">No tienes solicitudes de visita pendientes.</p>}
      {!listError && visits.length > 0 && (
        <ul className="mt-4 divide-y divide-border border-y border-border">
          {visits.map((visit) => {
            const label = labels.get(visit.deal_id);
            const expired = new Date(visit.expires_at).getTime() <= Date.now();
            return (
              <li key={visit.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{label?.property || "Visita presencial"}{label?.lead ? " · " + label.lead : ""}</p>
                  <p className="text-sm text-muted-foreground">{localTime(visit.starts_at)} a {localTime(visit.ends_at)} (Guatemala)</p>
                  <p className="text-sm text-muted-foreground">{expired ? "Plazo vencido" : "Pendiente de aprobación"} · Vence: {localTime(visit.expires_at)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={expired || !!intent || busy || loading} onClick={() => selectDecision(visit.id, "approve")} className={neutralButton}>Aprobar visita</button>
                  <button type="button" disabled={expired || !!intent || busy || loading} onClick={() => selectDecision(visit.id, "reject")} className={neutralButton}>Rechazar visita</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {intent && (
        <div className="mt-4 rounded-sm border border-border p-3">
          <p className="text-sm font-medium">{intent.decision === "approve" ? "¿Confirmas aprobar esta visita?" : "¿Confirmas rechazar esta solicitud?"}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(!retryOnly || intentStillListed || listError) && (
              <button type="button" disabled={busy || loading} onClick={() => void submit()} className="rounded-sm bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">
                {busy ? "Guardando…" : retryOnly ? "Reintentar misma decisión" : "Confirmar decisión"}
              </button>
            )}
            <button type="button" disabled={busy || (retryOnly && (loading || listError || intentStillListed))} onClick={() => { setIntent(null); setRetryOnly(false); setNotice(""); }} className={neutralButton}>
              {retryOnly ? "Cerrar" : "Cancelar"}
            </button>
          </div>
        </div>
      )}
      {notice && <p role="status" className="mt-3 text-sm">{notice}</p>}
    </section>
  );
}
