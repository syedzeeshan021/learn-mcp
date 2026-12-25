import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "./style.css";

type SummaryRow = Record<string, string | number | null>;

type SalesSummary = {
	groupBy: string;
	columns: string[];
	rows: SummaryRow[];
	truncated: boolean;
	revenueShown: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isSummaryRow(value: unknown): value is SummaryRow {
	if (!isRecord(value)) return false;
	return Object.values(value).every(
		(cell) =>
			cell === null || typeof cell === "string" || typeof cell === "number",
	);
}

function toSalesSummary(value: unknown): SalesSummary | null {
	if (!isRecord(value) || !Array.isArray(value.rows)) return null;
	if (!value.rows.every(isSummaryRow)) return null;

	const rows = value.rows;
	const columns =
		Array.isArray(value.columns) &&
		value.columns.every((column) => typeof column === "string")
			? (value.columns as string[])
			: rows[0]
				? Object.keys(rows[0])
				: [];
	const groupBy =
		typeof value.groupBy === "string" && value.groupBy.length > 0
			? value.groupBy
			: (columns[0] ?? "group");
	const computedRevenue =
		Math.round(
			rows.reduce(
				(sum, row) =>
					sum + (typeof row.revenue === "number" ? row.revenue : 0),
				0,
			) * 100,
		) / 100;

	return {
		groupBy,
		columns,
		rows,
		truncated: value.truncated === true,
		revenueShown:
			typeof value.revenueShown === "number"
				? value.revenueShown
				: computedRevenue,
	};
}

function readSummary(result: {
	structuredContent?: unknown;
	content?: unknown;
}): SalesSummary | null {
	const structured = toSalesSummary(result.structuredContent);
	if (structured) return structured;

	if (!Array.isArray(result.content)) return null;
	for (const block of result.content) {
		if (!isRecord(block) || block.type !== "text") continue;
		if (typeof block.text !== "string") continue;
		try {
			const parsed = toSalesSummary(JSON.parse(block.text));
			if (parsed) return parsed;
		} catch {
			// The first content block is a sentence, not JSON.
		}
	}
	return null;
}

function errorText(result: { content?: unknown }): string {
	if (!Array.isArray(result.content)) return "The summary tool returned an error.";
	const messages = result.content
		.filter(
			(block): block is { type: "text"; text: string } =>
				isRecord(block) &&
				block.type === "text" &&
				typeof block.text === "string",
		)
		.map((block) => block.text.trim())
		.filter(Boolean);
	return messages.join(" ") || "The summary tool returned an error.";
}

const amountFormatter = new Intl.NumberFormat(undefined, {
	maximumFractionDigits: 2,
});

const groupedLabel: Record<string, string> = {
	month: "Sales by month",
	product: "Sales by product",
	customer: "Sales by customer",
};

function revenueOf(row: SummaryRow): number {
	return typeof row.revenue === "number" ? row.revenue : 0;
}

function labelOf(row: SummaryRow, groupBy: string, columns: string[]): string {
	const preferred =
		row[groupBy] !== undefined && row[groupBy] !== null
			? row[groupBy]
			: (() => {
					const key =
						columns.find(
							(column) =>
								column !== "revenue" &&
								column !== "units" &&
								column !== "orders",
						) ?? columns[0];
					return key ? row[key] : null;
				})();
	return preferred === null || preferred === undefined
		? "Unknown"
		: String(preferred);
}

function secondaryOf(row: SummaryRow): string | null {
	const parts: string[] = [];
	if (typeof row.units === "number") {
		parts.push(`${row.units.toLocaleString()} units`);
	}
	if (typeof row.orders === "number") {
		parts.push(`${row.orders.toLocaleString()} orders`);
	}
	return parts.length > 0 ? parts.join(" · ") : null;
}

function SalesChart() {
	const [summary, setSummary] = useState<SalesSummary | null>(null);
	const [received, setReceived] = useState(false);
	const [toolError, setToolError] = useState<string | null>(null);

	const { app, isConnected, error } = useApp({
		appInfo: { name: "SalesChart", version: "1.0.0" },
		capabilities: {},
		onAppCreated: (mcpApp) => {
			mcpApp.ontoolresult = (result) => {
				setReceived(true);
				if (result.isError) {
					setToolError(errorText(result));
					setSummary(null);
					return;
				}
				setToolError(null);
				setSummary(readSummary(result));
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
		return <p className="status">Waiting for the sales summary…</p>;
	}
	if (!summary) {
		return (
			<p role="alert" className="status error">
				The sales summary could not be read.
			</p>
		);
	}

	const title = groupedLabel[summary.groupBy] ?? `Sales by ${summary.groupBy}`;
	if (summary.rows.length === 0) {
		return (
			<main className="widget">
				<h1>{title}</h1>
				<p className="status empty" role="status">
					No sales data to chart.
				</p>
			</main>
		);
	}

	const maxRevenue = Math.max(...summary.rows.map(revenueOf), 0);

	return (
		<main className="widget">
			<div className="widget-header">
				<h1>{title}</h1>
				<span className="total">
					Revenue shown: {amountFormatter.format(summary.revenueShown)}
				</span>
			</div>

			<ul className="bars">
				{summary.rows.map((row, index) => {
					const revenue = revenueOf(row);
					const width =
						maxRevenue > 0
							? Math.max(revenue > 0 ? 1 : 0, (revenue / maxRevenue) * 100)
							: 0;
					const label = labelOf(row, summary.groupBy, summary.columns);
					const secondary = secondaryOf(row);
					return (
						<li className="bar-row" key={`${label}-${index}`}>
							<div className="bar-heading">
								<span className="bar-label">{label}</span>
								<span className="bar-value">
									{amountFormatter.format(revenue)}
								</span>
							</div>
							<div className="bar-track" aria-hidden="true">
								<div
									className="bar-fill"
									style={{ width: `${width}%` }}
								/>
							</div>
							{secondary ? (
								<span className="bar-secondary">{secondary}</span>
							) : null}
						</li>
					);
				})}
			</ul>

			{summary.truncated ? (
				<p className="footnote">
					More groups exist; only the groups shown are charted.
				</p>
			) : null}
		</main>
	);
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(<SalesChart />);
