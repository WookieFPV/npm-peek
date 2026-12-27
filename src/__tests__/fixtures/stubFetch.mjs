// Preloaded into the CLI process (`node --import`) so the tests never reach the npm registry.
globalThis.fetch = async (url) => {
	if (String(url) !== "https://registry.npmjs.org/demo-pkg")
		throw new Error(`unexpected request in test: ${url}`);
	return Response.json({
		"dist-tags": { latest: "2.0.0" },
		versions: { "1.0.0": {}, "1.1.0": {}, "2.0.0": {} },
	});
};
