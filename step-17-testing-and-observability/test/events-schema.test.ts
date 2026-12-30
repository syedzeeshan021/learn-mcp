import { describe, expect, it } from "vitest";
import {
  EVENT_DEFINITIONS,
  EVENT_NAMES,
  eventDefinition,
  eventSubscriptionArgumentsSchema,
  isEventName,
  ORDER_CREATED_EVENT,
  orderCreatedPayloadSchema,
  SALES_THRESHOLD_REACHED_EVENT,
  salesThresholdReachedPayloadSchema,
} from "../src/events/schema";

describe("event definitions", () => {
  it("defines exactly the two Stockroom events", () => {
    expect(EVENT_NAMES).toEqual([
      "order.created",
      "sales.threshold_reached",
    ]);
    expect(EVENT_DEFINITIONS.map((event) => event.name)).toEqual([
      "order.created",
      "sales.threshold_reached",
    ]);
    expect(isEventName("order.created")).toBe(true);
    expect(isEventName("order.deleted")).toBe(false);
    expect(eventDefinition(ORDER_CREATED_EVENT).title).toBe("Order created");
    expect(eventDefinition(SALES_THRESHOLD_REACHED_EVENT).title).toBe(
      "Sales threshold reached",
    );
  });

  it("describes both payloads with strict JSON Schema", () => {
    const order = eventDefinition(ORDER_CREATED_EVENT);
    expect(order.delivery).toEqual(["poll", "webhook"]);
    expect(order.inputSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
    });
    expect(order.payloadSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["orderId", "customerName", "orderDate", "total"],
    });
    expect(Object.keys(order.payloadSchema.properties as object)).toEqual([
      "orderId",
      "customerName",
      "orderDate",
      "total",
    ]);

    const threshold = eventDefinition(SALES_THRESHOLD_REACHED_EVENT);
    expect(threshold.payloadSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["month", "total", "threshold"],
    });
    expect(
      Object.keys(threshold.payloadSchema.properties as object),
    ).toEqual(["month", "total", "threshold"]);
  });

  it("accepts subscription arguments only when empty", () => {
    expect(eventSubscriptionArgumentsSchema.safeParse({}).success).toBe(true);
    expect(
      eventSubscriptionArgumentsSchema.safeParse({ orgId: "other-company" })
        .success,
    ).toBe(false);
  });
});

describe("order.created payload", () => {
  it("accepts a small, actionable payload", () => {
    expect(
      orderCreatedPayloadSchema.parse({
        orderId: "WEB-20261227-1a2b3c4d",
        customerName: "Sana Malik",
        orderDate: "2026-12-27",
        total: 1234.5,
      }),
    ).toEqual({
      orderId: "WEB-20261227-1a2b3c4d",
      customerName: "Sana Malik",
      orderDate: "2026-12-27",
      total: 1234.5,
    });
  });

  it("rejects extra personal data and malformed fields", () => {
    expect(
      orderCreatedPayloadSchema.safeParse({
        orderId: "WEB-1",
        customerName: "Sana Malik",
        orderDate: "2026-12-27",
        total: 10,
        customerEmail: "sana@example.com",
      }).success,
    ).toBe(false);
    expect(
      orderCreatedPayloadSchema.safeParse({
        orderId: "",
        customerName: "Sana Malik",
        orderDate: "2026-12-27",
        total: 10,
      }).success,
    ).toBe(false);
    expect(
      orderCreatedPayloadSchema.safeParse({
        orderId: "WEB-1",
        customerName: "Sana Malik",
        orderDate: "27-12-2026",
        total: 10,
      }).success,
    ).toBe(false);
    expect(
      orderCreatedPayloadSchema.safeParse({
        orderId: "WEB-1",
        customerName: "Sana Malik",
        orderDate: "2026-12-27",
        total: -1,
      }).success,
    ).toBe(false);
  });
});

describe("sales.threshold_reached payload", () => {
  it("accepts a month, total and positive threshold", () => {
    expect(
      salesThresholdReachedPayloadSchema.parse({
        month: "2026-12",
        total: 10500.25,
        threshold: 10000,
      }),
    ).toEqual({
      month: "2026-12",
      total: 10500.25,
      threshold: 10000,
    });
  });

  it("rejects invalid months, zero thresholds and extra fields", () => {
    expect(
      salesThresholdReachedPayloadSchema.safeParse({
        month: "2026-13",
        total: 10500,
        threshold: 10000,
      }).success,
    ).toBe(false);
    expect(
      salesThresholdReachedPayloadSchema.safeParse({
        month: "2026-12",
        total: 10500,
        threshold: 0,
      }).success,
    ).toBe(false);
    expect(
      salesThresholdReachedPayloadSchema.safeParse({
        month: "2026-12",
        total: 10500,
        threshold: 10000,
        orderIds: ["WEB-1"],
      }).success,
    ).toBe(false);
  });
});
