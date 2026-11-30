import assert from "node:assert/strict";
import { test } from "node:test";
import {
  discoveryText,
  listSkills,
  parseSkill,
  readSkill,
  skillsFor,
} from "./skills";

const ok = `---
name: demo-skill
description: Does a demo. Use for demos.
metadata:
  rox-app: sentry
  version: "1.0"
---

# Demo
Body.`;

test("a SKILL.md is read as the spec defines it", () => {
  const s = parseSkill(ok, "demo-skill");
  assert.equal(s.name, "demo-skill");
  assert.equal(s.description, "Does a demo. Use for demos.");
  assert.deepEqual(s.metadata, { "rox-app": "sentry", version: "1.0" });
  assert.equal(s.body, "# Demo\nBody.");
});

test("names that break the spec are refused, with the reason", () => {
  const bad = (name: string, dir = name) =>
    assert.throws(
      () => parseSkill(ok.replace("demo-skill", name), dir),
      /name/,
    );
  bad("Demo-Skill");
  bad("-demo");
  bad("demo--skill");
  bad("demo-skill", "other-folder");
  assert.throws(() => parseSkill("# no frontmatter", "x"), /frontmatter/);
});

test("every skill in skills/ is valid and tied to an app", async () => {
  const { skills, invalid } = await listSkills();
  assert.deepEqual(invalid, []);
  assert.ok(skills.length >= 4);
  for (const s of skills) assert.ok(s.metadata["rox-app"], s.name);
});

test("discovery shows only name and description; files load on demand and stay inside the skill", async () => {
  const sentry = await skillsFor("sentry");
  assert.deepEqual(
    sentry.map((s) => s.name),
    ["sentry-issues"],
  );
  const text = discoveryText(sentry);
  assert.match(text, /- sentry-issues: Find and explain Sentry issues/);
  assert.doesNotMatch(text, /no "spike" field/);
  assert.match(
    (await readSkill(sentry, "sentry-issues")).text,
    /references\/spikes\.md/,
  );
  assert.match(
    (await readSkill(sentry, "sentry-issues", "references/spikes.md")).text,
    /no "spike" field/,
  );
  await assert.rejects(
    readSkill(sentry, "sentry-issues", "../vercel-deployments/SKILL.md"),
  );
  await assert.rejects(readSkill(sentry, "vercel-deployments"), /No skill/);
  assert.equal(discoveryText(await skillsFor("nothing-here")), "");
});
