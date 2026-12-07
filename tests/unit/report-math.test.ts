import { describe, expect, it } from "vitest";
import {
  AGING_BUCKETS,
  RESPONSE_BUCKETS,
  addMonthsToKey,
  agingBucketIndex,
  avg,
  bucketLabel,
  buildBuckets,
  cohortMatrix,
  funnelSteps,
  median,
  monthsBetween,
  pctChange,
  pickGranularity,
  ratePct,
  responseBucketIndex,
  round,
  utcMonthKey,
  weightedValue,
} from "@/server/reports/math";

describe("rates and averages", () => {
  it("rounds half away from float noise", () => {
    expect(round(1.005, 2)).toBe(1.01);
    expect(round(116666.6666, 2)).toBe(116666.67);
  });
  it("returns null rates when there is no basis", () => {
    expect(ratePct(3, 5)).toBe(60);
    expect(ratePct(2, 3)).toBe(66.7);
    expect(ratePct(0, 0)).toBeNull();
    expect(avg(350000, 3)).toBe(116666.67);
    expect(avg(10, 0)).toBeNull();
  });
  it("computes period-over-period change", () => {
    expect(pctChange(3, 1)).toBe(200);
    expect(pctChange(0, 0)).toBe(0);
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(50, 100)).toBe(-50);
  });
  it("finds medians and weights deal values", () => {
    expect(median([48, 2, 6])).toBe(6);
    expect(median([2, 48, 6, 3])).toBe(4.5);
    expect(median([])).toBeNull();
    expect(weightedValue(200000, 20)).toBe(40000);
    expect(weightedValue(100, 150)).toBe(100);
    expect(weightedValue(100, null)).toBe(0);
  });
});

describe("aging buckets", () => {
  it.each([
    [null, 0],
    [-3, 0],
    [0, 0],
    [1, 1],
    [30, 1],
    [31, 2],
    [60, 2],
    [61, 3],
    [90, 3],
    [91, 4],
    [400, 4],
  ])("%s days overdue → bucket %s", (days, index) => {
    expect(agingBucketIndex(days)).toBe(index);
  });
  it("labels the buckets in order", () => {
    expect(AGING_BUCKETS).toEqual(["Not yet due", "1–30 days overdue", "31–60 days overdue", "61–90 days overdue", "90+ days overdue"]);
  });
});

describe("response-time buckets", () => {
  it.each([
    [null, 5],
    [0, 0],
    [1, 0],
    [2, 1],
    [4, 1],
    [5, 2],
    [24, 2],
    [25, 3],
    [72, 3],
    [73, 4],
  ])("%s hours → bucket %s", (hours, index) => {
    expect(responseBucketIndex(hours)).toBe(index);
  });
  it("has a 'not yet' bucket last", () => {
    expect(RESPONSE_BUCKETS[5]).toBe("Not followed up yet");
  });
});

describe("time buckets", () => {
  it("picks day, week or month granularity from the range length", () => {
    expect(pickGranularity(new Date(2026, 5, 1), new Date(2026, 5, 30))).toBe("day");
    expect(pickGranularity(new Date(2026, 3, 1), new Date(2026, 5, 30))).toBe("week");
    expect(pickGranularity(new Date(2026, 0, 1), new Date(2026, 11, 31))).toBe("month");
  });
  it("builds day buckets covering the range exactly", () => {
    const b = buildBuckets(new Date(2026, 5, 1), new Date(2026, 5, 3, 23, 59), "day");
    expect(b.map((x) => x.key)).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
    expect(b.every((x) => !x.partial)).toBe(true);
  });
  it("starts weeks on Monday and flags partial edge buckets", () => {
    // 3 Jun 2026 is a Wednesday; the range ends on Sunday 14 Jun.
    const b = buildBuckets(new Date(2026, 5, 3), new Date(2026, 5, 14, 23, 59, 59, 999), "week");
    expect(b.map((x) => x.key)).toEqual(["2026-06-01", "2026-06-08"]);
    expect(b.map((x) => x.partial)).toEqual([true, false]);
    expect(bucketLabel(b[0]!)).toBe("Week of 1 Jun*");
  });
  it("builds calendar months", () => {
    const b = buildBuckets(new Date(2026, 10, 8), new Date(2026, 11, 7, 23, 59, 59, 999), "month");
    expect(b.map((x) => [x.key, x.label, x.partial])).toEqual([
      ["2026-11-01", "Nov 2026", true],
      ["2026-12-01", "Dec 2026", true],
    ]);
  });
});

describe("month keys", () => {
  it("counts and shifts months across years", () => {
    expect(monthsBetween("2026-04", "2026-06")).toBe(2);
    expect(monthsBetween("2025-11", "2026-02")).toBe(3);
    expect(addMonthsToKey("2026-12", 1)).toBe("2027-01");
    expect(addMonthsToKey("2026-06", 6)).toBe("2026-12");
    expect(addMonthsToKey("2026-01", -1)).toBe("2025-12");
    expect(utcMonthKey(new Date(Date.UTC(2026, 5, 30)))).toBe("2026-06");
  });
});

describe("cohort matrix", () => {
  it("computes the share of each cohort paying in later months and hides months not reached yet", () => {
    const sizes = new Map([
      ["2026-04", 1],
      ["2026-05", 1],
      ["2026-06", 2],
    ]);
    const actives = [
      { cohort: "2026-04", month: "2026-05", customers: 1 },
      { cohort: "2026-05", month: "2026-05", customers: 1 },
      { cohort: "2026-06", month: "2026-06", customers: 1 },
    ];
    const rows = cohortMatrix(sizes, actives, new Map([["2026-04", 1]]), "2026-06", 2);
    expect(rows).toEqual([
      { cohort: "2026-04", size: 1, offsets: [0, 100, 0], laterAny: 1 },
      { cohort: "2026-05", size: 1, offsets: [100, 0, null], laterAny: 0 },
      { cohort: "2026-06", size: 2, offsets: [50, null, null], laterAny: 0 },
    ]);
  });
});

describe("funnel", () => {
  it("turns furthest-step counts into a cumulative funnel with stage-to-stage rates", () => {
    const steps = funnelSteps(
      ["New", "Contacted", "Qualified", "Interested", "Negotiation", "Won / converted"],
      new Map([
        [0, 1],
        [1, 1],
        [3, 1],
        [5, 2],
      ]),
    );
    expect(steps.map((s) => s.reached)).toEqual([5, 4, 3, 3, 2, 2]);
    expect(steps.map((s) => s.ofFirst)).toEqual([100, 80, 60, 60, 40, 40]);
    expect(steps.map((s) => s.fromPrevious)).toEqual([null, 80, 75, 100, 66.7, 100]);
  });
  it("handles an empty cohort", () => {
    expect(funnelSteps(["New", "Won"], new Map()).map((s) => [s.reached, s.ofFirst])).toEqual([
      [0, null],
      [0, null],
    ]);
  });
});
