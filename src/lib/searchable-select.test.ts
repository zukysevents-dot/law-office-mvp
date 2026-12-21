import assert from "node:assert/strict";
import { test } from "node:test";

import { filterSelectOptions } from "./searchable-select";

const options = [
  { value: "1", label: "ABC s.r.o., IČO 12345678" },
  { value: "2", label: "Petr Dvořák – Truhlářství" },
  { value: "3", label: "Žaloba na zaplacení / Soudní spor ABC" },
];

const values = (query: string, limit = 100) =>
  filterSelectOptions(options, query, limit).options.map(
    (option) => option.value,
  );

test("prázdný dotaz vrací všechny volby v původním pořadí", () => {
  assert.deepEqual(values(""), ["1", "2", "3"]);
  assert.deepEqual(values("   "), ["1", "2", "3"]);
});

test("hledá kdekoli v popisku, ne jen od prvního písmene", () => {
  assert.deepEqual(values("truhl"), ["2"]);
  assert.deepEqual(values("12345"), ["1"]);
  assert.deepEqual(values("abc"), ["1", "3"]);
});

test("nezáleží na velikosti písmen ani na diakritice", () => {
  assert.deepEqual(values("dvorak"), ["2"]);
  assert.deepEqual(values("ŽALOBA"), ["3"]);
  assert.deepEqual(values("zaloba na zaplaceni"), ["3"]);
  assert.deepEqual(values(" Dvořák "), ["2"]);
});

test("bez shody vrací prázdný seznam", () => {
  assert.deepEqual(filterSelectOptions(options, "xyz", 100), {
    options: [],
    truncated: false,
  });
});

test("limit ořízne výsledek a ohlásí, že shod je víc", () => {
  const cut = filterSelectOptions(options, "", 2);
  assert.deepEqual(
    cut.options.map((option) => option.value),
    ["1", "2"],
  );
  assert.equal(cut.truncated, true);
  assert.equal(filterSelectOptions(options, "", 3).truncated, false);
  assert.equal(filterSelectOptions(options, "abc", 1).truncated, true);
});
