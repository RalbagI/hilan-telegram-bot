# Third-party notices

- [Shaon](https://github.com/avivsinai/shaon), pinned to `c1737101901ec63ae1d625e83497d58d538e0f39`. [MIT notice](licenses/shaon-MIT.txt).
- [Hilan MCP](https://github.com/udah1/hilan-mcp), pinned to `981219ab8cc31fe3ad2dc1aab6630e2989ed68d3`. [MIT notice](licenses/hilan-mcp-MIT.txt).
- The included patches modify those pinned upstream sources. They are separate from the standalone bot application.
- [Hebcal.com](https://www.hebcal.com/) provides the packaged Israel holiday dates under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See [dataset attribution, scope and changes](licenses/hebcal-data-CC-BY-4.0.md). The runtime uses this data offline, not the Hebcal engine.
- Node dependencies, the runtime base image, Playwright/Chromium, and the compiled upstream tools and their dependencies retain their own licenses. The Dockerfile is for local self-hosting; this repository does not distribute a built image or binary. Before distributing a built artifact, inventory the exact dependencies and include any required notices, license text, and corresponding source for that artifact. Do not assume the application license covers the image.
