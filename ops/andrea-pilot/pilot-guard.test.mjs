import test from "node:test";
import assert from "node:assert/strict";
import { canCheckAndreaVisitProductionPilot, canShowAndreaVisitProductionPilot, isAndreaVisitPilotEnabled } from "../../src/components/crm/andrea-visit-pilot.ts";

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


const prod = { pageOrigin: "https://altumgroup.com.gt", dbUrl: "https://xbiltqfxyedlqadofclt.supabase.co", dbKey: "sb_publishable_fixture" };
test("only the canonical real CRM and real Supabase can check access", () => {
  assert.equal(canCheckAndreaVisitProductionPilot(prod), true);
  assert.equal(canCheckAndreaVisitProductionPilot({ ...prod, pageOrigin: "https://www.altumgroup.com.gt" }), true);
  for (const input of [
    { ...prod, pageOrigin: pageOrigin }, { ...prod, pageOrigin: "https://altumgroup.com.gt.example.com" },
    { ...prod, dbUrl: base.dbUrl }, { ...prod, dbUrl: prod.dbUrl + "/rest" }, { ...prod, dbKey: "sb_secret_fixture" },
  ]) assert.equal(canCheckAndreaVisitProductionPilot(input), false);
});
test("server eligibility is required and does not carry over to a different session", () => {
  const access = { currentUserId: "owner", checkedUserId: "owner", eligibility: true };
  assert.equal(canShowAndreaVisitProductionPilot(access), true);
  for (const changes of [{currentUserId: undefined}, {currentUserId: "other"}, {checkedUserId: undefined}, {eligibility: false}, {eligibility: "true"}, {eligibility: undefined}]) {
    assert.equal(canShowAndreaVisitProductionPilot({...access, ...changes}), false);
  }
});
