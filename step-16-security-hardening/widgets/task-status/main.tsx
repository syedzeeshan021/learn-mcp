import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "./style.css";

type MonthlyTotal = { month: string; orders: number; revenue: number };
type ProductTotal = { product: string; units: number; revenue: number };
type CustomerTotal = { customer: string; orders: number; revenue: number };

type ReportSummary = {
	year: number;
	orderCount: number;
	totalRevenue: number;
	averageOrderValue: number;
	monthly: MonthlyTotal[];
	products: ProductTotal[];
	customers: CustomerTotal[];
};

type ReportStatus = {
	runId: string;
	year: number;
	status: string;
	finished: boolean;
	currentStep: string;
	error: string | null;
	refusalReason: string | null;
	summary: ReportSummary | null;
};

const POLL_MS = 2_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function toMonthly(value: unknown): MonthlyTotal | null {
	if (
		!isRecord(value) ||
		typeof value.month !== "string" ||
		!isNumber(value.orders) ||
		!isNumber(value.revenue)
	) {
		return null;
	}
	return {
		month: value.month,
		orders: value.orders,
		revenue: value.revenue,
	};
}

function toProduct(value: unknown): ProductTotal | null {
	if (
		!isRecord(value) ||
		typeof value.product !== "string" ||
		!isNumber(value.units) ||
		!isNumber(value.revenue)
	) {
		return null;
	}
	return {
		product: value.product,
		units: value.units,
		revenue: value.revenue,
	};
}

function toCustomer(value: unknown): CustomerTotal | null {
	if (
		!isRecord(value) ||
		typeof value.customer !== "string" ||
		!isNumber(value.orders) ||
		!isNumber(value.revenue)
	) {
		return null;
	}
	return {
		customer: value.customer,
		orders: value.orders,
		revenue: value.revenue,
	};
}

function toSummary(value: unknown): ReportSummary | null {
	if (
		!isRecord(value) ||
		!isNumber(value.year) ||
		!isNumber(value.orderCount) ||
		!isNumber(value.totalRevenue) ||
		!isNumber(value.averageOrderValue) ||
		!Array.isArray(value.monthly) ||
		!Array.isArray(value.products) ||
		!Array.isArray(value.customers)
	) {
		return null;
	}
	const monthly = value.monthly.map(toMonthly);
	const products = value.products.map(toProduct);
	const customers = value.customers.map(toCustomer);
	if (
		monthly.some((row) => row === null) ||
		products.some((row) => row === null) ||
		customers.some((row) => row === null)
	) {
		return null;
	}
	return {
		year: value.year,
		orderCount: value.orderCount,
		totalRevenue: value.totalRevenue,
		averageOrderValue: value.averageOrderValue,
		monthly: monthly as MonthlyTotal[],
		products: products as ProductTotal[],
		customers: customers as CustomerTotal[],
	};
}

function toReportStatus(value: unknown): ReportStatus | null {
	if (
		!isRecord(value) ||
		typeof value.runId !== "string" ||
		!isNumber(value.year) ||
		typeof value.status !== "string" ||
		typeof value.finished !== "boolean" ||
		typeof value.currentStep !== "string"
	) {
		return null;
	}
	return {
		runId: value.runId,
		year: value.year,
		status: value.status,
		finished: value.finished,
		currentStep: value.currentStep,
		error: typeof value.error === "string" ? value.error : null,
		refusalReason:
			typeof value.refusalReason === "string" ? value.refusalReason : null,
		summary: toSummary(value.summary),
	};
}

/**
 * The task tool returns a flat CreateTaskResult (resultType: "task", taskId),
 * but hosts may wrap or serialize the handle differently. Read the task ID from
 * the top level, structuredContent, or a JSON text block without trusting it.
 */
function readTaskId(result: unknown): string | null {
	if (!isRecord(result)) return null;
	if (typeof result.taskId === "string") return result.taskId;
	if (isRecord(result.structuredContent)) {
		const structured = result.structuredContent;
		if (typeof structured.taskId === "string") return structured.taskId;
		if (typeof structured.runId === "string") return structured.runId;
	}
	if (!Array.isArray(result.content)) return null;
	for (const block of result.content) {
		if (!isRecord(block) || block.type !== "text") continue;
		if (typeof block.text !== "string") continue;
		try {
			const parsed: unknown = JSON.parse(block.text);
			if (isRecord(parsed)) {
				if (typeof parsed.taskId === "string") return parsed.taskId;
				if (typeof parsed.runId === "string") return parsed.runId;
			}
		} catch {
			// Human-readable sentences are not JSON.
		}
	}
	return null;
}

function parseContentJson(
	result: { content?: unknown },
	reader: (value: unknown) => ReportStatus | null,
): ReportStatus | null {
	if (!Array.isArray(result.content)) return null;
	for (const block of result.content) {
		if (!isRecord(block) || block.type !== "text") continue;
		if (typeof block.text !== "string") continue;
		try {
			const parsed = reader(JSON.parse(block.text));
			if (parsed) return parsed;
		} catch {
			// Plain summary sentences are not JSON.
		}
	}
	return null;
}

function errorText(result: { content?: unknown }): string {
	if (!Array.isArray(result.content)) return "The report status tool returned an error.";
	const messages = result.content
		.filter(
			(block): block is { type: "text"; text: string } =>
				isRecord(block) &&
				block.type === "text" &&
				typeof block.text === "string",
		)
		.map((block) => block.text.trim())
		.filter(Boolean);
	return messages.join(" ") || "The report status tool returned an error.";
}

function readableHostError(error: unknown): string {
	const raw =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: String(error);
	const embedded = raw.match(/text=(['"])([\s\S]*?)\1,\s*annotations=/);
	if (embedded?.[2]) return embedded[2];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (isRecord(parsed) && typeof parsed.detail === "string") {
			const detailEmbedded = parsed.detail.match(
				/text=(['"])([\s\S]*?)\1,\s*annotations=/,
			);
			return detailEmbedded?.[2] ?? parsed.detail;
		}
	} catch {
		// Not a JSON wrapper; show the original message.
	}
	return raw;
}

const amountFormatter = new Intl.NumberFormat(undefined, {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

const STATUS_LABELS: Record<string, string> = {
	queued: "Queued",
	running: "Running",
	awaiting_confirmation: "Waiting for confirmation",
	awaiting_approval: "Awaiting approval",
	published: "Published",
	refused: "Refused",
	expired: "Expired",
	failed: "Failed",
	cancelled: "Cancelled",
};

function statusLabel(status: string): string {
	return STATUS_LABELS[status] ?? status;
}

function statusTone(status: string, finished: boolean): string {
	if (status === "published") return "success";
	if (
		status === "failed" ||
		status === "refused" ||
		status === "expired" ||
		status === "cancelled"
	) {
		return "danger";
	}
	if (status === "awaiting_confirmation" || status === "awaiting_approval") {
		return "warning";
	}
	return finished ? "success" : "";
}

function progressPercent(status: string, currentStep: string, finished: boolean): number {
	if (finished) return 100;
	switch (status) {
		case "queued":
			return 10;
		case "awaiting_confirmation":
			return 30;
		case "awaiting_approval":
			return 80;
		case "running": {
			const match = currentStep.match(/page\s+(\d+)/i);
			const page = match ? Number(match[1]) : 0;
			return page > 0 ? Math.min(70, 20 + page * 10) : 35;
		}
		default:
			return 20;
	}
}

function TaskStatus() {
	const [taskId, setTaskId] = useState<string | null>(null);
	const [report, setReport] = useState<ReportStatus | null>(null);
	const [received, setReceived] = useState(false);
	const [toolError, setToolError] = useState<string | null>(null);
	const [pollError, setPollError] = useState<string | null>(null);
	const activeTaskId = useRef<string | null>(null);

	const { app, isConnected, error } = useApp({
		appInfo: { name: "TaskStatus", version: "1.0.0" },
		capabilities: {},
		onAppCreated: (mcpApp) => {
			mcpApp.ontoolresult = (result) => {
				setReceived(true);

				// Some hosts also emit tool-result notifications for the app's
				// own get_report_status polls. Treat that as a status update.
				const polledStatus = !result.isError
					? (toReportStatus(result.structuredContent) ??
						parseContentJson(result, toReportStatus))
					: null;
				if (polledStatus) {
					setToolError(null);
					setPollError(null);
					if (!activeTaskId.current) {
						activeTaskId.current = polledStatus.runId;
						setTaskId(polledStatus.runId);
					}
					setReport(polledStatus);
					return;
				}

				if (result.isError) {
					if (activeTaskId.current) {
						setPollError(errorText(result));
					} else {
						setToolError(errorText(result));
					}
					return;
				}

				const id = readTaskId(result);
				if (!id) {
					if (activeTaskId.current) return;
					setToolError("The report task handle could not be read.");
					setTaskId(null);
					setReport(null);
					return;
				}
				setToolError(null);
				setPollError(null);
				setReport(null);
				activeTaskId.current = id;
				setTaskId(id);
			};
		},
	});

	useEffect(() => {
		if (!app || !isConnected || !taskId) return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const poll = async () => {
			try {
				const result = await app.callServerTool({
					name: "get_report_status",
					arguments: { run_id: taskId },
				});
				if (cancelled) return;
				if (result.isError) {
					setPollError(errorText(result));
				} else {
					const current =
						toReportStatus(result.structuredContent) ??
						parseContentJson(result, toReportStatus);
					if (current) {
						setReport(current);
						setPollError(null);
						if (current.finished) return;
					} else {
						setPollError("The report status could not be read.");
					}
				}
			} catch (pollFailure) {
				if (!cancelled) setPollError(readableHostError(pollFailure));
			}
			if (!cancelled) timer = setTimeout(poll, POLL_MS);
		};

		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
		};
	}, [app, isConnected, taskId]);

	useHostStyles(app, app?.getHostContext());

	if (error) {
		return (
			<p role="alert" className="status error">
				This widget could not connect: {error.message}
			</p>
		);
	}

	if (!isConnected) {
		return <p className="status">Connecting to the host.</p>;
	}

	if (toolError) {
		return (
			<p role="alert" className="status error">
				{toolError}
			</p>
		);
	}

	if (!received) {
		return <p className="status">Waiting for the report task.</p>;
	}

	if (!taskId) {
		return <p className="status">Starting the report task.</p>;
	}

	if (!report) {
		return (
			<main className="widget">
				<div className="widget-header">
					<h1>Sales report</h1>
					<span className="badge">Starting</span>
				</div>
				<p className="task-id">Task {taskId}</p>
				<div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={5}>
					<div className="progress-bar" style={{ width: "5%" }} />
				</div>
				<p className="current-step">Starting the report Workflow…</p>
				{pollError ? <p className="note error">{pollError}</p> : null}
			</main>
		);
	}

	const tone = statusTone(report.status, report.finished);
	const percent = progressPercent(report.status, report.currentStep, report.finished);
	const summary = report.summary;
	const detail =
		report.refusalReason ??
		(report.status === "cancelled" || report.status === "failed" || report.status === "expired"
			? report.error
			: null);

	return (
		<main className="widget">
			<div className="widget-header">
				<h1>Sales report</h1>
				<span className={`badge ${tone}`}>{statusLabel(report.status)}</span>
			</div>
			<p className="task-id">Task {report.runId}</p>
			<div
				className={`progress ${tone}`}
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={percent}
				aria-label="Report progress"
			>
				<div className="progress-bar" style={{ width: `${percent}%` }} />
			</div>
			<p className="current-step">Current step: {report.currentStep}</p>

			{report.status === "awaiting_confirmation" ? (
				<p className="note">
					This report covers more than a year of orders. Answer the
					confirmation request in the client to continue, or cancel the task.
				</p>
			) : null}
			{report.status === "awaiting_approval" ? (
				<p className="note">
					The report totals are saved. A company admin can approve it with
					approve_report; this widget refreshes automatically.
				</p>
			) : null}
			{detail ? <p className="note error">{detail}</p> : null}
			{pollError ? <p className="note error">{pollError}</p> : null}

			{summary ? (
				<section className="report" aria-label="Saved sales report">
					<div className="report-header">
						<h2>
							{report.status === "published"
								? "Finished report"
								: "Saved report"}
						</h2>
						<span>
							{summary.year} · {summary.orderCount} order(s)
						</span>
					</div>
					<dl className="totals">
						<div>
							<dt>Total revenue</dt>
							<dd>{amountFormatter.format(summary.totalRevenue)}</dd>
						</div>
						<div>
							<dt>Orders</dt>
							<dd>{summary.orderCount}</dd>
						</div>
						<div>
							<dt>Average order</dt>
							<dd>{amountFormatter.format(summary.averageOrderValue)}</dd>
						</div>
					</dl>

					<div className="grid">
						<div>
							<h3>Top products</h3>
							<table>
								<thead>
									<tr>
										<th scope="col">Product</th>
										<th scope="col" className="num">
											Units
										</th>
										<th scope="col" className="num">
											Revenue
										</th>
									</tr>
								</thead>
								<tbody>
									{summary.products.length === 0 ? (
										<tr>
											<td colSpan={3}>No product totals.</td>
										</tr>
									) : (
										summary.products.map((row) => (
											<tr key={row.product}>
												<td>{row.product}</td>
												<td className="num">{row.units}</td>
												<td className="num">
													{amountFormatter.format(row.revenue)}
												</td>
											</tr>
										))
									)}
								</tbody>
							</table>
						</div>
						<div>
							<h3>Top customers</h3>
							<table>
								<thead>
									<tr>
										<th scope="col">Customer</th>
										<th scope="col" className="num">
											Orders
										</th>
										<th scope="col" className="num">
											Revenue
										</th>
									</tr>
								</thead>
								<tbody>
									{summary.customers.length === 0 ? (
										<tr>
											<td colSpan={3}>No customer totals.</td>
										</tr>
									) : (
										summary.customers.map((row) => (
											<tr key={row.customer}>
												<td>{row.customer}</td>
												<td className="num">{row.orders}</td>
												<td className="num">
													{amountFormatter.format(row.revenue)}
												</td>
											</tr>
										))
									)}
								</tbody>
							</table>
						</div>
					</div>

					<details>
						<summary>
							Monthly totals ({summary.monthly.length} month(s))
						</summary>
						<table>
							<thead>
								<tr>
									<th scope="col">Month</th>
									<th scope="col" className="num">
										Orders
									</th>
									<th scope="col" className="num">
										Revenue
									</th>
								</tr>
							</thead>
							<tbody>
								{summary.monthly.map((row) => (
									<tr key={row.month}>
										<td>{row.month}</td>
										<td className="num">{row.orders}</td>
										<td className="num">
											{amountFormatter.format(row.revenue)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</details>
				</section>
			) : null}
		</main>
	);
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(<TaskStatus />);
