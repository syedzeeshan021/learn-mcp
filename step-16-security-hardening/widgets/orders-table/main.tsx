import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "./style.css";

type OrderRow = {
	orderId: string;
	orderDate: string;
	customer: string;
	lines: number;
	total: number;
};

type OrderPage = {
	orders: OrderRow[];
	returned?: number;
	nextCursor?: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isOrderRow(value: unknown): value is OrderRow {
	return (
		isRecord(value) &&
		typeof value.orderId === "string" &&
		typeof value.orderDate === "string" &&
		typeof value.customer === "string" &&
		typeof value.lines === "number" &&
		typeof value.total === "number"
	);
}

/**
 * The tool result normally carries structuredContent, but hosts differ: some
 * deliver only the text blocks. Accept either shape without trusting it as
 * HTML. Text is always rendered through React, which escapes it.
 */
function toOrderPage(value: unknown): OrderPage | null {
	if (Array.isArray(value)) {
		return value.every(isOrderRow) ? { orders: value } : null;
	}
	if (!isRecord(value) || !Array.isArray(value.orders)) return null;
	if (!value.orders.every(isOrderRow)) return null;
	return {
		orders: value.orders,
		returned:
			typeof value.returned === "number"
				? value.returned
				: value.orders.length,
		nextCursor:
			typeof value.nextCursor === "string" ? value.nextCursor : null,
	};
}

function readOrderPage(result: {
	structuredContent?: unknown;
	content?: unknown;
}): OrderPage | null {
	const structured = toOrderPage(result.structuredContent);
	if (structured) return structured;

	if (!Array.isArray(result.content)) return null;
	for (const block of result.content) {
		if (!isRecord(block) || block.type !== "text") continue;
		if (typeof block.text !== "string") continue;
		try {
			const parsed = toOrderPage(JSON.parse(block.text));
			if (parsed) return parsed;
		} catch {
			// The first content block is a human sentence, not JSON.
		}
	}
	return null;
}

function errorText(result: { content?: unknown }): string {
	if (!Array.isArray(result.content)) return "The orders tool returned an error.";
	const messages = result.content
		.filter(
			(block): block is { type: "text"; text: string } =>
				isRecord(block) &&
				block.type === "text" &&
				typeof block.text === "string",
		)
		.map((block) => block.text.trim())
		.filter(Boolean);
	return messages.join(" ") || "The orders tool returned an error.";
}

const amountFormatter = new Intl.NumberFormat(undefined, {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

function OrdersTable() {
	const [page, setPage] = useState<OrderPage | null>(null);
	const [received, setReceived] = useState(false);
	const [toolError, setToolError] = useState<string | null>(null);

	const { app, isConnected, error } = useApp({
		appInfo: { name: "OrdersTable", version: "1.0.0" },
		capabilities: {},
		onAppCreated: (mcpApp) => {
			mcpApp.ontoolresult = (result) => {
				setReceived(true);
				if (result.isError) {
					setToolError(errorText(result));
					setPage(null);
					return;
				}
				setToolError(null);
				setPage(readOrderPage(result));
			};
		},
	});

	useHostStyles(app, app?.getHostContext());

	if (error) {
		return (
			<p role="alert" className="status error">
				This widget could not connect: {error.message}
			</p>
		);
	}

	if (!isConnected) {
		return <p className="status">Connecting to the host…</p>;
	}

	if (toolError) {
		return (
			<p role="alert" className="status error">
				{toolError}
			</p>
		);
	}

	if (!received) {
		return <p className="status">Waiting for the orders result…</p>;
	}

	if (!page) {
		return (
			<p role="alert" className="status error">
				The orders result could not be read.
			</p>
		);
	}

	if (page.orders.length === 0) {
		return (
			<main className="widget">
				<h1>Orders</h1>
				<p className="status empty" role="status">
					No orders match these filters.
				</p>
			</main>
		);
	}

	const shown = page.returned ?? page.orders.length;

	return (
		<main className="widget">
			<div className="widget-header">
				<h1>Orders</h1>
				<span className="count">{shown} shown</span>
			</div>
			<div className="table-wrap">
				<table className="orders">
					<caption className="sr-only">Orders, newest first</caption>
					<thead>
						<tr>
							<th scope="col">Order</th>
							<th scope="col">Date</th>
							<th scope="col">Customer</th>
							<th scope="col" className="num">
								Lines
							</th>
							<th scope="col" className="num">
								Total
							</th>
						</tr>
					</thead>
					<tbody>
						{page.orders.map((order) => (
							<tr key={order.orderId}>
								<th scope="row" className="order-id">
									{order.orderId}
								</th>
								<td className="date">{order.orderDate}</td>
								<td>{order.customer}</td>
								<td className="num">{order.lines}</td>
								<td className="num total">
									{amountFormatter.format(order.total)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{page.nextCursor ? (
				<p className="footnote">
					More orders are available. Ask for the next page.
				</p>
			) : null}
		</main>
	);
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(<OrdersTable />);
