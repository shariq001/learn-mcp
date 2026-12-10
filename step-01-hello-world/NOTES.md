Live MCP URL: `https://learn-mcp-step-01.muhammadshariq.workers.dev/mcp` 

# Step 01 Notes: `learn-mcp-step-01`

Minimal stateless remote MCP server on Cloudflare Workers using `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`), exposing `greet` and `get_time` at `/mcp`.

## Run Locally

```powershell
cd step-01-hello-world
npm install
npm run dev
```

The local server listens at `http://localhost:8787/mcp` (any other path returns `404`).

## Test

1. **Type-check and regenerate Worker types:**
   ```powershell
   npm run typecheck
   ```
2. **Inspect with MCP Inspector (Web UI):**
   ```powershell
   npx @modelcontextprotocol/inspector
   ```
   Open the printed URL (including `?MCP_PROXY_AUTH_TOKEN=...`), choose **Streamable HTTP**, connect to `http://localhost:8787/mcp`, then use **Tools → List Tools** and **Run Tool** for `greet` and `get_time`.
3. **Inspect via CLI:**
   ```powershell
   npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/list
   npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name greet --tool-arg name=Stockroom
   npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name get_time --tool-arg timezone=Asia/Karachi
   ```

## Deploy to Cloudflare Workers

1. Verify (or start) your Wrangler login:
   ```powershell
   npx wrangler whoami
   # if not logged in:
   npx wrangler login
   ```
2. Deploy:
   ```powershell
   npm run deploy
   ```
3. Append `/mcp` to the deployed `*.workers.dev` URL and paste it into Claude (**Customize → Connectors**) and ChatGPT (custom MCP server).

## Reflection

- **What I learned:** I learned what a remote mcp server is, is the one that can run globally on both claude.ai and chatgpt.com platforms. We use tools so the model calls them based on their need rather than relying completely on it's knowledge. Why two tools, to check whether the model distinguishes between tools and calls the right one when needed. 
- **What was hard and how I got past it:** At step one there was nothing as such hard but to understand what is the main object of all this is. I got past it using help from AI and learned it.
- **What I will learn next on my own:** I will learn how much can i customize these greeting and get_time tools as per clients need and business demands. 
