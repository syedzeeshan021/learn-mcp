import {
	createRequestStateCodec,
	inputRequired,
	inputResponse,
	type CallToolResult,
	type InputRequiredResult,
	type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "./tenant";

/**
 * Confirmations for destructive or irreversible tools.
 *
 * A confirmation is either:
 *   1. a form-mode elicitation returned as `input_required` with a sealed
 *      `requestState` (clients that declare form elicitation), or
 *   2. for clients without elicitation, two calls: the first returns a summary
 *      and a sealed confirmation token, and the second sends that token back
 *      as the tool's `confirmation_token` argument.
 *
 * Both paths use MCP SDK v2's createRequestStateCodec: HMAC-SHA256 sealing,
 * a short expiry checked by the codec, and constant-time verification. The
 * form asks only for a short confirmation phrase (never a password, token or
 * payment detail) and the action is not performed until it matches exactly.
 */

export const CONFIRMATION_TTL_SECONDS = 120;
export const CONFIRMATION_KEY = "confirm";
export const CONFIRMATION_TOKEN_FIELD = "confirmation_token";

export type ConfirmationMode = "elicitation" | "fallback";

export type ConfirmationPayload = {
	v: 1;
	tool: string;
	mode: ConfirmationMode;
};

type ConfirmationEnv = { REQUEST_STATE_SECRET?: string };

export type ConfirmationCheck =
	| { status: "confirmed" }
	| {
			status: "respond";
			result: CallToolResult | InputRequiredResult;
	  };

/** The optional input field for the two-call fallback. */
export const confirmationTokenInput = z
	.string()
	.trim()
	.min(1)
	.max(4096)
	.optional()
	.describe(
		"Optional only for clients without elicitation: the sealed confirmation_token returned by the first call, sent back with the same arguments to complete the action.",
	);

/** Optional fields present on the first (challenge) result of the two-call fallback. */
export const confirmationChallengeFields = {
	confirmationRequired: z.literal(true).optional(),
	summary: z.string().optional(),
	confirmationToken: z.string().optional(),
	confirmationWord: z.string().optional(),
};

/**
 * The exact value the codec binds. createRequestStateCodec only binds what
 * this function returns (it HMACs it into a domain-separated bind tag), so it
 * names the company, the user, the tool and the canonicalized arguments.
 * The tool handler verifies the same binding on retry, so a state or token
 * from another company, another user, another tool or different arguments
 * fails verification. Expiry is handled by the codec's TTL envelope (120s).
 */
export function confirmationBinding(
	tenant: Pick<Tenant, "orgId" | "userId">,
	toolName: string,
	args: unknown,
): string {
	return JSON.stringify([
		tenant.orgId,
		tenant.userId,
		toolName,
		canonicalArguments(args),
	]);
}

/** Stable JSON for argument binding, independent of object key order. */
export function canonicalArguments(value: unknown): string {
	const normalise = (input: unknown): unknown => {
		if (Array.isArray(input)) return input.map(normalise);
		if (input !== null && typeof input === "object") {
			const record = input as Record<string, unknown>;
			return Object.fromEntries(
				Object.keys(record)
					.sort()
					.map((key) => [key, normalise(record[key])]),
			);
		}
		return input;
	};
	return JSON.stringify(normalise(value ?? {}));
}

export function confirmationCodec(
	env: ConfirmationEnv,
	tenant: Pick<Tenant, "orgId" | "userId">,
	toolName: string,
	args: unknown,
	ttlSeconds: number = CONFIRMATION_TTL_SECONDS,
) {
	const secret = env.REQUEST_STATE_SECRET;
	if (!secret || secret.length < 32) {
		throw new Error(
			"Confirmations are not configured: REQUEST_STATE_SECRET must be a Worker secret of at least 32 bytes.",
		);
	}
	return createRequestStateCodec<ConfirmationPayload>({
		key: secret,
		ttlSeconds,
		// The codec HMACs this value into its bind tag; it is never embedded
		// raw in the wire state. Company, user, tool and arguments are all here.
		bind: () => confirmationBinding(tenant, toolName, args),
	});
}

function isConfirmationPayload(
	value: unknown,
	toolName: string,
	mode: ConfirmationMode,
): value is ConfirmationPayload {
	if (value === null || typeof value !== "object") return false;
	const payload = value as Record<string, unknown>;
	return (
		payload.v === 1 &&
		payload.tool === toolName &&
		payload.mode === mode
	);
}

function confirmationRefusal(text: string): ConfirmationCheck {
	return {
		status: "respond",
		result: {
			isError: true,
			content: [{ type: "text", text }],
		},
	};
}

function verificationFailure(error: unknown): string {
	const reason = error instanceof Error ? error.message : "malformed";
	if (reason === "expired") {
		return "Confirmation has expired. Call the tool again to request a new confirmation. Nothing was changed.";
	}
	if (reason === "bind") {
		return "Confirmation is not valid for this company, user, tool and arguments. Nothing was changed.";
	}
	return "Confirmation state or token is invalid or was changed. Nothing was changed.";
}

/**
 * Whether the client declared form-mode elicitation for this request.
 * The 2026-07-28 envelope carries per-request capabilities; a bare
 * `elicitation: {}` is the backwards-compatible form-only declaration.
 */
export function clientSupportsFormElicitation(ctx: ServerContext): boolean {
	const envelope = ctx.mcpReq.envelope as
		| Record<string, unknown>
		| undefined;
	const capabilities = envelope?.[
		"io.modelcontextprotocol/clientCapabilities"
	] as { elicitation?: Record<string, unknown> } | undefined;
	const elicitation = capabilities?.elicitation;
	if (
		elicitation === undefined ||
		elicitation === null ||
		typeof elicitation !== "object" ||
		Array.isArray(elicitation)
	) {
		return false;
	}
	const keys = Object.keys(elicitation);
	return keys.length === 0 || elicitation.form !== undefined;
}

const confirmationAnswerSchema = z.object({
	confirmation: z.string().trim().min(1).max(200),
});

export type RequireConfirmationInput = {
	env: ConfirmationEnv;
	tenant: Tenant;
	toolName: string;
	args: unknown;
	/** Exactly what will happen if the user confirms. */
	summary: string;
	/** The word or identifier the user must type in the form. */
	confirmationWord: string;
	confirmationToken?: string;
	ctx: ServerContext;
};

export async function requireConfirmation(
	input: RequireConfirmationInput,
): Promise<ConfirmationCheck> {
	const {
		env,
		tenant,
		toolName,
		args,
		summary,
		confirmationWord,
		confirmationToken,
		ctx,
	} = input;
	const codec = confirmationCodec(env, tenant, toolName, args);

	// Two-call fallback retry: the client sends back the sealed token.
	if (confirmationToken !== undefined) {
		if (confirmationToken.trim().length === 0) {
			return confirmationRefusal(
				"Confirmation token is missing. Nothing was changed.",
			);
		}
		try {
			const payload = await codec.verify(confirmationToken, ctx);
			if (!isConfirmationPayload(payload, toolName, "fallback")) {
				return confirmationRefusal(
					"Confirmation token is not valid for this request. Nothing was changed.",
				);
			}
		} catch (error) {
			return confirmationRefusal(verificationFailure(error));
		}
		return { status: "confirmed" };
	}

	// Elicitation retry: the client echoes requestState and inputResponses.
	const rawState = ctx.mcpReq.requestState();
	if (rawState !== undefined) {
		if (typeof rawState !== "string") {
			return confirmationRefusal(
				"Confirmation state is missing or malformed. Nothing was changed.",
			);
		}
		let payload: unknown;
		try {
			payload = await codec.verify(rawState, ctx);
		} catch (error) {
			return confirmationRefusal(verificationFailure(error));
		}
		if (!isConfirmationPayload(payload, toolName, "elicitation")) {
			return confirmationRefusal(
				"Confirmation state is not valid for this request. Nothing was changed.",
			);
		}

		const response = inputResponse(ctx.mcpReq.inputResponses, CONFIRMATION_KEY);
		if (response.kind !== "elicit") {
			return confirmationRefusal(
				"Confirmation response is missing. Nothing was changed.",
			);
		}
		if (response.action === "decline" || response.action === "cancel") {
			return confirmationRefusal(
				`Confirmation ${response.action === "decline" ? "declined" : "cancelled"}. Nothing was changed.`,
			);
		}
		const parsed = confirmationAnswerSchema.safeParse(response.content);
		if (!parsed.success) {
			return confirmationRefusal(
				`Confirmation response is invalid. Type ${confirmationWord} to confirm; nothing was changed.`,
			);
		}
		if (parsed.data.confirmation.trim() !== confirmationWord) {
			return confirmationRefusal(
				`Confirmation did not match. Type ${confirmationWord} exactly to confirm; nothing was changed.`,
			);
		}
		return { status: "confirmed" };
	}

	if (ctx.mcpReq.inputResponses !== undefined) {
		return confirmationRefusal(
			"Confirmation state is missing. Nothing was changed.",
		);
	}

	// First call. Clients with form elicitation get an input_required result.
	if (clientSupportsFormElicitation(ctx)) {
		const requestState = await codec.mint(
			{ v: 1, tool: toolName, mode: "elicitation" },
			ctx,
		);
		const message = `${summary}\n\nType ${confirmationWord} exactly to confirm. Nothing will change unless it matches.`;
		return {
			status: "respond",
			result: inputRequired({
				inputRequests: {
					[CONFIRMATION_KEY]: inputRequired.elicit({
						message,
						requestedSchema: {
							type: "object",
							properties: {
								confirmation: {
									type: "string",
									title: "Type to confirm",
									description: `Type ${confirmationWord} exactly to confirm.`,
									minLength: 1,
									maxLength: 200,
								},
							},
							required: ["confirmation"],
						},
					}),
				},
				requestState,
			}),
		};
	}

	// No form elicitation declared: return a summary and sealed token.
	const token = await codec.mint(
		{ v: 1, tool: toolName, mode: "fallback" },
		ctx,
	);
	const text = `${summary}\n\nNo change was made. This client did not declare form elicitation support, so call ${toolName} again with the same arguments plus "confirmation_token": "${token}". The token expires shortly and only works for this company, user, tool and these exact arguments.`;
	return {
		status: "respond",
		result: {
			content: [{ type: "text", text }],
			structuredContent: {
				confirmationRequired: true,
				summary,
				confirmationToken: token,
				confirmationWord,
			},
		},
	};
}
