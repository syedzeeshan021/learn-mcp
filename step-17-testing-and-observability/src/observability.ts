import { tracing } from "cloudflare:workers";
import { safeAuditToolName, type AuditResult } from "./audit";

/**
 * Structured logs and custom traces for the server.
 *
 * Tool-call logs carry only opaque identifiers, the tool name, a duration and
 * an outcome enum. They never carry tool arguments, results, prompts, email
 * addresses, tokens or secrets: those can contain personal data or credentials
 * and belong in neither Workers Logs nor a trace attribute.
 */

export type ToolCallLogInput = {
	tool: string;
	orgId: string;
	userId: string;
	requestId: string | number | null;
	durationMs: number;
	result: AuditResult;
};

export type ToolCallLog = ToolCallLogInput & {
	event: "tool_call";
	errorType: string | null;
};

const MAX_ID_CHARS = 200;

function safeId(value: string, fallback: string): string {
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, MAX_ID_CHARS) : fallback;
}

/** A stable error category for one audit outcome, without any error text. */
export function errorTypeForAuditResult(
	result: AuditResult,
): string | null {
	switch (result) {
		case "ok":
		case "task":
			return null;
		case "confirmation_required":
			return "confirmation_required";
		case "denied":
			return "permission_denied";
		case "rate_limited":
			return "rate_limited";
		case "error":
			return "tool_error";
	}
}

/** Build the one-line structured log record for a tool call. */
export function buildToolCallLog(input: ToolCallLogInput): ToolCallLog {
	return {
		event: "tool_call",
		tool: safeAuditToolName(input.tool),
		orgId: safeId(input.orgId, "unknown"),
		userId: safeId(input.userId, "unknown"),
		requestId:
			typeof input.requestId === "number" &&
			Number.isFinite(input.requestId)
				? input.requestId
				: typeof input.requestId === "string"
					? input.requestId.slice(0, MAX_ID_CHARS)
					: null,
		durationMs: Math.max(0, Math.round(input.durationMs * 1000) / 1000),
		result: input.result,
		errorType: errorTypeForAuditResult(input.result),
	};
}

/** Write one structured JSON line to Workers Logs. */
export function logToolCall(input: ToolCallLogInput): void {
	console.log(JSON.stringify(buildToolCallLog(input)));
}

export type SpanAttributes = Record<
	string,
	string | number | boolean | undefined
>;

/**
 * Run one operation inside a custom Workers trace span.
 *
 * The span records its name, safe attributes, whether it finished or threw
 * (the error's name only, never its message, which might contain data), and
 * always ends. When tracing is not active for the request this is a cheap
 * wrapper around the callback.
 */
export async function withSpan<T>(
	name: string,
	attributes: SpanAttributes,
	fn: () => Promise<T> | T,
): Promise<T> {
	const span = tracing.startSpan(name);
	span.setAttributes(attributes);
	try {
		const result = await tracing.withActiveSpan(span, fn);
		span.setStatus({ code: "ok" });
		return result;
	} catch (error) {
		span.setStatus({
			code: "error",
			message: error instanceof Error ? error.name : "unknown error",
		});
		throw error;
	} finally {
		span.end();
	}
}
