import test from "node:test";
import assert from "node:assert/strict";
import { isAndreaVisitPilotEnabled } from "../../src/components/crm/andrea-visit-pilot.ts";

const pageOrigin = "https://andrea-v4-visitas-crm-altum-guate-listings.marzellorojas.workers.dev";
const dbRef = "abcdefghijklmnopqrst";
const base = { enabled: "true", pageOrigin, previewOrigin: pageOrigin, dbUrl: `https://${dbRef}.supabase.co`, dbRef, dbKey: "sb_publishable_fixture" };
test("exact configured preview with the isolated database can show the real controls", () => {
  assert.equal(isAndreaVisitPilotEnabled(base), true);
});
for (const [name, changes] of Object.entries({
  "flag defaults to disabled": { enabled: undefined },
  "production origin remains disabled": { pageOrigin: "https://altumgroup.com.gt" },
  "untrusted worker origin rejected": { pageOrigin: pageOrigin + ".example.com", previewOrigin: pageOrigin + ".example.com" },
  "production database is always blocked": { dbRef: "xbiltqfxyedlqadofclt", dbUrl: "https://xbiltqfxyedlqadofclt.supabase.co" },
  "mismatched database blocked": { dbUrl: "https://zbcdefghijklmnopqrst.supabase.co" },
  "missing URL fails closed": { dbUrl: undefined },
  "non-public key rejected": { dbKey: "sb_secret_fixture" },
})) test(name, () => assert.equal(isAndreaVisitPilotEnabled({ ...base, ...changes }), false));
