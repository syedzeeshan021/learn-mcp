/**
 * Splitting policy documents into passages.
 *
 * One passage is one numbered rule, stored with the line number it came from
 * in the original document (book lesson 19.13). A rule-sized passage means
 * the matched text is small enough to read and precise enough to cite: the
 * tool returns the document and line, and a person can check that exact rule.
 *
 * Both the loading script and the add_policy_document tool use this one
 * parser, so a rule is split and numbered the same way everywhere.
 */

export type PolicyPassage = {
	/** 1-based line number in the original document. */
	line: number;
	content: string;
};

/** Refuse documents far larger than a short policy; 50,000 characters is plenty. */
export const MAX_POLICY_DOCUMENT_CHARS = 50_000;

/** A short policy has a few dozen rules; this caps accidental huge inputs. */
export const MAX_POLICY_PASSAGES = 200;

export class PolicyDocumentError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PolicyDocumentError";
	}
}

const RULE_LINE = /^\s*(\d+)\.\s+(.+?)\s*$/;

/**
 * Split a document into one passage per numbered rule.
 *
 * Rules are lines that start with their number, for example
 * `1. Standard customers may receive ...`. Headings and other prose are
 * allowed between rules and are not passages themselves. The passage's line
 * is the line in the whole document, so citations stay meaningful.
 */
export function splitPolicyPassages(content: string): PolicyPassage[] {
	if (typeof content !== "string" || content.trim().length === 0) {
		throw new PolicyDocumentError("The policy document is empty.");
	}
	if (content.length > MAX_POLICY_DOCUMENT_CHARS) {
		throw new PolicyDocumentError(
			`The policy document is too large (${content.length} characters; limit is ${MAX_POLICY_DOCUMENT_CHARS}).`,
		);
	}

	const passages: PolicyPassage[] = [];
	const seenRuleNumbers = new Set<number>();
	const lines = content.split(/\r?\n/);

	for (let index = 0; index < lines.length; index++) {
		const match = RULE_LINE.exec(lines[index]);
		if (!match) continue;

		const ruleNumber = Number(match[1]);
		if (!Number.isInteger(ruleNumber) || ruleNumber <= 0) {
			throw new PolicyDocumentError(
				`Rule numbers must be positive integers (found "${match[1]}" on line ${index + 1}).`,
			);
		}
		if (seenRuleNumbers.has(ruleNumber)) {
			throw new PolicyDocumentError(
				`Rule ${ruleNumber} is numbered more than once (line ${index + 1}).`,
			);
		}

		const text = match[2].trim();
		if (text.length === 0) continue;

		seenRuleNumbers.add(ruleNumber);
		passages.push({ line: index + 1, content: text });
	}

	if (passages.length === 0) {
		throw new PolicyDocumentError(
			"No numbered rules found. Write each rule on its own line starting with its number, for example `1. Standard customers may receive ...`.",
		);
	}
	if (passages.length > MAX_POLICY_PASSAGES) {
		throw new PolicyDocumentError(
			`The policy document has too many rules (${passages.length}; limit is ${MAX_POLICY_PASSAGES}).`,
		);
	}

	return passages;
}

/** The document's title: its first `# ` heading, or the fallback name. */
/** Longest policy document title kept; headings longer than this are clipped. */
export const MAX_POLICY_DOCUMENT_TITLE_CHARS = 200;

export function policyDocumentTitle(
	content: string,
	fallback: string,
): string {
	for (const line of content.split(/\r?\n/)) {
		const match = /^#\s+(.+?)\s*$/.exec(line);
		if (match) {
			const title = match[1].replace(/[\u0000-\u001F\u007F]/g, " ").trim();
			if (title.length > 0) {
				return title.slice(0, MAX_POLICY_DOCUMENT_TITLE_CHARS);
			}
		}
	}
	return fallback.slice(0, MAX_POLICY_DOCUMENT_TITLE_CHARS);
}
