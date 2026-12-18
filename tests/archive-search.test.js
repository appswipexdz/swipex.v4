const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

global.window = {};
require(path.join(process.cwd(), "assets", "js", "firestoreSync.js"));
const firestoreSync = window.firestoreSync;

const archiveEntry = {
  latest: {
    receiver: "مريم بن صالح",
    phone: "+213 555-123-456",
    notes: "تم تأخير التسليم إلى الغد",
  },
  events: [
    { notes: "تم تأخير التسليم إلى الغد" },
    { notes: "ملاحظة قديمة عن العميل" },
  ],
};

test("archive search finds three-character substrings in names and notes", () => {
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "ريم بن"), true);
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "خير التس"), true);
});

test("short archive terms match word prefixes, not the middle of a word", () => {
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "مر"), true);
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "ري"), false);
});

test("archive phone search ignores formatting and combines terms", () => {
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "21355512"), true);
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "ريم 55512"), true);
  assert.equal(firestoreSync.archiveSearchMatches("TRK-1", archiveEntry, "ريم مفقود"), false);
});

test("archive trigram index includes normalized note and phone tokens", () => {
  const trigrams = firestoreSync.getArchiveSearchTrigrams("TRK-1", archiveEntry);
  assert.ok(trigrams.includes("خير"));
  assert.ok(trigrams.includes("555"));
});

test("archive ordering uses the indexed timestamp and tracking as a stable tie-break", () => {
  const items = [
    { tracking: "TRK-1", archiveSortAt: 100 },
    { tracking: "TRK-3", archiveSortAt: 100 },
    { tracking: "TRK-2", archiveSortAt: 200 },
  ];
  items.sort((left, right) => firestoreSync.compareArchiveItems(left, right));
  assert.deepEqual(items.map((item) => item.tracking), ["TRK-2", "TRK-3", "TRK-1"]);
});
