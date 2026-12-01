import { describe, expect, it } from "vitest";
import { clawPackageToTemplate } from "./index.js";
import { productionDeclarationProblem } from "./production-contract.js";
import { validatePackage } from "./validate-package.js";
import { readClawPackageFixture, withFile, type PackageFile } from "./__fixtures__/claw-package.js";

// Manifest v4 (ADR-094, #271): the composing, asynchronous package of PRD Appendix A.2.
// Every invalid variant differs from the fixture by one change. Declarations only: nothing is executed.

const PROFILE = "profiles/opengroow.yml";
const asRecord = (files: PackageFile[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));
const fixture = () => readClawPackageFixture("generic-async");
const editProfile = (change: (yaml: string) => string, files = fixture()) =>
  withFile(files, PROFILE, change(files.find((f) => f.path === PROFILE)!.content));

const reasonOf = (files: PackageFile[]) => {
  const result = clawPackageToTemplate(asRecord(files));
  if (result.ok) throw new Error("expected the package to be refused");
  return result.reason;
};

/** The server, the validation command and the hub CLI share `validatePackage`: they must refuse the same way. */
const refusals = (files: PackageFile[]) => {
  const validated = validatePackage(files);
  expect(validated.ok).toBe(false);
  const reader = reasonOf(files);
  if (!validated.ok) expect(validated.errors).toEqual([reader]);
  return reader;
};

const accepted = (files: PackageFile[]) => {
  expect(validatePackage(files)).toEqual({ ok: true, id: "@example/video-composer", version: "1.0.0" });
  expect(clawPackageToTemplate(asRecord(files)).ok).toBe(true);
};

const at = 'missionTypes["produce_video"].production';

const IMAGE_INPUT = `        - path: /scenes/*/elements/*/source
          when:
            type: image
          kind: image
          valueTemplate:
            type: existing
            url: "{url}"
`;
const withInputs = (block: string) => editProfile((y) => y.replace(IMAGE_INPUT, block));
const replaceLine = (from: string, to: string) => editProfile((y) => y.replace(from, to));

describe("Template contract v4: the asynchronous composing package", () => {
  it("validates and reads the A.2 package", () => {
    accepted(fixture());
    const result = clawPackageToTemplate(asRecord(fixture()));
    if (!result.ok) throw new Error(result.reason);
    const production = result.template.manifest.missionTypes?.[0]?.production;
    expect(production?.idempotency).toEqual({ argument: "clientRequestId" });
    expect(production?.async).toEqual({
      jobId: "/structuredContent/jobId",
      poll: {
        tool: "get_job_status",
        arguments: { jobId: "{jobId}" },
        status: "/structuredContent/status",
        success: ["completed"],
        failure: ["failed"],
      },
      result: { tool: "get_video", arguments: { jobId: "{jobId}" } },
    });
    expect(production?.artifactInputs).toHaveLength(2);
    expect(production?.artifactInputs?.[0]).toEqual({
      path: "/scenes/*/elements/*/source",
      when: { type: "video" },
      kind: "video",
      valueTemplate: { type: "existing", url: "{url}" },
    });
  });

  it("accepts an Artifact Output of kind carousel pointing at a list, a validateTool and a result-less async", () => {
    accepted(editProfile((y) => y.replace("kind: video\n    publish", "kind: carousel\n    publish").replace("      idempotency:", "      validateTool: validate_video\n      idempotency:")));
    accepted(editProfile((y) => y.replace(/ {8}result:\n {10}tool: get_video\n {10}arguments:\n {12}jobId: "\{jobId\}"\n/, "")));
  });

  describe("Artifact Inputs", () => {
    it("accepts two inputs with disjoint `when` on the same path", () => {
      accepted(fixture());
    });

    it("accepts multi-key `when` conditions that differ on one shared key", () => {
      accepted(
        editProfile((y) => y.replace(/ {8}- path: \/scenes[\s\S]*(?= {6}artifactOutputs:)/, `        - path: /scenes/*/elements/*/source
          when:
            type: video
            slot: main
          kind: video
        - path: /scenes/*/elements/*/source
          when:
            type: video
            slot: background
          kind: video
`)),
      );
    });

    it("refuses a multi-key `when` that a single-key `when` of the same path also matches", () => {
      const reason = refusals(withInputs(`        - path: /scenes/*/elements/*/source
          when:
            type: video
            slot: background
          kind: video
`));
      expect(reason).toContain(`${at}.artifactInputs[1]`);
      expect(reason).toContain("ambiguous");
    });

    it("accepts an input without `when` or `valueTemplate`", () => {
      accepted(withInputs(`        - path: /cover
          kind: image
`));
    });

    it("refuses two inputs on one path with the same `when`", () => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace("type: image", "type: video")));
      expect(reason).toContain(`${at}.artifactInputs[1]`);
      expect(reason).toContain("ambiguous");
    });

    it("refuses an input without `when` next to one with `when` on the same path", () => {
      const reason = refusals(withInputs(`        - path: /scenes/*/elements/*/source
          kind: image
`));
      expect(reason).toContain(`${at}.artifactInputs[1]`);
      expect(reason).toContain("ambiguous");
    });

    it("refuses two inputs whose multi-key `when` share no key with a different value", () => {
      const reason = refusals(withInputs(`${IMAGE_INPUT.replace("type: image", "slot: main")}`));
      expect(reason).toContain("ambiguous");
    });

    it("refuses overlapping paths where `*` meets an index", () => {
      const reason = refusals(withInputs(`        - path: /scenes/0/elements/*/source
          when:
            type: video
          kind: video
`));
      expect(reason).toContain("ambiguous");
    });

    it("refuses `*` outside an Artifact Input: in an output path", () => {
      const reason = refusals(replaceLine("/structuredContent/videoUrl", "/structuredContent/*/videoUrl"));
      expect(reason).toContain(`${at}.artifactOutputs[0].path`);
    });

    it("refuses `*` in the job id pointer", () => {
      const reason = refusals(replaceLine("jobId: /structuredContent/jobId", "jobId: /structuredContent/*/jobId"));
      expect(reason).toContain(`${at}.async.jobId`);
      expect(reason).toContain("*");
    });

    it("refuses `*` in the status pointer", () => {
      const reason = refusals(replaceLine("status: /structuredContent/status", "status: /structuredContent/*"));
      expect(reason).toContain(`${at}.async.poll.status`);
    });

    it.each([
      ["no leading slash", "scenes/source"],
      ["an invalid escape", "/a~2b"],
    ])("refuses a malformed pointer in an input path: %s", (_label, path) => {
      const reason = refusals(replaceLine("path: /scenes/*/elements/*/source\n          when:\n            type: video", `path: "${path}"\n          when:\n            type: video`));
      expect(reason).toContain(`${at}.artifactInputs[0].path`);
    });

    it("refuses an unknown kind", () => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace("kind: image", "kind: hologram")));
      expect(reason).toContain(`${at}.artifactInputs[1].kind`);
    });

    it.each([
      ["an object", "            type:\n              is: image\n"],
      ["a list", "            type: [image]\n"],
      ["null", "            type: null\n"],
    ])("refuses a `when` on a non-literal: %s", (_label, body) => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace("            type: image\n", body)));
      expect(reason).toContain(`${at}.artifactInputs[1].when.type`);
      expect(reason).toContain("literal");
    });

    it("refuses an empty `when` and a `when` that is not a mapping", () => {
      expect(refusals(withInputs(IMAGE_INPUT.replace("          when:\n            type: image\n", "          when: {}\n")))).toContain(`${at}.artifactInputs[1].when`);
      expect(refusals(withInputs(IMAGE_INPUT.replace("          when:\n            type: image\n", "          when: image\n")))).toContain(`${at}.artifactInputs[1].when`);
    });

    it("refuses a `when` key that is a pointer, an index or an operator", () => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace("            type: image\n", '            "a/b": image\n')));
      expect(reason).toContain(`${at}.artifactInputs[1].when`);
    });

    it("refuses a placeholder other than {url} and {kind} in a valueTemplate", () => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace('"{url}"', '"{jobId}"')));
      expect(reason).toContain(`${at}.artifactInputs[1].valueTemplate`);
      expect(reason).toContain("{jobId}");
    });

    it("refuses an unknown placeholder nested deep in a valueTemplate, in an object or a list", () => {
      const nested = IMAGE_INPUT.replace('            url: "{url}"\n', '            url: "{url}"\n            meta:\n              tags:\n                - "{kind}"\n                - "x-{token}"\n');
      const reason = refusals(withInputs(nested));
      expect(reason).toContain(`${at}.artifactInputs[1].valueTemplate`);
      expect(reason).toContain("{token}");
    });

    it("accepts {url} and {kind} nested in a valueTemplate", () => {
      accepted(withInputs(IMAGE_INPUT.replace('            url: "{url}"\n', '            url: "{url}"\n            meta:\n              label: "{kind}"\n')));
    });

    it("refuses an expression in a valueTemplate", () => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace('"{url}"', '"{url | upper}"')));
      expect(reason).toContain(`${at}.artifactInputs[1].valueTemplate`);
    });

    it("refuses an unknown key of an Artifact Input", () => {
      const reason = refusals(withInputs(IMAGE_INPUT.replace("          kind: image\n", "          kind: image\n          filter: x\n")));
      expect(reason).toContain(`${at}.artifactInputs[1]`);
      expect(reason).toContain('"filter"');
    });

    it("refuses artifactInputs that is not a list", () => {
      const reason = refusals(editProfile((y) => y.replace(/ {6}artifactInputs:\n(?: {8,}.*\n)+/, "      artifactInputs: nope\n")));
      expect(reason).toContain(`${at}.artifactInputs`);
    });
  });

  describe("async", () => {
    it("refuses a placeholder other than {jobId} in polling arguments", () => {
      const reason = refusals(replaceLine('arguments:\n            jobId: "{jobId}"\n          status', 'arguments:\n            jobId: "{id}"\n          status'));
      expect(reason).toContain(`${at}.async.poll.arguments`);
      expect(reason).toContain("{id}");
    });

    it("refuses a placeholder nested in polling arguments", () => {
      const reason = refusals(replaceLine('arguments:\n            jobId: "{jobId}"\n          status', 'arguments:\n            filter:\n              ids: ["{jobId}", "{url}"]\n          status'));
      expect(reason).toContain(`${at}.async.poll.arguments`);
      expect(reason).toContain("{url}");
    });

    it("refuses a placeholder other than {jobId} in result arguments", () => {
      const reason = refusals(replaceLine('arguments:\n            jobId: "{jobId}"\n      artifactInputs', 'arguments:\n            jobId: "{kind}"\n      artifactInputs'));
      expect(reason).toContain(`${at}.async.result.arguments`);
    });

    it.each([
      ["success", "success: [completed]", "success: [{ any: x }]"],
      ["success", "success: [completed]", "success: [true]"],
      ["success", "success: [completed]", "success: completed"],
      ["success", "success: [completed]", "success: []"],
      ["failure", "failure: [failed]", "failure: [null]"],
      ["failure", "failure: [failed]", "failure: [[failed]]"],
      ["failure", "failure: [failed]", "failure: []"],
    ])("refuses a non-literal %s value: %s -> %s", (field, from, to) => {
      const reason = refusals(replaceLine(from, to));
      expect(reason).toContain(`${at}.async.poll.${field}`);
    });

    it("refuses a value that is both success and failure", () => {
      const reason = refusals(replaceLine("failure: [failed]", "failure: [completed]"));
      expect(reason).toContain(`${at}.async.poll`);
      expect(reason).toContain("completed");
    });

    it("accepts numeric literals", () => {
      accepted(editProfile((y) => y.replace("success: [completed]", "success: [1, 2]").replace("failure: [failed]", "failure: [-1]")));
    });

    it("refuses an async without a poll tool", () => {
      const reason = refusals(replaceLine("          tool: get_job_status\n", ""));
      expect(reason).toContain(`${at}.async.poll.tool`);
    });

    it("refuses an async without poll", () => {
      const reason = refusals(editProfile((y) => y.replace(/ {8}poll:\n(?: {10}.*\n)+(?= {8}result:)/, "")));
      expect(reason).toContain(`${at}.async.poll`);
    });

    it("refuses polling arguments that are not a mapping", () => {
      const reason = refusals(replaceLine('arguments:\n            jobId: "{jobId}"\n          status', "arguments: x\n          status"));
      expect(reason).toContain(`${at}.async.poll.arguments`);
    });

    it("refuses a result without a tool", () => {
      const reason = refusals(replaceLine("          tool: get_video\n", ""));
      expect(reason).toContain(`${at}.async.result.tool`);
    });

    it("refuses an async without a job id pointer", () => {
      const reason = refusals(replaceLine("        jobId: /structuredContent/jobId\n", ""));
      expect(reason).toContain(`${at}.async.jobId`);
    });

    it("refuses an unknown key under async and under poll", () => {
      expect(refusals(replaceLine("        poll:\n", "        interval: 5\n        poll:\n"))).toContain('"interval"');
      expect(refusals(replaceLine("          status:", "          every: 5\n          status:"))).toContain('"every"');
    });

    it("refuses an async that is not a mapping", () => {
      const reason = refusals(editProfile((y) => y.replace(/ {6}async:\n(?: {8,}.*\n)+(?= {6}artifactInputs:)/, "      async: yes\n")));
      expect(reason).toContain(`${at}.async`);
    });
  });

  describe("idempotency and validateTool", () => {
    it("refuses an idempotency without an argument name", () => {
      const reason = refusals(replaceLine("        argument: clientRequestId", "        key: clientRequestId"));
      expect(reason).toContain(`${at}.idempotency`);
    });

    it("refuses an empty idempotency argument", () => {
      expect(refusals(replaceLine("argument: clientRequestId", 'argument: ""'))).toContain(`${at}.idempotency.argument`);
    });

    it("refuses a validateTool that is not a name", () => {
      const reason = refusals(replaceLine("      idempotency:", "      validateTool: [a]\n      idempotency:"));
      expect(reason).toContain(`${at}.validateTool`);
    });
  });

  describe("versions", () => {
    const base = { server: "s", produceTool: "t" };
    const declared: Record<string, unknown> = {
      artifactInputs: [{ path: "/a", kind: "image" }],
      async: { jobId: "/j", poll: { tool: "p", arguments: {}, status: "/s", success: ["done"], failure: ["failed"] } },
      idempotency: { argument: "key" },
      validateTool: "validate",
    };
    it.each(Object.keys(declared))("refuses %s under schemaVersion 3", (key) => {
      expect(productionDeclarationProblem({ ...base, [key]: declared[key] }, "missionTypes[0]", 3)).toBe(
        `missionTypes[0].production.${key} needs schemaVersion 4: set "schemaVersion: 4" in the profile`,
      );
    });
  });
});
