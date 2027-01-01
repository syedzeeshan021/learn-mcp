import { env } from "cloudflare:workers";
import type { ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import {
	confirmationCodec,
	CONFIRMATION_KEY,
	type ConfirmationPayload,
} from "../src/confirmations";
import type { Tenant } from "../src/tenant";
import {
	addMember,
	callMcp,
	callTool,
	createUser,
	mintToken,
	type McpResponse,
	type TestUser,
} from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

const FORM_ELICITATION = { elicitation: { form: {} } };
const URL_ONLY_ELICITATION = { elicitation: { url: {} } };

type ToolResult = {
	resultType?: string;
	requestState?: string;
	inputRequests?: Record<
		string,
		{
			method?: string;
			params?: {
				mode?: string;
				message?: string;
				requestedSchema?: {
					type?: string;
					properties?: Record<string, { type?: string }>;
					required?: string[];
				};
			};
		}
	>;
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

function resultOf(response: McpResponse): ToolResult {
	return (response.body.result ?? {}) as unknown as ToolResult;
}

function textOf(response: McpResponse): string {
	const result = resultOf(response);
	return (result.content ?? [])
		.map((part) => part.text ?? "")
		.join("\n");
}

function modernCall(
	token: string,
	name: string,
	args: Record<string, unknown>,
	options: {
		capabilities?: Record<string, unknown>;
		requestState?: string;
		inputResponses?: Record<string, unknown>;
		id?: number;
	} = {},
) {
	const params: Record<string, unknown> = { name, arguments: args };
	if (options.requestState !== undefined) {
		params.requestState = options.requestState;
	}
	if (options.inputResponses !== undefined) {
		params.inputResponses = options.inputResponses;
	}
	return callMcp(token, "tools/call", params, options.id ?? 1, {
		modern: true,
		capabilities: options.capabilities ?? FORM_ELICITATION,
	});
}

function accepted(word: string) {
	return {
		[CONFIRMATION_KEY]: {
			action: "accept",
			content: { confirmation: word },
		},
	};
}

async function draftExists(token: string): Promise<boolean> {
	const response = await callTool(token, "view_draft", {});
	const result = resultOf(response);
	const draft = (result.structuredContent as { draft?: unknown } | undefined)
		?.draft;
	return draft !== null && draft !== undefined;
}

async function addDraft(token: string): Promise<void> {
	const response = await callTool(token, "add_to_draft", {
		customer_email: "draft-confirm@example.com",
		items: [{ product_name: "Desk Lamp", quantity: 1 }],
	});
	expect(response.body.result.isError, textOf(response)).toBeUndefined();
}

function tenantOf(user: TestUser): Tenant {
	return {
		userId: user.id,
		orgId: user.orgId,
		role: "admin",
		tier: "shared",
		databaseBinding: null,
	};
}

const dummyContext = {} as ServerContext;

async function expiredState(
	user: TestUser,
	mode: "elicitation" | "fallback",
): Promise<string> {
	const codec = confirmationCodec(
		env,
		tenantOf(user),
		"clear_draft",
		{},
		-1,
	);
	return codec.mint(
		{ v: 1, tool: "clear_draft", mode } satisfies ConfirmationPayload,
		dummyContext,
	);
}

function mutateToken(value: string): string {
	const index = Math.floor(value.length / 2);
	const original = value[index] ?? "A";
	const replacement = original === "A" ? "B" : "A";
	return value.slice(0, index) + replacement + value.slice(index + 1);
}

describe("elicitation confirmation with sealed requestState", () => {
	it("asks a form-mode elicitation with exact summary and confirmation word", async () => {
		const user = await createUser("Confirm prompt");
		const token = await mintToken(user);
		await addDraft(token);

		const response = await modernCall(token, "clear_draft", {});
		expect(response.status).toBe(200);
		const result = resultOf(response);
		expect(result.resultType).toBe("input_required");
		expect(typeof result.requestState).toBe("string");
		expect(result.requestState).toMatch(/^v1\./);

		const request = result.inputRequests?.[CONFIRMATION_KEY];
		expect(request?.method).toBe("elicitation/create");
		expect(request?.params?.mode).toBe("form");
		expect(request?.params?.message).toContain("Delete your current draft order");
		expect(request?.params?.message).toContain("Type CLEAR");
		const schema = request?.params?.requestedSchema;
		expect(schema?.required).toEqual(["confirmation"]);
		expect(Object.keys(schema?.properties ?? {})).toEqual(["confirmation"]);
		expect(schema?.properties?.confirmation?.type).toBe("string");
		expect(await draftExists(token)).toBe(true);
	});

	it("completes the action only after the accepted response matches", async () => {
		const user = await createUser("Confirm accepted");
		const token = await mintToken(user);
		await addDraft(token);
		const prompt = resultOf(await modernCall(token, "clear_draft", {}));

		const wrong = await modernCall(token, "clear_draft", {}, {
			requestState: prompt.requestState,
			inputResponses: accepted("clear"),
			id: 2,
		});
		expect(resultOf(wrong).isError).toBe(true);
		expect(textOf(wrong)).toContain("did not match");
		expect(await draftExists(token)).toBe(true);

		const retry = await modernCall(token, "clear_draft", {}, {
			requestState: prompt.requestState,
			inputResponses: accepted("CLEAR"),
			id: 3,
		});
		expect(resultOf(retry).isError).toBeUndefined();
		expect(resultOf(retry).structuredContent).toMatchObject({ cleared: true });
		expect(await draftExists(token)).toBe(false);
	});

	it("refuses a retry whose requestState is missing", async () => {
		const user = await createUser("Confirm missing state");
		const token = await mintToken(user);
		await addDraft(token);
		await modernCall(token, "clear_draft", {});

		const response = await modernCall(token, "clear_draft", {}, {
			inputResponses: accepted("CLEAR"),
			id: 2,
		});
		expect(resultOf(response).isError).toBe(true);
		expect(textOf(response)).toContain("state is missing");
		expect(await draftExists(token)).toBe(true);
	});

	it("refuses a retry whose requestState was changed", async () => {
		const user = await createUser("Confirm changed state");
		const token = await mintToken(user);
		await addDraft(token);
		const prompt = resultOf(await modernCall(token, "clear_draft", {}));

		const response = await modernCall(token, "clear_draft", {}, {
			requestState: mutateToken(prompt.requestState ?? ""),
			inputResponses: accepted("CLEAR"),
			id: 2,
		});
		expect(resultOf(response).isError).toBe(true);
		expect(textOf(response)).toMatch(/invalid or was changed/i);
		expect(await draftExists(token)).toBe(true);
	});

	it("refuses a retry whose requestState has expired", async () => {
		const user = await createUser("Confirm expired state");
		const token = await mintToken(user);
		await addDraft(token);
		const state = await expiredState(user, "elicitation");

		const response = await modernCall(token, "clear_draft", {}, {
			requestState: state,
			inputResponses: accepted("CLEAR"),
			id: 2,
		});
		expect(resultOf(response).isError).toBe(true);
		expect(textOf(response)).toContain("expired");
		expect(await draftExists(token)).toBe(true);
	});

	it("refuses a confirmation requestState replayed by a user from another company", async () => {
		const alice = await createUser("Confirm replay A");
		const bob = await createUser("Confirm replay B");
		const aliceToken = await mintToken(alice);
		const bobToken = await mintToken(bob);
		await addDraft(aliceToken);
		await addDraft(bobToken);
		const prompt = resultOf(await modernCall(aliceToken, "clear_draft", {}));

		const response = await modernCall(bobToken, "clear_draft", {}, {
			requestState: prompt.requestState,
			inputResponses: accepted("CLEAR"),
			id: 2,
		});
		expect(resultOf(response).isError).toBe(true);
		expect(textOf(response)).toContain("not valid for this company, user");
		expect(await draftExists(aliceToken)).toBe(true);
		expect(await draftExists(bobToken)).toBe(true);
	});

	it("refuses a declined or cancelled elicitation without changing anything", async () => {
		const user = await createUser("Confirm declined");
		const token = await mintToken(user);
		await addDraft(token);
		const prompt = resultOf(await modernCall(token, "clear_draft", {}));

		const declined = await modernCall(token, "clear_draft", {}, {
			requestState: prompt.requestState,
			inputResponses: {
				[CONFIRMATION_KEY]: { action: "decline" },
			},
			id: 2,
		});
		expect(resultOf(declined).isError).toBe(true);
		expect(textOf(declined)).toContain("declined");
		expect(await draftExists(token)).toBe(true);
	});

	it("asks IMPORT before queueing a bulk import", async () => {
		const user = await createUser("Confirm bulk import");
		const token = await mintToken(user);
		const csv =
			"customer_email,order_date,product_name,quantity\nbuyer@example.com,2026-12-27,Desk Lamp,1\n";

		const response = await modernCall(token, "bulk_import_orders", { csv });
		const result = resultOf(response);
		expect(result.resultType).toBe("input_required");
		const request = result.inputRequests?.[CONFIRMATION_KEY];
		expect(request?.params?.message).toContain("1 order row");
		expect(request?.params?.message).toContain("Type IMPORT");
		expect(request?.params?.requestedSchema?.properties?.confirmation?.type).toBe(
			"string",
		);
	});

	it("asks for the exact policy file name and does not write before confirmation", async () => {
		const user = await createUser("Confirm policy");
		const token = await mintToken(user);
		const args = {
			file: `confirm-${user.orgId}.md`,
			content:
				"# Confirm Policy\n\n1. Standard customers may receive a discount of up to 10 percent.\n",
		};
		const response = await modernCall(token, "add_policy_document", args);
		const result = resultOf(response);
		expect(result.resultType).toBe("input_required");
		expect(result.inputRequests?.[CONFIRMATION_KEY]?.params?.message).toContain(
			args.file,
		);
		expect(
			result.inputRequests?.[CONFIRMATION_KEY]?.params?.message,
		).toContain("1 rule passage");

		const wrong = await modernCall(token, "add_policy_document", args, {
			requestState: result.requestState,
			inputResponses: accepted("wrong-file.md"),
			id: 2,
		});
		expect(resultOf(wrong).isError).toBe(true);
		expect(textOf(wrong)).toContain("did not match");
	});

	it.skipIf(!__HAS_DEV_BRANCH__)(
		"writes the policy document once the exact file name is confirmed",
		async () => {
			const user = await createUser("Confirm policy write");
			const token = await mintToken(user);
			const args = {
				file: `confirm-${user.orgId}.md`,
				content:
					"# Confirm Policy\n\n1. Standard customers may receive a discount of up to 10 percent.\n",
			};
			const response = await modernCall(token, "add_policy_document", args);
			const result = resultOf(response);
			expect(result.resultType).toBe("input_required");

			const confirmed = await modernCall(token, "add_policy_document", args, {
				requestState: result.requestState,
				inputResponses: accepted(args.file),
				id: 3,
			});
			expect(resultOf(confirmed).isError).toBeUndefined();
			expect(resultOf(confirmed).structuredContent).toMatchObject({
				file: args.file,
				passages: 1,
			});
		},
	);
});

describe("two-call fallback for clients without form elicitation", () => {
	it("returns a summary and sealed token first, then executes with the token", async () => {
		const user = await createUser("Fallback success");
		const token = await mintToken(user);
		await addDraft(token);

		const first = await callTool(token, "clear_draft", {});
		const firstResult = resultOf(first);
		expect(firstResult.isError).toBeUndefined();
		expect(firstResult.structuredContent).toMatchObject({
			confirmationRequired: true,
			confirmationWord: "CLEAR",
		});
		const confirmationToken = firstResult.structuredContent
			?.confirmationToken as string;
		expect(typeof confirmationToken).toBe("string");
		expect(textOf(first)).toContain("Delete your current draft order");
		expect(textOf(first)).toContain("No change was made");
		expect(await draftExists(token)).toBe(true);

		const second = await callTool(token, "clear_draft", {
			confirmation_token: confirmationToken,
		});
		expect(resultOf(second).isError).toBeUndefined();
		expect(resultOf(second).structuredContent).toMatchObject({ cleared: true });
		expect(await draftExists(token)).toBe(false);
	});

	it("falls back when the client only declares URL elicitation, not form", async () => {
		const user = await createUser("Fallback url-only");
		const token = await mintToken(user);
		await addDraft(token);
		const response = await modernCall(
			token,
			"clear_draft",
			{},
			{ capabilities: URL_ONLY_ELICITATION },
		);
		const result = resultOf(response);
		expect(result.resultType).not.toBe("input_required");
		expect(result.structuredContent).toMatchObject({
			confirmationRequired: true,
		});
		expect(typeof result.structuredContent?.confirmationToken).toBe("string");
		expect(await draftExists(token)).toBe(true);
	});

	it("refuses an expired fallback token", async () => {
		const user = await createUser("Fallback expired");
		const token = await mintToken(user);
		await addDraft(token);
		const tokenValue = await expiredState(user, "fallback");

		const response = await callTool(token, "clear_draft", {
			confirmation_token: tokenValue,
		});
		expect(resultOf(response).isError).toBe(true);
		expect(textOf(response)).toContain("expired");
		expect(await draftExists(token)).toBe(true);
	});

	it("refuses a tampered fallback token", async () => {
		const user = await createUser("Fallback tampered");
		const token = await mintToken(user);
		await addDraft(token);
		const first = resultOf(await callTool(token, "clear_draft", {}));
		const confirmationToken = first.structuredContent
			?.confirmationToken as string;

		const response = await callTool(token, "clear_draft", {
			confirmation_token: mutateToken(confirmationToken),
		});
		expect(resultOf(response).isError).toBe(true);
		expect(await draftExists(token)).toBe(true);
	});

	it("refuses a changed-argument retry and leaves the other member in place", async () => {
		const admin = await createUser("Fallback admin");
		const guestA = await createUser("Fallback guest A");
		const guestB = await createUser("Fallback guest B");
		await addMember(admin.orgId, guestA.id, "member");
		await addMember(admin.orgId, guestB.id, "member");
		const adminToken = await mintToken(admin, { orgId: admin.orgId });

		const first = resultOf(
			await callTool(adminToken, "remove_member", { email: guestA.email }),
		);
		const confirmationToken = first.structuredContent
			?.confirmationToken as string;
		expect(typeof confirmationToken).toBe("string");

		const changed = await callTool(adminToken, "remove_member", {
			email: guestB.email,
			confirmation_token: confirmationToken,
		});
		expect(resultOf(changed).isError).toBe(true);
		expect(textOf(changed)).toContain("not valid for this company, user");

		const members = await callTool(adminToken, "list_company_members", {});
		const listed = (
			resultOf(members).structuredContent as {
				members: Array<{ email: string }>;
			}
		).members.map((member) => member.email);
		expect(listed).toContain(guestA.email);
		expect(listed).toContain(guestB.email);
	});

	it("refuses a confirmation token replayed by a user from another company", async () => {
		const alice = await createUser("Fallback replay A");
		const bob = await createUser("Fallback replay B");
		const aliceToken = await mintToken(alice);
		const bobToken = await mintToken(bob);
		await addDraft(aliceToken);
		await addDraft(bobToken);

		const first = resultOf(await callTool(aliceToken, "clear_draft", {}));
		const confirmationToken = first.structuredContent
			?.confirmationToken as string;

		const replay = await callTool(bobToken, "clear_draft", {
			confirmation_token: confirmationToken,
		});
		expect(resultOf(replay).isError).toBe(true);
		expect(textOf(replay)).toContain("not valid for this company, user");
		expect(await draftExists(aliceToken)).toBe(true);
		expect(await draftExists(bobToken)).toBe(true);
	});
});
