import { describe, expect, it } from "vitest";
import { callMcp, callTool, createUser, mintToken } from "./helpers";

const WIDGET_URIS = [
	"ui://widgets/orders-table.html",
	"ui://widgets/sales-chart.html",
	"ui://widgets/order-form.html",
	"ui://widgets/task-status.html",
];

describe("MCP Apps widgets", () => {
	it("lists and serves every built widget as a self-contained ui:// resource", async () => {
		const user = await createUser("Widget Tester");
		const token = await mintToken(user);

		const list = await callMcp(token, "resources/list", {});
		expect(list.status).toBe(200);
		const resources = list.body.result.resources ?? [];
		for (const uri of WIDGET_URIS) {
			expect(resources).toContainEqual(
				expect.objectContaining({ uri }),
			);
		}

		for (const uri of WIDGET_URIS) {
			const read = await callMcp(token, "resources/read", { uri });
			expect(read.status, uri).toBe(200);
			const contents = read.body.result.contents ?? [];
			expect(contents[0]?.mimeType, uri).toBe("text/html;profile=mcp-app");
			const html = contents[0]?.text ?? "";
			expect(html, uri).toContain('<div id="root"></div>');
			expect(html, uri).toMatch(/<script[^>]*>/i);
			expect(html, uri).not.toMatch(/<script[^>]*\bsrc\s*=/i);
			expect(html, uri).not.toMatch(/<link[^>]*\bhref\s*=/i);
			expect(html, uri).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
			expect(html, uri).not.toMatch(
				/<(?:img|source|video|audio|iframe)\b[^>]*\bsrc\s*=\s*["'](?:https?:)?\/\//i,
			);
		}
	});

	it("links the sales and order-form tools to their widgets", async () => {
		const user = await createUser("Widget Link Tester");
		const token = await mintToken(user);
		const list = await callMcp(token, "tools/list", {});
		expect(list.status).toBe(200);
		const tools = list.body.result.tools ?? [];
		const byName = new Map(tools.map((tool) => [tool.name, tool]));

		const expectedLinks: Array<[string, string, RegExp]> = [
			["list_orders", "ui://widgets/orders-table.html", /orders table/i],
			["get_sales_summary", "ui://widgets/sales-chart.html", /sales chart/i],
			["open_order_form", "ui://widgets/order-form.html", /order form/i],
			["generate_sales_report", "ui://widgets/task-status.html", /taskstatus/i],
		];

		for (const [name, uri, description] of expectedLinks) {
			const tool = byName.get(name);
			expect(tool, name).toBeDefined();
			const ui = tool?._meta?.ui as { resourceUri?: string } | undefined;
			expect(ui?.resourceUri, name).toBe(uri);
			expect(tool?.description, name).toMatch(description);
		}

		// The form calls create_order through the host; it stays callable by
		// both the model and the app (the default visibility).
		const createOrder = byName.get("create_order");
		expect(createOrder).toBeDefined();
		const visibility = (
			createOrder?._meta?.ui as { visibility?: string[] } | undefined
		)?.visibility;
		expect(visibility === undefined || visibility.includes("app")).toBe(true);
	});

	it("returns a structured prefill payload from open_order_form", async () => {
		const user = await createUser("Order Form Tester");
		const token = await mintToken(user);

		const empty = await callTool(token, "open_order_form", {});
		expect(empty.status).toBe(200);
		expect(empty.body.result.isError).toBeFalsy();
		expect(empty.body.result.content[0]?.text).toMatch(/order entry form/i);
		const emptyPayload = empty.body.result.structuredContent as {
			today: string;
			prefill: {
				customer_email: string | null;
				order_date: string | null;
				items: Array<{ product_name: string; quantity: number }>;
			};
		};
		expect(emptyPayload.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(emptyPayload.prefill).toEqual({
			customer_email: null,
			order_date: null,
			items: [],
		});

		const prefilled = await callTool(token, "open_order_form", {
			customer_email: "customer@example.com",
			order_date: "2026-12-19",
			items: [{ product_name: "Ergonomic Chair", quantity: 2 }],
		});
		expect(prefilled.body.result.isError).toBeFalsy();
		expect(prefilled.body.result.structuredContent).toMatchObject({
			prefill: {
				customer_email: "customer@example.com",
				order_date: "2026-12-19",
				items: [{ product_name: "Ergonomic Chair", quantity: 2 }],
			},
		});
	});
});
