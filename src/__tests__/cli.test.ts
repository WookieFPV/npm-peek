import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { version } from "../../package.json";

// Runs the built CLI with node, the way users do, so that a dependency update that breaks the
// argument parser, prompts, spinner, HTML output or browser opening fails here. Everything outside
// the process (npm, npx, the browser, the registry) is replaced by a stub.

const repoRoot = path.resolve(import.meta.dir, "..", "..");
const cli = path.join(repoRoot, "dist", "cli.js");
const stubFetch = path.join(import.meta.dir, "fixtures", "stubFetch.mjs");

const { PATH } = process.env;

const DIFF = `diff --git a/index.js b/index.js
index v1.0.0..v2.0.0 100644
--- a/index.js
+++ b/index.js
@@ -1,1 +1,1 @@
-module.exports = "old-value";
+module.exports = "new-value";
`;

let dir: string;
let project: string;

const writeJson = (file: string, data: unknown) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data));
};

const writeStub = (name: string, body: string) =>
	fs.writeFileSync(path.join(dir, "bin", name), `#!/bin/sh\n${body}\n`, {
		mode: 0o755,
	});

const calls = (name: string) => {
	const file = path.join(dir, `${name}.log`);
	return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};

const waitForCall = async (name: string) => {
	for (let i = 0; i < 100 && !calls(name); i++) await Bun.sleep(50);
	return calls(name);
};

const runCli = async (
	args: string[],
	{ cwd = project, input = [] as Array<[waitFor: RegExp, keys: string]> } = {},
) => {
	const child = spawn("node", ["--import", stubFetch, cli, ...args], {
		cwd,
		env: {
			PATH: `${path.join(dir, "bin")}${path.delimiter}${PATH}`,
			HOME: dir,
			TMPDIR: path.join(dir, "tmp"),
			BROWSER: path.join(dir, "bin", "open"),
			NO_COLOR: "1",
		},
	});
	const pending = [...input];
	let output = "";
	const onData = (data: Buffer) => {
		output += data;
		const next = pending[0];
		if (next?.[0].test(output)) {
			pending.shift();
			child.stdin.write(next[1]);
		}
	};
	child.stdout.on("data", onData);
	child.stderr.on("data", onData);
	const code = await new Promise<number | null>((resolve, reject) => {
		child.on("error", reject);
		child.on("close", resolve);
	});
	return { code, output };
};

beforeAll(() => {
	const build = spawnSync("bun", ["run", "build"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	if (build.status !== 0) throw new Error(build.stdout + build.stderr);
});

beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "npm-peek-test-")),
	);
	project = path.join(dir, "project");
	for (const name of ["bin", "tmp"]) fs.mkdirSync(path.join(dir, name));

	writeJson(path.join(project, "package.json"), {
		name: "project",
		dependencies: { "another-pkg": "^1.0.0", "demo-pkg": "^1.0.0" },
	});
	writeJson(path.join(project, "package-lock.json"), {});
	writeJson(path.join(project, "node_modules", "demo-pkg", "package.json"), {
		name: "demo-pkg",
		version: "1.0.0",
		repository: "https://github.com/demo/demo-pkg",
	});

	fs.writeFileSync(path.join(dir, "diff.txt"), DIFF);
	writeStub("npm", `echo "$@" >> "${dir}/npm.log"\ncat "${dir}/diff.txt"`);
	writeStub("npx", `echo "$@" >> "${dir}/npx.log"`);
	writeStub("open", `echo "$@" >> "${dir}/open.log"`);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("cli", () => {
	it("prints its version", async () => {
		const { code, output } = await runCli(["--version"]);
		expect(output.trim()).toBe(version);
		expect(code).toBe(0);
	});

	it("documents its flags in --help", async () => {
		const { code, output } = await runCli(["--help"]);
		expect(output).toContain("--target");
		expect(output).toContain("--exp");
		expect(code).toBe(0);
	});

	it("rejects unknown flags", async () => {
		const { code, output } = await runCli(["demo-pkg", "--nope"]);
		expect(output).toContain("--nope");
		expect(code).not.toBe(0);
	});

	it("fails when the package is not installed", async () => {
		const { code, output } = await runCli(["another-pkg", "-t", "2.0.0"]);
		expect(output).toContain('"another-pkg" not found in node_modules');
		expect(code).toBe(1);
	});

	it("does not diff when the target is already installed", async () => {
		const { code, output } = await runCli(["demo-pkg", "-t", "1.0.0"]);
		expect(output).toContain("demo-pkg is already up to date");
		expect(calls("npm")).toBe("");
		expect(code).toBe(0);
	});

	it("diffs against the target and hands the result to diff2html-cli", async () => {
		const { code, output } = await runCli(["demo-pkg", "--target", "2.0.0"]);
		expect(output).toContain(
			"Comparing demo-pkg: ^1.0.0 (using 1.0.0) → 2.0.0",
		);
		expect(output).toContain(
			"https://github.com/demo/demo-pkg/compare/v1.0.0...v2.0.0",
		);
		expect(output).toContain("Generating Diff");
		expect(calls("npm").trim()).toBe(
			"diff --diff=demo-pkg@1.0.0 --diff=demo-pkg@2.0.0",
		);
		expect(calls("npx")).toContain("diff2html-cli");
		expect(calls("npx")).toContain("demo-pkg_1.0.0__2.0.0_diff.txt");
		expect(code).toBe(0);
	});

	it("renders the HTML itself and opens it with --exp", async () => {
		const { code, output } = await runCli(["demo-pkg", "-t", "2.0.0", "--exp"]);
		expect(output).toContain("Generating HTML");
		expect(code).toBe(0);

		const opened = (await waitForCall("open")).trim();
		expect(opened).toEndWith("demo-pkg_1.0.0__2.0.0_diff.html");
		const html = fs.readFileSync(opened.replace(/^file:\/\//, ""), "utf8");
		expect(html).toContain(
			"<title>npm-peek: demo-pkg ^1.0.0 (using 1.0.0) → 2.0.0</title>",
		);
		expect(html).toContain("d2h-file-side-diff");
		expect(html).toContain("<del>old</del>");
		expect(html).toContain("<ins>new</ins>");
		expect(calls("npx")).toBe("");
	});

	it("lets you pick the package and version interactively", async () => {
		const { code } = await runCli([], {
			input: [
				[/[❯>] another-pkg/, "demo"],
				[/[❯>] demo-pkg/, "\r"],
				[/[❯>] 2\.0\.0 \[latest\]/, "\r"],
			],
		});
		expect(calls("npm").trim()).toBe(
			"diff --diff=demo-pkg@1.0.0 --diff=demo-pkg@2.0.0",
		);
		expect(code).toBe(0);
	});
});
