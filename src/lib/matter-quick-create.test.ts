import assert from "node:assert/strict";
import { test } from "node:test";

import { withLocallyAdded } from "./matter-quick-create";

const a = { id: "a", name: "A" };
const b = { id: "b", name: "B" };

test("bez lokálních položek vrací seznam z props beze změny", () => {
  const fromProps = [a];
  assert.equal(withLocallyAdded(fromProps, []), fromProps);
});

test("lokálně založený záznam se přidá na konec", () => {
  assert.deepEqual(withLocallyAdded([a], [b]), [a, b]);
});

test("po obnovení props se záznam nezdvojí a platí verze ze serveru", () => {
  const fromProps = [a, { id: "b", name: "B ze serveru" }];
  const merged = withLocallyAdded(fromProps, [b]);
  assert.equal(merged, fromProps);
  assert.deepEqual(
    merged.map((item) => item.name),
    ["A", "B ze serveru"],
  );
});
