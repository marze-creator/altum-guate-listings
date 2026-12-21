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


const realCrmOrigins = new Set(["https://altumgroup.com.gt", "https://www.altumgroup.com.gt"]);
const realDbUrl = "https://xbiltqfxyedlqadofclt.supabase.co";

// This only permits checking the server-side allowlist; it never authorizes a user.
export function canCheckAndreaVisitProductionPilot(input: Pick<VisitPilotInputs, "pageOrigin" | "dbUrl" | "dbKey">): boolean {
  if (!input.pageOrigin || !realCrmOrigins.has(input.pageOrigin) ||
      !input.dbUrl || !input.dbKey?.startsWith("sb_publishable_")) return false;
  try {
    return new URL(input.dbUrl).href === realDbUrl + "/";
  } catch {
    return false;
  }
}

export function canShowAndreaVisitProductionPilot(input: {
  currentUserId?: string;
  checkedUserId?: string;
  eligibility: unknown;
}): boolean {
  return !!input.currentUserId && input.currentUserId === input.checkedUserId && input.eligibility === true;
}
