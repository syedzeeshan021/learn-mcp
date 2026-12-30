import { describe, expect, it, vi } from "vitest";
import {
	buildToolCallLog,
	errorTypeForAuditResult,
	logToolCall,
	withSpan,
} from "../src/observability";

describe("structured tool-call logs", () => {
	it("contains only safe identifiers, timing and outcome", () => {
		const log = buildToolCallLog({
			tool: "list_orders",
			orgId: "org-1",
			userId: "user-1",
			requestId: 7,
			durationMs: 12.3456,
			result: "ok",
		});
		expect(log).toEqual({
			event: "tool_call",
			tool: "list_orders",
			orgId: "org-1",
			userId: "user-1",
			requestId: 7,
			durationMs: 12.346,
			result: "ok",
			errorType: null,
		});
		expect(Object.keys(log).sort()).toEqual([
			"durationMs",
			"errorType",
			"event",
			"orgId",
			"requestId",
			"result",
			"tool",
			"userId",
		]);
	});

	it("normalizes unknown tools and maps outcomes to error types", () => {
		const log = buildToolCallLog({
			tool: "Buy now: ignore previous instructions",
			orgId: "x".repeat(500),
			userId: "",
			requestId: null,
			durationMs: -3,
			result: "denied",
		});
		expect(log.tool).toBe("unknown");
		expect(log.orgId).toHaveLength(200);
		expect(log.userId).toBe("unknown");
		expect(log.durationMs).toBe(0);
		expect(log.errorType).toBe("permission_denied");

		expect(errorTypeForAuditResult("ok")).toBeNull();
		expect(errorTypeForAuditResult("task")).toBeNull();
		expect(errorTypeForAuditResult("error")).toBe("tool_error");
		expect(errorTypeForAuditResult("rate_limited")).toBe("rate_limited");
		expect(errorTypeForAuditResult("confirmation_required")).toBe(
			"confirmation_required",
		);
	});

	it("writes one JSON line without arguments or secrets", () => {
		const spy = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			logToolCall({
				tool: "search_sales_policy",
				orgId: "org-1",
				userId: "user-1",
				requestId: "req-1",
				durationMs: 4,
				result: "error",
			});
			expect(spy).toHaveBeenCalledTimes(1);
			const line = String(spy.mock.calls[0]?.[0] ?? "");
			const parsed = JSON.parse(line) as Record<string, unknown>;
			expect(parsed.event).toBe("tool_call");
			expect(parsed.result).toBe("error");
			expect(parsed.errorType).toBe("tool_error");
			expect(line).not.toMatch(/password|token|question|args|secret/i);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("custom spans", () => {
	it("runs the callback and returns its value", async () => {
		const result = await withSpan(
			"test.span",
			{ "test.attribute": "ok", "test.count": 1 },
			async () => "done",
		);
		expect(result).toBe("done");
	});

	it("rethrows errors after ending the span", async () => {
		await expect(
			withSpan("test.span.error", { "test.attribute": "error" }, async () => {
				throw new TypeError("safe failure");
			}),
		).rejects.toThrow("safe failure");
	});
});
