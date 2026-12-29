import type { McpServer } from "@modelcontextprotocol/server";
import {
	registerAppResource,
	RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";

/**
 * Built widget HTML, inlined into the Worker bundle by Vite.
 *
 * A Worker cannot read files from disk at runtime, and the widget sandbox
 * blocks external scripts and styles. `npm run build:widgets` writes one
 * self-contained HTML file per widget under `widgets/dist/`, and the eager
 * `?raw` glob below turns each file into a string when the Worker is built.
 */
const builtWidgets = import.meta.glob<string>("../widgets/dist/*.html", {
	query: "?raw",
	import: "default",
	eager: true,
});

export type WidgetResource = {
	name: string;
	uri: string;
	html: string;
};

/** The OrdersTable widget resource linked to the list_orders tool. */
export const ORDERS_TABLE_URI = "ui://widgets/orders-table.html";

/** The SalesChart widget resource linked to the get_sales_summary tool. */
export const SALES_CHART_URI = "ui://widgets/sales-chart.html";

/** The OrderForm widget resource linked to the open_order_form tool. */
export const ORDER_FORM_URI = "ui://widgets/order-form.html";

/** The TaskStatus widget resource linked to the generate_sales_report tool. */
export const TASK_STATUS_URI = "ui://widgets/task-status.html";

/** Human-readable names and model-facing descriptions for each widget. */
const WIDGET_METADATA: Record<
	string,
	{ title: string; description: string }
> = {
	"orders-table": {
		title: "Orders table",
		description:
			"Interactive table of individual orders, filled by list_orders. Shows each order's id, date, customer, line count and total; opens when the user wants to see, browse, search or filter orders.",
	},
	"order-form": {
		title: "Order entry form",
		description:
			"Interactive form for entering a new order, opened by open_order_form. The user fills in customer email, order date and product lines; submitting calls create_order through the host for the signed-in company.",
	},
	"sales-chart": {
		title: "Sales chart",
		description:
			"Interactive bar chart of sales totals, filled by get_sales_summary. Groups revenue by month, product or customer; opens when the user asks for a chart, revenue total, trend, top products or best customers.",
	},
	"task-status": {
		title: "Task status",
		description:
			"Progress and finished sales report for a generate_sales_report task. Polls get_report_status to show the current Workflow step, waiting states, and the saved monthly, product and customer totals once ready.",
	},
};

export const WIDGET_RESOURCES: WidgetResource[] = Object.entries(builtWidgets)
	.map(([path, html]) => {
		const file = path.split("/").pop() ?? path;
		const name = file.replace(/\.html$/, "");
		return { name, uri: `ui://widgets/${file}`, html };
	})
	.sort((a, b) => a.uri.localeCompare(b.uri));

/**
 * Register every built widget as a standard MCP Apps `ui://` resource.
 *
 * Resources are static templates: no company or user data lives here. The
 * signed-in company's data reaches a widget only through its linked tool's
 * result, and any tool the widget calls runs through the host with the same
 * verified tenant checks as a normal tool call.
 */
export function registerWidgetResources(
	server: Pick<McpServer, "registerResource">,
): void {
	for (const widget of WIDGET_RESOURCES) {
		const metadata = WIDGET_METADATA[widget.name] ?? {
			title: `Widget: ${widget.name}`,
			description: `MCP Apps widget ${widget.name}`,
		};
		registerAppResource(
			server,
			metadata.title,
			widget.uri,
			{ description: metadata.description },
			async () => ({
				contents: [
					{
						uri: widget.uri,
						mimeType: RESOURCE_MIME_TYPE,
						text: widget.html,
					},
				],
			}),
		);
	}
}
