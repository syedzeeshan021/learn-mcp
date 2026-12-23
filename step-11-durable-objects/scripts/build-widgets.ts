import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Bundle every React widget under `widgets/<name>/index.html` into one
 * self-contained HTML file at `widgets/dist/<name>.html`.
 *
 * The iframe sandbox blocks CDN scripts and external CSS, so the widget must
 * carry its own JavaScript, CSS and `@modelcontextprotocol/ext-apps` runtime.
 * `vite-plugin-singlefile` inlines all of them into the HTML. The Worker then
 * imports each HTML file as a string with Vite's `?raw` import and serves it
 * as a `ui://` resource.
 *
 * Run automatically before `dev`, `build`, `deploy`, `test` and `typecheck`
 * through the package's pre-scripts.
 */

const projectRoot = fileURLToPath(new URL("..", import.meta.url).href);
const widgetsDir = join(projectRoot, "widgets");
const distDir = join(widgetsDir, "dist");
const tempRoot = join(distDir, ".tmp");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const widgetNames = existsSync(widgetsDir)
	? readdirSync(widgetsDir, { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isDirectory() &&
					entry.name !== "dist" &&
					existsSync(join(widgetsDir, entry.name, "index.html")),
			)
			.map((entry) => entry.name)
			.sort()
	: [];

if (widgetNames.length === 0) {
	console.log("No widgets found under widgets/.");
	process.exit(0);
}

function assertSelfContained(name: string, html: string): void {
	if (html.trim().length === 0) {
		throw new Error(`${name}: built HTML is empty`);
	}
	if (!/<script\b[^>]*>/i.test(html)) {
		throw new Error(`${name}: built HTML has no script`);
	}
	if (/<script\b[^>]*\bsrc\s*=/i.test(html)) {
		throw new Error(`${name}: built HTML still has an external script`);
	}
	if (/<link\b[^>]*\bhref\s*=/i.test(html)) {
		throw new Error(`${name}: built HTML still has an external stylesheet or link`);
	}
	if (
		/<(?:img|source|video|audio|iframe)\b[^>]*\bsrc\s*=\s*["'](?:https?:)?\/\//i.test(
			html,
		)
	) {
		throw new Error(`${name}: built HTML references an external asset`);
	}
	if (/url\(\s*["']?(?:https?:)?\/\//i.test(html)) {
		throw new Error(`${name}: built CSS references an external URL`);
	}
}

for (const name of widgetNames) {
	const widgetDir = join(widgetsDir, name);
	const tempOut = join(tempRoot, name);

	await build({
		configFile: false,
		root: widgetDir,
		base: "./",
		logLevel: "warn",
		plugins: [viteSingleFile()],
		esbuild: { jsx: "automatic" },
		build: {
			outDir: tempOut,
			emptyOutDir: true,
			target: "es2022",
			minify: true,
			cssMinify: true,
			sourcemap: false,
			rollupOptions: {
				input: join(widgetDir, "index.html"),
			},
		},
	});

	const builtFile = join(tempOut, "index.html");
	if (!existsSync(builtFile)) {
		throw new Error(`${name}: Vite did not produce index.html`);
	}

	const emitted = readdirSync(tempOut);
	if (emitted.length !== 1 || emitted[0] !== "index.html") {
		throw new Error(
			`${name}: expected only index.html after inlining, found ${emitted.join(", ")}`,
		);
	}

	const html = readFileSync(builtFile, "utf8");
	assertSelfContained(name, html);

	const outputFile = join(distDir, `${name}.html`);
	renameSync(builtFile, outputFile);
	const sizeKb = (statSync(outputFile).size / 1024).toFixed(1);
	console.log(`${name}: widgets/dist/${name}.html (${sizeKb} kB)`);
}

rmSync(tempRoot, { recursive: true, force: true });
