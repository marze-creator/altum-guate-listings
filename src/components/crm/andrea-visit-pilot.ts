type VisitPilotInputs = {
  enabled?: string;
  pageOrigin?: string;
  previewOrigin?: string;
  dbUrl?: string;
  dbRef?: string;
  dbKey?: string;
};

// Fail closed unless the browser and the primary CRM Supabase client both point to this pilot.
export function isAndreaVisitPilotEnabled(input: VisitPilotInputs): boolean {
  if (input.enabled !== "true" || !input.pageOrigin || !input.previewOrigin || !input.dbUrl ||
      !input.dbKey?.startsWith("sb_publishable_") || !input.dbRef ||
      !/^[a-z0-9]{20}$/.test(input.dbRef) || input.dbRef === "xbiltqfxyedlqadofclt") return false;
  try {
    const preview = new URL(input.previewOrigin);
    const db = new URL(input.dbUrl);
    return preview.origin === input.pageOrigin &&
      preview.href === preview.origin + "/" &&
      /^https:\/\/andrea-v4-visitas-crm-altum-guate-listings\.marzellorojas\.workers\.dev$/.test(preview.origin) &&
      db.href === "https://" + input.dbRef + ".supabase.co/";
  } catch {
    return false;
  }
}
