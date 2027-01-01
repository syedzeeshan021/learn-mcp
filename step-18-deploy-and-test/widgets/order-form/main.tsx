import { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "./style.css";

type OrderFormPayload = {
	today: string;
	prefill: {
		customer_email: string | null;
		order_date: string | null;
		items: Array<{ product_name: string; quantity: number }>;
	};
};

type CreatedOrder = {
	orderId: string;
	orderDate: string;
	customer: string;
	lines: Array<{
		product: string;
		quantity: number;
		unitPrice: number;
		lineTotal: number;
	}>;
	total: number;
};

type FormLine = {
	id: number;
	productName: string;
	quantity: string;
};

let lineSequence = 0;
function newLine(productName = "", quantity = "1"): FormLine {
	lineSequence += 1;
	return { id: lineSequence, productName, quantity };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function toOrderFormPayload(value: unknown): OrderFormPayload | null {
	if (!isRecord(value)) return null;
	const prefill = isRecord(value.prefill) ? value.prefill : {};
	const items = Array.isArray(prefill.items)
		? prefill.items
				.filter(
					(item): item is { product_name: string; quantity: number } =>
						isRecord(item) &&
						typeof item.product_name === "string" &&
						typeof item.quantity === "number",
				)
				.map((item) => ({
					product_name: item.product_name,
					quantity: item.quantity,
				}))
		: [];
	return {
		today:
			typeof value.today === "string"
				? value.today
				: new Date().toISOString().slice(0, 10),
		prefill: {
			customer_email:
				typeof prefill.customer_email === "string"
					? prefill.customer_email
					: null,
			order_date:
				typeof prefill.order_date === "string" ? prefill.order_date : null,
			items,
		},
	};
}

function toCreatedOrder(value: unknown): CreatedOrder | null {
	if (!isRecord(value)) return null;
	if (
		typeof value.orderId !== "string" ||
		typeof value.orderDate !== "string" ||
		typeof value.customer !== "string" ||
		typeof value.total !== "number" ||
		!Array.isArray(value.lines)
	) {
		return null;
	}
	const lines: CreatedOrder["lines"] = [];
	for (const line of value.lines) {
		if (
			!isRecord(line) ||
			typeof line.product !== "string" ||
			typeof line.quantity !== "number" ||
			typeof line.unitPrice !== "number" ||
			typeof line.lineTotal !== "number"
		) {
			return null;
		}
		lines.push({
			product: line.product,
			quantity: line.quantity,
			unitPrice: line.unitPrice,
			lineTotal: line.lineTotal,
		});
	}
	return {
		orderId: value.orderId,
		orderDate: value.orderDate,
		customer: value.customer,
		lines,
		total: value.total,
	};
}

function parseContentJson<T>(
	result: { content?: unknown },
	reader: (value: unknown) => T | null,
): T | null {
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
	if (!Array.isArray(result.content)) return "create_order returned an error.";
	const messages = result.content
		.filter(
			(block): block is { type: "text"; text: string } =>
				isRecord(block) &&
				block.type === "text" &&
				typeof block.text === "string",
		)
		.map((block) => block.text.trim())
		.filter(Boolean);
	return messages.join(" ") || "create_order returned an error.";
}

/**
 * Some hosts (ChatGPT in particular) reject callServerTool on an isError tool
 * result with a wrapped exception instead of returning the result. Pull the
 * server's plain sentence back out so the user sees the useful message.
 */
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

function OrderForm() {
	const [customerEmail, setCustomerEmail] = useState("");
	const [orderDate, setOrderDate] = useState("");
	const [lines, setLines] = useState<FormLine[]>([newLine()]);
	const [received, setReceived] = useState(false);
	const [toolError, setToolError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [created, setCreated] = useState<CreatedOrder | null>(null);

	const { app, isConnected, error } = useApp({
		appInfo: { name: "OrderForm", version: "1.0.0" },
		capabilities: {},
		onAppCreated: (mcpApp) => {
			mcpApp.ontoolresult = (result) => {
				setReceived(true);
				if (result.isError) {
					setToolError(errorText(result));
					return;
				}
				const payload =
					toOrderFormPayload(result.structuredContent) ??
					parseContentJson(result, toOrderFormPayload);
				if (!payload) {
					setToolError("The order form could not be prepared.");
					return;
				}
				setToolError(null);
				setCustomerEmail(payload.prefill.customer_email ?? "");
				setOrderDate(payload.prefill.order_date ?? payload.today);
				setLines(
					payload.prefill.items.length > 0
						? payload.prefill.items.map((item) =>
								newLine(item.product_name, String(item.quantity)),
							)
						: [newLine()],
				);
			};
		},
	});

	useHostStyles(app, app?.getHostContext());

	function updateLine(id: number, update: Partial<FormLine>) {
		setLines((current) =>
			current.map((line) => (line.id === id ? { ...line, ...update } : line)),
		);
	}

	function addLine() {
		if (lines.length >= 20) return;
		setLines((current) => [...current, newLine()]);
	}

	function removeLine(id: number) {
		setLines((current) =>
			current.length <= 1
				? current
				: current.filter((line) => line.id !== id),
		);
	}

	function startAnother() {
		setCreated(null);
		setSubmitError(null);
		setCustomerEmail("");
		setOrderDate(new Date().toISOString().slice(0, 10));
		setLines([newLine()]);
	}

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!app || submitting) return;

		const email = customerEmail.trim();
		if (!email) {
			setSubmitError("Enter the customer's exact email address.");
			return;
		}

		const cleanItems = lines.map((line) => ({
			product_name: line.productName.trim(),
			quantity: Number(line.quantity),
		}));
		if (cleanItems.some((item) => !item.product_name)) {
			setSubmitError("Enter an exact product name on every line.");
			return;
		}
		if (
			cleanItems.some(
				(item) =>
					!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000,
			)
		) {
			setSubmitError("Each quantity must be a whole number from 1 to 1000.");
			return;
		}

		setSubmitting(true);
		setSubmitError(null);
		try {
			// Through the host, not fetch: the host calls create_order as the
			// signed-in user, so the server re-checks the company and role.
			const result = await app.callServerTool({
				name: "create_order",
				arguments: {
					customer_email: email,
					...(orderDate ? { order_date: orderDate } : {}),
					items: cleanItems,
				},
			});
			if (result.isError) {
				setSubmitError(errorText(result));
				return;
			}
			const order =
				toCreatedOrder(result.structuredContent) ??
				parseContentJson(result, toCreatedOrder);
			if (!order) {
				setSubmitError(
					"The order was created, but its result could not be read.",
				);
				return;
			}
			setCreated(order);
		} catch (error) {
			setSubmitError(
				readableHostError(error),
			);
		} finally {
			setSubmitting(false);
		}
	}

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
		return <p className="status">Preparing the order form…</p>;
	}

	if (created) {
		return (
			<main className="widget">
				<div className="success" role="status">
					<h1>Order created</h1>
					<p>
						<span className="order-id">{created.orderId}</span> for{" "}
						{created.customer} on {created.orderDate}
					</p>
					<table className="lines">
						<thead>
							<tr>
								<th scope="col">Product</th>
								<th scope="col" className="num">
									Qty
								</th>
								<th scope="col" className="num">
									Unit price
								</th>
								<th scope="col" className="num">
									Line total
								</th>
							</tr>
						</thead>
						<tbody>
							{created.lines.map((line, index) => (
								<tr key={`${line.product}-${index}`}>
									<td>{line.product}</td>
									<td className="num">{line.quantity}</td>
									<td className="num">
										{amountFormatter.format(line.unitPrice)}
									</td>
									<td className="num">
										{amountFormatter.format(line.lineTotal)}
									</td>
								</tr>
							))}
						</tbody>
						<tfoot>
							<tr>
								<th scope="row" colSpan={3}>
									Total
								</th>
								<td className="num total">
									{amountFormatter.format(created.total)}
								</td>
							</tr>
						</tfoot>
					</table>
				</div>
				<button type="button" className="secondary" onClick={startAnother}>
					Create another order
				</button>
			</main>
		);
	}

	return (
		<main className="widget">
			<h1>New order</h1>
			<form onSubmit={handleSubmit} aria-busy={submitting}>
				<div className="field">
					<label htmlFor="customer-email">Customer email</label>
					<input
						id="customer-email"
						type="email"
						name="customer_email"
						value={customerEmail}
						onChange={(event) => setCustomerEmail(event.target.value)}
						placeholder="customer@example.com"
						maxLength={254}
						required
						disabled={submitting}
					/>
				</div>

				<div className="field">
					<label htmlFor="order-date">Order date</label>
					<input
						id="order-date"
						type="date"
						name="order_date"
						value={orderDate}
						onChange={(event) => setOrderDate(event.target.value)}
						disabled={submitting}
					/>
				</div>

				<fieldset className="items" disabled={submitting}>
					<legend>Order lines</legend>
					{lines.map((line, index) => (
						<div className="line" key={line.id}>
							<div className="field product-field">
								<label htmlFor={`product-${line.id}`}>
									Product {index + 1} name
								</label>
								<input
									id={`product-${line.id}`}
									type="text"
									value={line.productName}
									onChange={(event) =>
										updateLine(line.id, { productName: event.target.value })
									}
									placeholder="Exact product name"
									maxLength={120}
									required
								/>
							</div>
							<div className="field qty-field">
								<label htmlFor={`quantity-${line.id}`}>Qty</label>
								<input
									id={`quantity-${line.id}`}
									type="number"
									min={1}
									max={1000}
									step={1}
									value={line.quantity}
									onChange={(event) =>
										updateLine(line.id, { quantity: event.target.value })
									}
									required
								/>
							</div>
							<button
								type="button"
								className="remove"
								onClick={() => removeLine(line.id)}
								disabled={lines.length <= 1}
								aria-label={`Remove product line ${index + 1}`}
							>
								Remove
							</button>
						</div>
					))}
					<button
						type="button"
						className="secondary"
						onClick={addLine}
						disabled={lines.length >= 20}
					>
						Add line
					</button>
				</fieldset>

				{submitError ? (
					<p role="alert" className="error-message">
						{submitError}
					</p>
				) : null}

				<div className="actions">
					<button type="submit" className="primary" disabled={submitting}>
						{submitting ? "Creating order…" : "Create order"}
					</button>
				</div>
			</form>
		</main>
	);
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(<OrderForm />);
