import { describe, expect, it } from "vitest";
import { validateWorkflowGraph, nextNodes, type WorkflowDefinition } from "@/server/automation/graph";
import { renderTemplate, templateVariables } from "@/server/automation/template";
import { triggerMatches } from "@/server/automation/engine";

const base = (): WorkflowDefinition => ({
  nodes: [
    { key: "t", type: "TRIGGER", kind: "lead.created", config: {}, position: { x: 0, y: 0 } },
    { key: "c", type: "CONDITION", kind: "condition", config: { match: "all", conditions: [{ field: "lead.score", operator: "gt", value: 50 }] }, position: { x: 0, y: 1 } },
    { key: "a", type: "ACTION", kind: "notify_user", config: { to: "owner", title: "Hot lead" }, position: { x: 0, y: 2 } },
    { key: "b", type: "ACTION", kind: "add_tag", config: { tagId: "tag1" }, position: { x: 1, y: 2 } },
  ],
  edges: [
    { key: "e1", source: "t", target: "c" },
    { key: "e2", source: "c", target: "a", sourceHandle: "true" },
    { key: "e3", source: "c", target: "b", sourceHandle: "false" },
  ],
});

describe("workflow graph validation", () => {
  it("accepts a valid tree", () => {
    expect(validateWorkflowGraph(base())).toEqual([]);
  });

  it("detects loops, multiple parents and unreachable steps", () => {
    const loop = base();
    loop.edges.push({ key: "e4", source: "a", target: "c" });
    const issues = validateWorkflowGraph(loop).map((i) => i.message).join(" | ");
    expect(issues).toMatch(/loop/);
    expect(issues).toMatch(/more than one incoming/);

    const orphan = base();
    orphan.nodes.push({ key: "x", type: "ACTION", kind: "add_tag", config: { tagId: "t" }, position: { x: 0, y: 0 } });
    expect(validateWorkflowGraph(orphan).map((i) => i.message).join()).toMatch(/not connected/);
  });

  it("requires exactly one trigger and valid handles/configs", () => {
    const noTrigger = base();
    noTrigger.nodes = noTrigger.nodes.filter((n) => n.type !== "TRIGGER");
    expect(validateWorkflowGraph(noTrigger).some((i) => /Add a trigger/.test(i.message))).toBe(true);

    const badHandle = base();
    badHandle.edges[1]!.sourceHandle = null;
    expect(validateWorkflowGraph(badHandle).some((i) => /Yes or No/.test(i.message))).toBe(true);

    const badConfig = base();
    badConfig.nodes[3]!.config = {};
    expect(validateWorkflowGraph(badConfig).some((i) => /Choose a tag/.test(i.message))).toBe(true);

    const delay = base();
    delay.nodes.push({ key: "d", type: "DELAY", kind: "delay", config: { mode: "duration" }, position: { x: 0, y: 3 } });
    delay.edges.push({ key: "e5", source: "a", target: "d" });
    expect(validateWorkflowGraph(delay).some((i) => /how long to wait/.test(i.message))).toBe(true);
  });

  it("routes by condition handle", () => {
    expect(nextNodes(base(), "c", "true")).toEqual(["a"]);
    expect(nextNodes(base(), "c", "false")).toEqual(["b"]);
    expect(nextNodes(base(), "t")).toEqual(["c"]);
  });
});

describe("templates and trigger matching", () => {
  it("renders variables with fallbacks and escaping", () => {
    const ctx = { lead: { firstName: "Asha", tags: ["Hot", "SME"] }, organization: { name: "Acme <Ltd>" } };
    expect(renderTemplate("Hi {{ lead.firstName }}, from {{organization.name}}", ctx)).toBe("Hi Asha, from Acme <Ltd>");
    expect(renderTemplate("{{organization.name}}", ctx, { html: true })).toBe("Acme &lt;Ltd&gt;");
    expect(renderTemplate("Hi {{lead.lastName | there}}!", ctx)).toBe("Hi there!");
    expect(renderTemplate("Tags: {{lead.tags}}", ctx)).toBe("Tags: Hot, SME");
    expect(renderTemplate("{{constructor.name}}", ctx)).toBe("");
    expect(templateVariables("{{a.b}} {{ c }} {{a.b}}")).toEqual(["a.b", "c"]);
  });

  it("matches trigger configuration", () => {
    expect(triggerMatches("lead.stage_changed", { toStageId: "s2" }, { toStageId: "s2", fromStageId: "s1" })).toBe(true);
    expect(triggerMatches("lead.stage_changed", { toStageId: "s3" }, { toStageId: "s2" })).toBe(false);
    expect(triggerMatches("task.overdue", {}, { type: "FOLLOW_UP" })).toBe(true);
    expect(triggerMatches("task.overdue", {}, { type: "CALL" })).toBe(false);
    expect(triggerMatches("task.overdue", { taskType: "ANY" }, { type: "CALL" })).toBe(true);
    expect(triggerMatches("whatsapp.received", { keyword: "price" }, { body: "What is the PRICE?" })).toBe(true);
    expect(triggerMatches("webhook.received", { incomingWebhookId: "w1" }, { incomingWebhookId: "w2" })).toBe(false);
  });
});
