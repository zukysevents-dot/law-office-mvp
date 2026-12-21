import assert from "node:assert/strict";
import { test } from "node:test";

import {
  hasSubjectDeleteBlockers,
  subjectDeleteBlockerSelect,
  type SubjectDeleteBlockers,
} from "./subject-delete";

const countKeys = Object.keys(
  subjectDeleteBlockerSelect._count.select,
) as Array<keyof SubjectDeleteBlockers["_count"]>;

function unused(): SubjectDeleteBlockers {
  return {
    _count: Object.fromEntries(
      countKeys.map((key) => [key, 0]),
    ) as SubjectDeleteBlockers["_count"],
    amlAssessment: null,
    portalAccess: null,
  };
}

test("a subject with no linked record may be deleted", () => {
  assert.equal(hasSubjectDeleteBlockers(unused()), false);
});

test("every counted relation blocks the delete on its own", () => {
  for (const key of countKeys) {
    const subject = unused();
    subject._count[key] = 1;
    assert.equal(hasSubjectDeleteBlockers(subject), true, key);
  }
});

test("the 1:1 relations block too", () => {
  assert.equal(
    hasSubjectDeleteBlockers({ ...unused(), amlAssessment: { id: "a" } }),
    true,
  );
  assert.equal(
    hasSubjectDeleteBlockers({ ...unused(), portalAccess: { id: "p" } }),
    true,
  );
});

// The DB would not stop these (SetNull / Cascade), so losing one from the
// select means silent data loss — pin the list.
test("the blocker select covers every unsafe relation", () => {
  assert.deepEqual([...countKeys].sort(), [
    "amlIdentifications",
    "conflictChecks",
    "dataMessages",
    "documents",
    "invoices",
    "mainProjects",
    "references",
    "relations",
    "retainerAgreements",
    "sanctionsScreenings",
    "statutoryRoles",
    "workLogs",
  ]);
  assert.ok(subjectDeleteBlockerSelect.amlAssessment);
  assert.ok(subjectDeleteBlockerSelect.portalAccess);
});
