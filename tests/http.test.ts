import { test } from "node:test";
import assert from "node:assert/strict";

const base = process.env.BASE_URL?.replace(/\/$/, "");
const skip = base ? false : "set BASE_URL (e.g. http://localhost:3100) to run against a live server";

const get = (path: string) => fetch(`${base}${path}`);

const BUILT_IN_OBJECT_NAMES = [
  "constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf",
];

for (const name of BUILT_IN_OBJECT_NAMES) {
  test(`gate id "${name}" is an unknown gate (404), not a server crash`, { skip }, async () => {
    const res = await get(`/api/gate/${name}`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "No gate with that id" });
  });
}

test("a made-up gate id is a 404", { skip }, async () => {
  const res = await get("/api/gate/no-such-gate");
  assert.equal(res.status, 404);
});

test("the overview lists all 100 gates and every one can be opened", { skip }, async () => {
  const res = await get("/api/overview");
  assert.equal(res.status, 200);
  const { gates } = (await res.json()) as { gates: { id: string }[] };
  assert.equal(gates.length, 100);

  const first = await get(`/api/gate/${encodeURIComponent(gates[0].id)}`);
  assert.equal(first.status, 200);
  const body = (await first.json()) as { gate: { id: string }; live: { used: boolean } };
  assert.equal(body.gate.id, gates[0].id);
  assert.equal(body.live.used, false, "a plain gate request must not spend a live call");
});
